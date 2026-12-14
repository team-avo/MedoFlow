import { BookingSource, Prisma } from '@prisma/client'
import { DateTime } from 'luxon'
import prisma from '../config/prisma'
import type { ApiError } from '../types/errors'
import * as availabilityService from './availabilityService'
import * as auditService from './auditService'
import { buildSlotFingerprint } from './schedulingCore'

const HOLD_DURATION_MINUTES = 3

/**
 * The longest a hold may be asked to live (F2). A follow-up hold lasts until
 * the end of the clinic day, which is at most ~24h away plus the zone offset.
 * Anything beyond this is a bug, not a request, and would quietly take a
 * bookable slot out of circulation.
 */
export const MAX_HOLD_DURATION_MS = 36 * 60 * 60 * 1000

export interface CreateSlotHoldInput {
  clinicId: string
  providerId: string
  serviceId: string
  locationId?: string | null
  timezone: string
  startTime: Date
  endTime: Date
  patientId?: string
  performedById?: string
  /**
   * F2: when this hold should lapse. Defaults to the 3 minutes a patient gets
   * while finishing a booking; a follow-up agreed mid-consultation needs the
   * rest of the clinic day, because the doctor still has to finish the visit
   * and approve the note.
   */
  expiresAt?: Date
  /**
   * Who is taking this slot out of circulation. The PUBLIC default exists for
   * the public booking page and nothing else; every authenticated caller is
   * expected to pass one, derived from the session role rather than accepted
   * from the request body.
   */
  bookingSource?: BookingSource
}

/**
 * End of the clinic day the given moment falls on, in the clinic's own zone
 * (F2). This is how long a follow-up hold lives: the doctor still has to
 * finish the visit and approve the note, which three minutes cannot survive.
 *
 * An unreadable zone falls back to UTC rather than throwing. A hold that
 * lapses at the wrong hour is recoverable by rebooking; a 500 raised in the
 * middle of a consultation is not.
 */
export const endOfClinicDay = (moment: Date, timezone?: string | null): Date => {
  const zone = timezone?.trim()
  const dt = DateTime.fromJSDate(moment, { zone: zone || 'UTC' })
  const safe = dt.isValid ? dt : DateTime.fromJSDate(moment, { zone: 'UTC' })
  return safe.endOf('day').toJSDate()
}

/**
 * Clamp a requested expiry into something sane, defaulting to 3 minutes.
 * Exported for its own tests; `createSlotHold` is the only caller.
 */
export const resolveHoldExpiry = (requested: Date | undefined, now = Date.now()): Date => {
  const fallback = new Date(now + HOLD_DURATION_MINUTES * 60 * 1000)
  if (!requested) return fallback
  const ms = requested.getTime()
  if (Number.isNaN(ms)) return fallback
  // An expiry already in the past would create a hold that blocks nothing and
  // is swept immediately; treat it as "use the default".
  if (ms <= now) return fallback
  return new Date(Math.min(ms, now + MAX_HOLD_DURATION_MS))
}

/**
 * Optional slot locking: Create a temporary hold for 2-3 minutes when patient selects a slot.
 * Release hold automatically if booking not completed.
 */
export const createSlotHold = async (input: CreateSlotHoldInput) => {
  const expiresAt = resolveHoldExpiry(input.expiresAt)
  const date = input.startTime.toISOString().slice(0, 10)

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`slot-hold:${input.providerId}`}))`

    const service = await tx.service.findUnique({
      where: { id: input.serviceId, clinicId: input.clinicId },
      select: { duration: true },
    })

    // Read availability on this transaction's connection, under the lock.
    const availableSlots = await availabilityService.getAvailableSlots(
      {
        providerId: input.providerId,
        serviceId: input.serviceId,
        locationId: input.locationId ?? null,
        serviceDurationMinutes:
          service?.duration ??
          Math.round((input.endTime.getTime() - input.startTime.getTime()) / 60000),
        date,
        clinicId: input.clinicId,
      },
      tx
    )

    const requestedFingerprint = buildSlotFingerprint({
      providerId: input.providerId,
      locationId: input.locationId ?? null,
      start: input.startTime,
      end: input.endTime,
    })

    const matchingSlot = availableSlots.find(
      (slot) => buildSlotFingerprint(slot) === requestedFingerprint
    )

    if (!matchingSlot) {
      const err = new Error(
        'Selected slot is no longer available. Please choose another.'
      ) as ApiError
      err.statusCode = 409
      err.code = 'invalid_slot'
      throw err
    }

    const hold = await tx.slotHold.create({
      data: {
        clinicId: input.clinicId,
        providerId: input.providerId,
        serviceId: input.serviceId,
        locationId: input.locationId ?? null,
        timezone: input.timezone,
        startTime: input.startTime,
        endTime: input.endTime,
        patientId: input.patientId ?? null,
        expiresAt,
        // Written explicitly rather than left to the schema default: leaning on
        // that default is exactly how every authenticated hold came to be filed
        // as PUBLIC, and an explicit value puts the column in front of the next
        // person to read this insert.
        bookingSource: input.bookingSource ?? BookingSource.PUBLIC,
        status: 'ACTIVE',
      },
    })

    if (input.performedById) {
      await tx.auditLog.create({
        data: {
          clinicId: input.clinicId,
          entityType: 'SlotHold',
          entityId: hold.id,
          action: 'HOLD_CREATED',
          oldValue: Prisma.JsonNull,
          newValue: {
            providerId: input.providerId,
            locationId: input.locationId ?? null,
            startTime: input.startTime.toISOString(),
            endTime: input.endTime.toISOString(),
            expiresAt: expiresAt.toISOString(),
          },
          performedById: input.performedById,
        },
      })
    }

    return hold
  })
}

export const releaseSlotHold = async (holdId: string, clinicId: string, performedById?: string) => {
  const hold = await prisma.slotHold.findFirst({
    where: { id: holdId, clinicId, status: 'ACTIVE' },
  })
  if (!hold) return false

  await prisma.slotHold.update({
    where: { id: holdId, clinicId },
    data: {
      status: 'RELEASED',
      releasedAt: new Date(),
    },
  })

  if (performedById) {
    await auditService.logAudit({
      clinicId,
      entityType: 'SlotHold',
      entityId: holdId,
      action: 'HOLD_RELEASED',
      oldValue: { status: hold.status },
      newValue: { status: 'RELEASED' },
      performedById,
    })
  }

  return true
}

export const validateAndConsumeSlotHold = async (
  holdId: string,
  clinicId: string,
  providerId: string,
  serviceId: string,
  locationId: string | null | undefined,
  startTime: Date,
  endTime: Date
) => {
  const hold = await prisma.slotHold.findFirst({
    where: { id: holdId, clinicId, status: 'ACTIVE' },
  })
  if (!hold) return false
  if (hold.expiresAt < new Date()) {
    await prisma.slotHold.update({
      where: { id: hold.id, clinicId },
      data: {
        status: 'EXPIRED',
        expiredAt: new Date(),
      },
    })
    return false
  }
  if (
    hold.providerId !== providerId ||
    hold.serviceId !== serviceId ||
    (hold.locationId ?? null) !== (locationId ?? null)
  )
    return false
  if (
    hold.startTime.getTime() !== startTime.getTime() ||
    hold.endTime.getTime() !== endTime.getTime()
  )
    return false

  await prisma.slotHold.update({
    where: { id: holdId, clinicId },
    data: { status: 'CONVERTED' },
  })
  return true
}

/**
 * Expire old slot holds. Call from cron or periodically.
 */
export const expireSlotHolds = async (): Promise<number> => {
  const result = await prisma.slotHold.updateMany({
    where: {
      expiresAt: { lt: new Date() },
      status: 'ACTIVE',
    },
    data: {
      status: 'EXPIRED',
      expiredAt: new Date(),
    },
  })
  return result.count
}
