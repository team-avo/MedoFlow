import { DateTime } from 'luxon'
import { confirmVirtualVisit } from './virtualVisitService'
import prisma from '../config/prisma'
import { trackUsage } from './usageAnalytics/usageAnalytics'
import type { Request } from 'express'
import type { ApiError } from '../types/errors'
import {
  AppointmentStatus,
  ApprovalStatus,
  BookingSource,
  PaymentRequirementType,
  PaymentStatus,
  Prisma,
  VisitType,
} from '@prisma/client'
import * as auditService from './auditService'
import * as waitlistService from './waitlistService'
import * as packageUsageService from './packageUsageService'
import * as membershipService from './membershipService'
import * as slotHoldService from './slotHoldService'
import { resolveVisitPrice } from './pricing'
import * as availabilityService from './availabilityService'
import {
  MIN_APPOINTMENT_DURATION_MINUTES,
  PAST_BOOKING_TOLERANCE_MINUTES,
  resolveAppointmentLifecycle,
} from './schedulingCore'

import stripe from '../config/stripe'
import {
  clinicScope,
  getAllowedClinicIds,
  getTenantContext,
  withTenantContext,
} from '../config/tenantContext'

import * as emailService from './emailService'
import { isAppointmentOverlapError, slotTakenError } from '../utils/bookingConflict'
import { enqueueCalendarSync } from './googleCalendar/sync'

const ZERO = new Prisma.Decimal(0)

export interface CreateAppointmentData {
  locationId?: string | null
  providerId: string
  serviceId: string
  patientId: string
  startTime: string | Date
  endTime: string | Date
  /**
   * Patient AI-Scribe consent captured at booking time. When true, the
   * appointment is stamped with `aiScribeConsentGrantedAt = now()` and the
   * consultation session will start with consent already granted.
   */
  aiScribeConsent?: boolean
  /** CTO-31: in person or video; defaults to the service's defaultMode. */
  mode?: 'IN_PERSON' | 'VIRTUAL'
  /**
   * F18: consultation, procedure or follow-up. Defaults to CONSULTATION,
   * which is what an unlabelled visit has always effectively been. A
   * follow-up booked out of note approval is set by the caller instead of
   * being chosen here.
   */
  visitType?: VisitType
}

export interface CreateAppointmentContext {
  performedById?: string
  excludeAppointmentId?: string
  /** Optional slot hold ID - when provided, validates and consumes hold to prevent race conditions */
  slotHoldId?: string
  bookingSource?: BookingSource
  recurringSeriesId?: string | null
  notes?: string | null
  patientPackageId?: string
  skipPackageSessionConsumption?: boolean
  /**
   * Reschedule: the appointment this booking replaces. It is marked
   * RESCHEDULED inside the same transaction, before the new row is inserted,
   * so the new time may overlap the old one without tripping the B1.1
   * overlap constraint, and a failure leaves the old appointment untouched.
   */
  rescheduleFromAppointmentId?: string
  /**
   * Booked by clinic staff (owner, front desk, custom role), CTO-24. Staff
   * book walk-ins "now", so the service's online minimum-notice rule doesn't
   * apply; the overlap checks and the clinic's own limits still do.
   */
  staffBooking?: boolean
  /**
   * Staff only: a prepay service is paid at the front desk instead of online.
   * The appointment is confirmed straight away with nothing charged now.
   */
  collectAtDesk?: boolean
  /**
   * Staff only, and audited: record a visit whose start time has already passed.
   * For a genuine back-dated entry, e.g. writing up a walk-in after the fact.
   */
  allowPastStart?: boolean
  /**
   * Staff only, and audited: book outside the clinician's weekly hours. For a
   * deliberate out-of-hours visit the clinic has agreed to.
   */
  allowOutsideHours?: boolean
  /**
   * F10: the visit this booking is a follow-up to. Deliberately on the
   * context and not on the data: it is never taken from a request body, only
   * set by `bookProposal`, which has already checked that the originating
   * visit is in this clinic. Taking it from a body would let a caller point
   * one clinic's appointment at another's.
   */
  followUpForId?: string
}

const ACTIVE_APPOINTMENT_STATUSES: AppointmentStatus[] = [
  AppointmentStatus.DRAFT,
  AppointmentStatus.PENDING_PROVIDER_APPROVAL,
  AppointmentStatus.PENDING_PAYMENT,
  AppointmentStatus.CONFIRMED,
  AppointmentStatus.COMPLETED,
  AppointmentStatus.NO_SHOW,
]

const createApiError = (message: string, statusCode: number, code: string): ApiError => {
  const err = new Error(message) as ApiError
  err.statusCode = statusCode
  err.code = code
  return err
}

/**
 * Re-exported from the pure scheduling layer, which now owns it: the slot
 * builder has to honour the same tolerance so it never offers a time this
 * function would refuse. Importers of this path keep working.
 */
export { PAST_BOOKING_TOLERANCE_MINUTES }

/**
 * Checks that are pure functions of the two times, so they run before any
 * advisory lock is taken.
 *
 * `allowPastStart` is for staff recording a visit that genuinely already
 * happened; it is audited at the call site.
 */
export const validateAppointmentWindow = (
  startTime: Date,
  endTime: Date,
  opts?: { allowPastStart?: boolean }
) => {
  if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) {
    throw createApiError('Start time and end time must be valid dates', 400, 'validation_error')
  }

  const durationMinutes = (endTime.getTime() - startTime.getTime()) / 60000
  if (durationMinutes <= 0) {
    throw createApiError('End time must be after start time', 400, 'validation_error')
  }

  if (durationMinutes < MIN_APPOINTMENT_DURATION_MINUTES) {
    throw createApiError(
      `Appointments must be at least ${MIN_APPOINTMENT_DURATION_MINUTES} minutes long`,
      400,
      'validation_error'
    )
  }

  // Nothing compared the start time to now unless the service set a minimum
  // notice, and the schema default for that is zero -- so a booking last Tuesday
  // was accepted on every path, for patients and staff alike.
  if (!opts?.allowPastStart) {
    const earliest = Date.now() - PAST_BOOKING_TOLERANCE_MINUTES * 60_000
    if (startTime.getTime() < earliest) {
      throw createApiError('An appointment cannot start in the past.', 400, 'past_start')
    }
  }
}

// Only $executeRaw is needed (pure raw SQL: pg_advisory_xact_lock), so the
// tx is typed structurally rather than as the full TransactionClient.
const lockBookingScope = async (
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  providerId: string,
  patientId: string
) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointment-provider:${providerId}`}))`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appointment-patient:${patientId}`}))`
}

const checkMinimumNotice = (
  startTime: Date,
  minimumNoticeMinutes: number,
  _clinicId: string,
  _serviceId: string,
  _performedById: string | undefined
): void => {
  if (minimumNoticeMinutes <= 0) return
  const now = new Date()
  const diffMinutes = (startTime.getTime() - now.getTime()) / (1000 * 60)
  if (diffMinutes < minimumNoticeMinutes) {
    const hours = Math.ceil(minimumNoticeMinutes / 60)
    const err = new Error(
      `This service requires at least ${hours} hour${hours !== 1 ? 's' : ''} notice.`
    ) as ApiError
    err.statusCode = 400
    throw err
  }
}

const checkMaxFutureBooking = (
  startTime: Date,
  maxFutureBookingDays: number,
  _clinicId: string,
  _serviceId: string,
  _performedById: string | undefined
): void => {
  const now = new Date()
  const maxDate = new Date(now)
  maxDate.setDate(maxDate.getDate() + maxFutureBookingDays)
  maxDate.setHours(23, 59, 59, 999)
  if (startTime > maxDate) {
    const err = new Error(
      `Appointments cannot be booked more than ${maxFutureBookingDays} days in advance.`
    ) as ApiError
    err.statusCode = 400
    throw err
  }
}

// A patient booking at a clinic they are not yet a member of: the booking
// upserts their PatientClinicMembership for that clinic, so the booking runs
// with exactly that one clinic added to the caller's scope (tenant guard and
// RLS), instead of a bypass. Staff, other patients' bookings and bypass
// scopes are left untouched.
const withPatientSelfEnrollScope = <T>(clinicId: string, patientId: string, fn: () => T): T => {
  const ctx = getTenantContext()
  if (!ctx || ctx.bypassReason || ctx.role !== 'PATIENT' || ctx.userId !== patientId) return fn()
  const allowed = getAllowedClinicIds(ctx)
  if (allowed.includes(clinicId)) return fn()
  return withTenantContext({ ...ctx, allowedClinicIds: [...allowed, clinicId] }, fn)
}

export const createAppointment = async (
  data: CreateAppointmentData,
  clinicId: string,
  context?: CreateAppointmentContext
) => {
  const { locationId, providerId, serviceId, patientId, startTime, endTime } = data

  const performedById = context?.performedById
  const excludeAppointmentId = context?.excludeAppointmentId ?? null
  const slotHoldId = context?.slotHoldId
  const bookingSource = context?.bookingSource ?? BookingSource.PUBLIC
  const startDate = new Date(startTime)
  const endDate = new Date(endTime)

  // `&& staffBooking` is belt and braces: a service-layer caller that forgets to
  // declare itself a staff booking cannot accidentally grant itself the override.
  validateAppointmentWindow(startDate, endDate, {
    allowPastStart: Boolean(context?.staffBooking && context?.allowPastStart),
  })

  return withPatientSelfEnrollScope(clinicId, patientId, () =>
    prisma.$transaction(async (tx) => {
      await lockBookingScope(tx, providerId, patientId)

      if (slotHoldId) {
        const hold = await tx.slotHold.findFirst({
          where: { id: slotHoldId, clinicId, status: 'ACTIVE' },
        })
        if (!hold) {
          throw createApiError(
            'Slot hold expired or invalid. Please select the slot again.',
            400,
            'expired_hold'
          )
        }
        if (hold.expiresAt < new Date()) {
          await tx.slotHold.update({
            where: { id: hold.id, clinicId },
            data: {
              status: 'EXPIRED',
              expiredAt: new Date(),
            },
          })
          throw createApiError(
            'Slot hold expired or invalid. Please select the slot again.',
            400,
            'expired_hold'
          )
        }
        if (
          hold.providerId !== providerId ||
          hold.serviceId !== serviceId ||
          (hold.locationId ?? null) !== (locationId ?? null) ||
          hold.startTime.getTime() !== startDate.getTime() ||
          hold.endTime.getTime() !== endDate.getTime()
        ) {
          throw createApiError('Slot hold does not match booking details', 400, 'invalid_slot')
        }

        await tx.slotHold.update({
          where: { id: slotHoldId, clinicId },
          data: { status: 'CONVERTED' },
        })
      }

      const service = await tx.service.findFirst({
        where: { id: serviceId, clinicId },
        include: { discipline: { select: { isArchived: true } } },
      })
      if (!service) {
        throw createApiError(
          'Service not found or does not belong to this clinic',
          404,
          'validation_error'
        )
      }
      if (!service.isActive || service.isArchived || service.discipline?.isArchived) {
        throw createApiError(
          'This service is not currently available for booking.',
          400,
          'validation_error'
        )
      }

      const provider = await tx.provider.findFirst({
        where: { id: providerId, clinicId, isActive: true },
        include: {
          providerServices: {
            where: { serviceId },
            include: { service: true },
          },
        },
      })
      if (!provider) {
        throw createApiError(
          'Provider not found or does not belong to this clinic',
          404,
          'validation_error'
        )
      }
      const assignment = provider.providerServices[0]
      if (!assignment) {
        throw createApiError('Provider does not offer this service', 400, 'validation_error')
      }

      const resolvedLocation =
        (locationId
          ? await tx.location.findFirst({
              where: { id: locationId, clinicId, isActive: true },
            })
          : await tx.location.findFirst({
              where: { clinicId, isActive: true },
              orderBy: { createdAt: 'asc' },
            })) ?? null

      if (!resolvedLocation) {
        throw createApiError(
          'Location not found or does not belong to this clinic',
          404,
          'validation_error'
        )
      }

      const providerAtLocation = await tx.providerLocationAssignment.findFirst({
        where: {
          providerId,
          locationId: resolvedLocation.id,
        },
      })
      if (!providerAtLocation) {
        throw createApiError(
          'Provider is not assigned to the selected location',
          400,
          'validation_error'
        )
      }

      // The clinician's weekly hours. Placed here because the provider, the
      // location and its timezone are all resolved by this point, and because
      // being BEFORE the membership upsert below means a refused booking no
      // longer leaves a PatientClinicMembership row behind.
      if (!(context?.staffBooking && context?.allowOutsideHours)) {
        const hoursConflict = await availabilityService.findProviderHoursConflict(
          {
            providerId,
            locationId: resolvedLocation.id,
            timezone: resolvedLocation.timezone || 'UTC',
            startTime: startDate,
            endTime: endDate,
          },
          tx
        )
        if (hoursConflict) {
          const weekdayName = DateTime.fromJSDate(startDate, {
            zone: resolvedLocation.timezone || 'UTC',
          }).toFormat('cccc')
          const message =
            hoursConflict === 'no_hours_that_day'
              ? `This clinician does not work on ${weekdayName}. Choose a day they are in, or record the visit as an out-of-hours entry.`
              : "That time is outside this clinician's working hours."
          // Deliberately no BOOKING_REJECTED_POLICY row here. The three existing
          // refusals in this transaction each write one through `tx` and then
          // throw, so the write rolls back with the transaction and no such row
          // has ever reached the table -- verified against a real database. The
          // whole class wants fixing together, by auditing after the rollback;
          // adding a fourth instance of a write that cannot persist would only
          // make the trail look more complete than it is.
          throw createApiError(message, 400, 'outside_provider_hours')
        }
      }

      const user = await tx.user.findUnique({
        where: { id: patientId },
      })
      if (!user) {
        throw createApiError('Patient not found', 404, 'validation_error')
      }
      if (user.role !== 'PATIENT') {
        throw createApiError('User is not a patient', 400, 'validation_error')
      }

      await tx.patientClinicMembership.upsert({
        where: {
          clinicId_patientId: {
            clinicId,
            patientId,
          },
        },
        create: {
          clinicId,
          patientId,
          primaryLocationId: resolvedLocation.id,
          isActive: true,
        },
        update: {
          isActive: true,
          primaryLocationId: resolvedLocation.id,
        },
      })

      const samePatientConflict = await tx.appointment.findFirst({
        where: {
          patientId,
          ...clinicScope(),
          status: { in: ACTIVE_APPOINTMENT_STATUSES },
          startTime: { lt: endDate },
          endTime: { gt: startDate },
          ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
        },
      })
      if (samePatientConflict) {
        // Front desk and clinicians are told about *the patient*; the patient is
        // told about themselves. Derived once so the audit row and the refusal
        // the caller sees can never drift apart.
        const samePatientConflictMessage = context?.staffBooking
          ? 'This patient already has another appointment during this time.'
          : 'You already have another appointment during this time.'
        if (performedById) {
          await tx.auditLog.create({
            data: {
              clinicId,
              entityType: 'Booking',
              entityId: serviceId,
              action: 'BOOKING_REJECTED_POLICY',
              fieldChanged: 'reason',
              newValue: samePatientConflictMessage as Prisma.InputJsonValue,
              oldValue: Prisma.JsonNull,
              performedById,
            },
          })
        }
        throw createApiError(samePatientConflictMessage, 409, 'conflict')
      }

      const minNotice = service.minimumNoticeMinutes ?? 0
      const maxFuture = service.maxFutureBookingDays ?? 365

      try {
        if (!context?.staffBooking) {
          checkMinimumNotice(startDate, minNotice, clinicId, serviceId, performedById)
        }
      } catch (err) {
        if (performedById) {
          await tx.auditLog.create({
            data: {
              clinicId,
              entityType: 'Booking',
              entityId: serviceId,
              action: 'BOOKING_REJECTED_POLICY',
              fieldChanged: 'reason',
              newValue: (err as Error).message as unknown as Prisma.InputJsonValue,
              oldValue: Prisma.JsonNull,
              performedById,
            },
          })
        }
        throw err
      }

      try {
        checkMaxFutureBooking(startDate, maxFuture, clinicId, serviceId, performedById)
      } catch (err) {
        if (performedById) {
          await tx.auditLog.create({
            data: {
              clinicId,
              entityType: 'Booking',
              entityId: serviceId,
              action: 'BOOKING_REJECTED_POLICY',
              fieldChanged: 'reason',
              newValue: (err as Error).message as unknown as Prisma.InputJsonValue,
              oldValue: Prisma.JsonNull,
              performedById,
            },
          })
        }
        throw err
      }

      const doubleBookConflict = await tx.appointment.findFirst({
        where: {
          providerId,
          clinicId,
          status: { in: ACTIVE_APPOINTMENT_STATUSES },
          startTime: { lt: endDate },
          endTime: { gt: startDate },
          ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
        },
      })
      if (doubleBookConflict) {
        // Named, and in the same voice as the same-patient refusal above. The
        // clinician is the one the caller just chose, so naming them leaks
        // nothing and saves the front desk a second lookup to find out who is
        // busy. Keeps "another appointment" so scheduling.int.test.ts's regex
        // still matches whichever of the two conflicts a race resolves to.
        throw createApiError(
          `Dr. ${provider.lastName} already has another appointment at this time.`,
          409,
          'conflict'
        )
      }

      const activeHoldConflict = await tx.slotHold.findFirst({
        where: {
          providerId,
          clinicId,
          status: 'ACTIVE',
          expiresAt: { gt: new Date() },
          startTime: { lt: endDate },
          endTime: { gt: startDate },
          ...(slotHoldId ? { id: { not: slotHoldId } } : {}),
        },
      })
      if (activeHoldConflict) {
        throw createApiError(
          'This slot is temporarily reserved. Please choose another slot.',
          409,
          'conflict'
        )
      }

      // F19: the one place a visit's price is decided, and it reads F18's
      // label rather than a flag of its own.
      //
      // Trusting data.visitType is safe because the controller already refuses
      // it from a patient: `...(staffBooking && visitType ? { visitType } : {})`.
      // Were that guard ever dropped, a patient booking online could call their
      // first visit a follow-up and pay the follow-up price, so the two belong
      // together.
      const isFollowUp = data.visitType === 'FOLLOW_UP'
      const standardPriceAtBooking = resolveVisitPrice(assignment, { followUp: isFollowUp })

      // Check for package usage
      let usingPackage = false
      if (context?.patientPackageId) {
        const pkg = await tx.patientPackage.findFirst({
          where: {
            id: context.patientPackageId,
            patientId,
            clinicId,
            status: 'ACTIVE',
          },
        })
        if (pkg && pkg.usedSessions < pkg.totalSessions) {
          usingPackage = true
        } else {
          throw createApiError(
            'Selected package is not available or exhausted',
            400,
            'invalid_package'
          )
        }
      }

      let membershipBenefit = null
      if (!usingPackage) {
        try {
          membershipBenefit = await membershipService.getActiveMembershipBenefitWithExecutor(
            tx,
            clinicId,
            patientId
          )
        } catch (err) {
          console.error(
            'Demo Warning: Failed to fetch membership benefits, proceeding without discount.',
            err
          )
        }
      }

      const membershipDiscountPercent = membershipBenefit
        ? new Prisma.Decimal(membershipBenefit.membership.serviceDiscountPercent)
        : ZERO
      const membershipDiscountAmount = membershipBenefit
        ? standardPriceAtBooking.mul(membershipDiscountPercent).div(100).toDecimalPlaces(2)
        : ZERO
      const discountedPriceAtBooking = membershipBenefit
        ? standardPriceAtBooking.minus(membershipDiscountAmount).toDecimalPlaces(2)
        : standardPriceAtBooking
      const priceAtBooking = usingPackage ? ZERO : discountedPriceAtBooking

      const collectAtDesk = Boolean(context?.staffBooking && context.collectAtDesk)
      const paymentRequirementType =
        usingPackage || collectAtDesk
          ? PaymentRequirementType.NONE
          : service.requirePrepayment && service.prepaymentType === 'DEPOSIT'
            ? PaymentRequirementType.DEPOSIT
            : service.requirePrepayment
              ? PaymentRequirementType.FULL
              : PaymentRequirementType.NONE

      const requirePrepayment = paymentRequirementType !== PaymentRequirementType.NONE
      const now = new Date()
      const slotHoldMinutes = 10
      const slotHeldUntil = requirePrepayment
        ? new Date(now.getTime() + slotHoldMinutes * 60 * 1000)
        : null
      const lifecycle = resolveAppointmentLifecycle({
        requiresProviderApproval: service.requireProviderApproval,
        paymentRequirementType,
      })

      const appointmentData = {
        clinicId,
        locationId: resolvedLocation.id,
        providerId,
        serviceId,
        disciplineId: service.disciplineId ?? null,
        patientId,
        timezone: resolvedLocation.timezone,
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        status: lifecycle.status,
        priceAtBooking,
        paymentStatus: usingPackage ? PaymentStatus.PAID : lifecycle.paymentStatus,
        paymentRequirementType,
        approvalStatus: lifecycle.approvalStatus,
        bookingSource,
        depositAmount:
          paymentRequirementType === PaymentRequirementType.DEPOSIT
            ? service.depositAmount
              ? service.depositAmount.lte(priceAtBooking)
                ? service.depositAmount
                : priceAtBooking
              : null
            : paymentRequirementType === PaymentRequirementType.FULL
              ? priceAtBooking
              : null,
        paymentDueAt: requirePrepayment ? slotHeldUntil! : null,
        slotHeldUntil,
        bookingHoldExpiresAt: slotHeldUntil,
        meetLink: null, // Video calls are handled via Jitsi in the consultation room
        notes: context?.notes ?? null,
        createdById: performedById ?? null,
        updatedById: performedById ?? null,
        recurringSeriesId: context?.recurringSeriesId ?? null,
        aiScribeConsentGrantedAt: data.aiScribeConsent ? new Date() : null,
        mode: data.mode ?? service.defaultMode,
        visitType: data.visitType ?? VisitType.CONSULTATION,
        followUpForId: context?.followUpForId ?? null,
      }

      const rescheduleFromId = context?.rescheduleFromAppointmentId
      if (rescheduleFromId) {
        // Guarded on the old row still being live: two concurrent reschedules
        // of one appointment cannot both succeed.
        const superseded = await tx.appointment.updateMany({
          where: {
            id: rescheduleFromId,
            clinicId,
            status: { notIn: [AppointmentStatus.CANCELLED, AppointmentStatus.RESCHEDULED] },
          },
          data: { status: AppointmentStatus.RESCHEDULED, updatedById: performedById ?? null },
        })
        if (superseded.count !== 1) {
          throw createApiError('Appointment has already been rescheduled', 409, 'conflict')
        }
      }

      const appointment = await tx.appointment.create({
        data: {
          ...appointmentData,
          ...(rescheduleFromId ? { rescheduledFromId: rescheduleFromId } : {}),
        },
        include: {
          clinic: { select: { id: true, name: true } },
          location: { select: { id: true, name: true } },
          provider: {
            include: {
              disciplines: { include: { discipline: { select: { id: true, name: true } } } },
              user: { select: { id: true, name: true } },
            },
          },
          service: { select: { id: true, name: true, duration: true } },
          patient: { select: { id: true, name: true, email: true } },
        },
      })

      if (usingPackage && context?.patientPackageId && !context.skipPackageSessionConsumption) {
        const updatedPkg = await tx.patientPackage.update({
          where: { id: context.patientPackageId, clinicId },
          data: {
            usedSessions: { increment: 1 },
          },
        })

        if (updatedPkg.usedSessions >= updatedPkg.totalSessions) {
          await tx.patientPackage.update({
            where: { id: updatedPkg.id, clinicId },
            data: { status: 'EXHAUSTED' },
          })
        }

        await tx.packageSessionUsage.create({
          data: {
            patientPackageId: context.patientPackageId,
            appointmentId: appointment.id,
          },
        })

        await tx.auditLog.create({
          data: {
            clinicId,
            entityType: 'Appointment',
            entityId: appointment.id,
            action: 'PACKAGE_SESSION_CONSUMED',
            newValue: { patientPackageId: context.patientPackageId } as Prisma.InputJsonValue,
            performedById: performedById ?? patientId,
          },
        })
      }

      if (requirePrepayment && performedById) {
        await tx.auditLog.create({
          data: {
            clinicId,
            entityType: 'Appointment',
            entityId: appointment.id,
            action: 'PAYMENT_INITIATED',
            fieldChanged: null,
            oldValue: Prisma.JsonNull,
            newValue: {
              slotHeldUntil: slotHeldUntil?.toISOString(),
              amount: Number(priceAtBooking),
              standardAmount: Number(standardPriceAtBooking),
              membershipDiscountPercent: Number(membershipDiscountPercent),
            } as Prisma.InputJsonValue,
            performedById,
          },
        })
      }

      if (slotHoldId) {
        await tx.slotHold.update({
          where: { id: slotHoldId, clinicId },
          data: {
            convertedToAppointmentId: appointment.id,
          },
        })
      }

      if (rescheduleFromId) {
        await tx.appointment.update({
          where: { id: rescheduleFromId, clinicId },
          data: { rescheduledToId: appointment.id },
        })
      }

      await tx.auditLog.create({
        data: {
          clinicId,
          entityType: 'Appointment',
          entityId: appointment.id,
          action: 'APPOINTMENT_CREATED',
          newValue: {
            providerId,
            patientId,
            locationId: resolvedLocation.id,
            status: appointment.status,
            bookingSource,
            timezone: resolvedLocation.timezone,
            priceAtBooking: Number(priceAtBooking),
            packageApplied: usingPackage,
            membershipDiscountPercent: Number(membershipDiscountPercent),
            ...(collectAtDesk ? { collectAtDesk: true } : {}),
          } as Prisma.InputJsonValue,
          oldValue: Prisma.JsonNull,
          performedById: performedById ?? patientId,
        },
      })

      const amountToCharge = requirePrepayment
        ? paymentRequirementType === PaymentRequirementType.DEPOSIT
          ? Number(service.depositAmount)
          : Number(priceAtBooking)
        : null

      return { appointment, amountToCharge }
    })
  )
    .catch((err: unknown) => {
      // B1.1/B1.2: the overlap constraint is the last line of defence when the
      // advisory lock and the checks above are bypassed (e.g. a concurrent
      // writer outside this code path). The transaction has rolled back, the
      // slot hold is still ACTIVE, nothing was written, so answer a clean 409.
      if (isAppointmentOverlapError(err)) throw slotTakenError()
      throw err
    })
    .then(async ({ appointment, amountToCharge }) => {
      // Stripe is called after commit: an HTTP round trip must not hold the
      // booking transaction (and its advisory locks) open.
      const clientSecret =
        amountToCharge === null
          ? undefined
          : await withPatientSelfEnrollScope(clinicId, patientId, () =>
              startAppointmentPayment({
                clinicId,
                providerId,
                patientId,
                appointmentId: appointment.id,
                amount: amountToCharge,
              })
            )
      // CTO-31: a confirmed video visit gets its room and join link now, sent
      // with the confirmation (a prepaid one gets them when payment lands).
      if (appointment.mode === 'VIRTUAL' && appointment.status === 'CONFIRMED') {
        await withPatientSelfEnrollScope(clinicId, patientId, () =>
          confirmVirtualVisit(appointment.id, clinicId)
        )
      }
      // CTO-39: count the booking (a reschedule counts as APPOINTMENT_RESCHEDULED).
      if (!context?.rescheduleFromAppointmentId) {
        const selfBooked = !performedById || performedById === patientId
        trackUsage(
          'appointment.created',
          { source: bookingSource, mode: appointment.mode },
          selfBooked ? { clinicId, userId: null, role: 'PATIENT' } : { clinicId }
        )
      }
      // CTO-37: show the time on the provider's Google Calendar. Queued and
      // non-throwing, so Google can never fail a booking.
      enqueueCalendarSync({
        kind: 'upsert',
        appointmentId: appointment.id,
        clinicId,
        userId: performedById ?? null,
      })
      return { appointment, clientSecret }
    })
}

/**
 * Creates the Stripe PaymentIntent and its PENDING Payment row for a booking
 * that needs prepayment. A failure leaves the appointment in PENDING_PAYMENT,
 * as before.
 */
const startAppointmentPayment = async (input: {
  clinicId: string
  providerId: string
  patientId: string
  appointmentId: string
  amount: number
}): Promise<string | undefined> => {
  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(input.amount * 100),
      currency: 'usd',
      metadata: {
        appointmentId: input.appointmentId,
        clinicId: input.clinicId,
        patientId: input.patientId,
        type: 'APPOINTMENT',
      },
    })

    await prisma.payment.create({
      data: {
        clinicId: input.clinicId,
        providerId: input.providerId,
        appointmentId: input.appointmentId,
        patientId: input.patientId,
        amount: input.amount,
        status: PaymentStatus.PENDING,
        stripePaymentIntentId: paymentIntent.id,
        stripeClientSecret: paymentIntent.client_secret ?? null,
        paymentChannel: 'STRIPE',
        paymentMethod: 'CARD',
      },
    })
    return paymentIntent.client_secret ?? undefined
  } catch (err) {
    console.error('Stripe PaymentIntent Error:', err)
    // We still created the appointment in PENDING_PAYMENT state
    return undefined
  }
}

export interface CreateRecurringSeriesInput {
  clinicId: string
  locationId?: string | null
  providerId: string
  serviceId: string
  patientId: string
  firstStartTime: Date | string
  firstEndTime: Date | string
  frequency: 'WEEKLY'
  numberOfSessions?: number
  endDate?: Date | string | null
}

export interface RecurringConflict {
  date: string
  reason: string
}

export const createRecurringSeries = async (
  input: CreateRecurringSeriesInput,
  performedById: string
) =>
  withPatientSelfEnrollScope(input.clinicId, input.patientId, () =>
    createRecurringSeriesInScope(input, performedById)
  )

const createRecurringSeriesInScope = async (
  input: CreateRecurringSeriesInput,
  performedById: string
): Promise<{
  appointments: Awaited<ReturnType<typeof createAppointment>>['appointment'][]
  conflicts: RecurringConflict[]
}> => {
  const firstStart = new Date(input.firstStartTime)
  const firstEnd = new Date(input.firstEndTime)
  const durationMs = firstEnd.getTime() - firstStart.getTime()

  const occurrences: { start: Date; end: Date }[] = []
  const endDate = input.endDate ? new Date(input.endDate) : null
  const maxSessions = input.numberOfSessions ?? 52

  const location =
    (input.locationId
      ? await prisma.location.findFirst({
          where: { id: input.locationId, clinicId: input.clinicId, isActive: true },
          select: { id: true, timezone: true },
        })
      : await prisma.location.findFirst({
          where: { clinicId: input.clinicId, isActive: true },
          orderBy: { createdAt: 'asc' },
          select: { id: true, timezone: true },
        })) ?? null

  if (!location) {
    throw createApiError('Location not found', 404, 'validation_error')
  }

  const recurringSeries = await prisma.appointmentSeries.create({
    data: {
      clinicId: input.clinicId,
      patientId: input.patientId,
      providerId: input.providerId,
      serviceId: input.serviceId,
      locationId: location.id,
      timezone: location.timezone,
      frequency: input.frequency,
      numberOfSessions: input.numberOfSessions ?? null,
      endDate,
    },
  })

  for (let i = 0; i < maxSessions; i++) {
    const start = new Date(firstStart)
    start.setDate(start.getDate() + i * 7)
    const end = new Date(start.getTime() + durationMs)
    if (endDate && start > endDate) break
    occurrences.push({ start, end })
  }

  const appointments: Awaited<ReturnType<typeof createAppointment>>['appointment'][] = []
  const conflicts: RecurringConflict[] = []

  for (const { start, end } of occurrences) {
    try {
      const { appointment } = await createAppointment(
        {
          locationId: location.id,
          providerId: input.providerId,
          serviceId: input.serviceId,
          patientId: input.patientId,
          startTime: start,
          endTime: end,
        },
        input.clinicId,
        {
          performedById,
          bookingSource: BookingSource.PATIENT_PORTAL,
          recurringSeriesId: recurringSeries.id,
        }
      )
      appointments.push(appointment)
    } catch (err) {
      conflicts.push({
        date: start.toISOString().split('T')[0]!,
        reason: err instanceof Error ? err.message : 'Slot unavailable',
      })
    }
  }

  await auditService.logAudit({
    clinicId: input.clinicId,
    entityType: 'AppointmentSeries',
    entityId: recurringSeries.id,
    action: 'RECURRING_SERIES_CREATED',
    newValue: {
      appointmentCount: appointments.length,
      conflictCount: conflicts.length,
      frequency: input.frequency,
    },
    performedById,
  })

  return { appointments, conflicts }
}

export interface CancelRecurringSeriesResult {
  seriesId: string
  cancelledAppointmentIds: string[]
}

/**
 * Cancels every upcoming, still-live appointment of a recurring series (past,
 * completed and already-cancelled visits are left alone). Each cancellation
 * goes through cancelAppointment, so package release, notifications,
 * waitlist offers and per-appointment audit rows behave exactly as for a
 * single cancel; the series action itself is audited too.
 */
export const cancelRecurringSeries = async (
  seriesId: string,
  clinicId: string,
  reason: string,
  performedById: string
): Promise<CancelRecurringSeriesResult> => {
  const series = await prisma.appointmentSeries.findFirst({
    where: { id: seriesId, clinicId },
    select: { id: true },
  })
  if (!series) throw createApiError('Recurring series not found', 404, 'not_found')

  const upcoming = await prisma.appointment.findMany({
    where: {
      clinicId,
      recurringSeriesId: seriesId,
      startTime: { gt: new Date() },
      status: {
        in: [
          AppointmentStatus.DRAFT,
          AppointmentStatus.PENDING_PROVIDER_APPROVAL,
          AppointmentStatus.PENDING_PAYMENT,
          AppointmentStatus.CONFIRMED,
        ],
      },
    },
    orderBy: { startTime: 'asc' },
    select: { id: true },
  })

  const cancelledAppointmentIds: string[] = []
  for (const { id } of upcoming) {
    await cancelAppointment(id, reason, performedById, { clinicId })
    cancelledAppointmentIds.push(id)
  }

  await auditService.logAudit({
    clinicId,
    entityType: 'AppointmentSeries',
    entityId: seriesId,
    action: 'RECURRING_SERIES_CANCELLED',
    newValue: { cancelledCount: cancelledAppointmentIds.length },
    performedById,
  })

  return { seriesId, cancelledAppointmentIds }
}

export interface CancelAppointmentResult {
  appointment: Awaited<ReturnType<typeof prisma.appointment.update>>
  lateCancellation: boolean
  cancellationFee?: { type: string; value: string; amount?: string }
}

export const cancelAppointment = async (
  appointmentId: string,
  reason: string,
  performedById: string,
  where: { clinicId?: string; patientId?: string; providerId?: string } = {}
): Promise<CancelAppointmentResult> => {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, ...clinicScope(), ...where },
    include: { service: true },
  })
  if (!appointment) {
    const err = new Error('Appointment not found') as ApiError
    err.statusCode = 404
    throw err
  }
  if (appointment.status === 'CANCELLED') {
    const err = new Error('Appointment is already cancelled') as ApiError
    err.statusCode = 400
    throw err
  }
  const windowHours = appointment.service.cancellationWindowHours ?? 0
  const now = new Date()
  const hoursBeforeStart = (appointment.startTime.getTime() - now.getTime()) / (1000 * 60 * 60)
  const withinWindow = hoursBeforeStart <= windowHours
  let cancellationFee: CancelAppointmentResult['cancellationFee'] | undefined
  const feeType = appointment.service.cancellationFeeType ?? 'NONE'
  if (withinWindow && feeType !== 'NONE' && appointment.service.cancellationFeeValue != null) {
    const val = Number(appointment.service.cancellationFeeValue)
    if (feeType === 'FIXED') {
      cancellationFee = { type: 'FIXED', value: val.toString(), amount: val.toString() }
    } else if (feeType === 'PERCENTAGE') {
      const amount = (Number(appointment.priceAtBooking) * val) / 100
      cancellationFee = { type: 'PERCENTAGE', value: val.toString(), amount: amount.toFixed(2) }
    }
  }
  const updated = await prisma.appointment.update({
    where: { id: appointmentId, clinicId: appointment.clinicId },
    data: {
      status: 'CANCELLED',
      cancelledAt: now,
      cancellationReason: reason,
    },
    include: {
      clinic: { select: { id: true, name: true } },
      location: { select: { id: true, name: true } },
      provider: {
        include: {
          disciplines: { include: { discipline: { select: { id: true, name: true } } } },
          user: { select: { id: true, name: true } },
        },
      },
      service: { select: { id: true, name: true, duration: true } },
      patient: { select: { id: true, name: true, email: true } },
    },
  })
  await auditService.logAudit({
    clinicId: appointment.clinicId,
    entityType: 'Appointment',
    entityId: appointmentId,
    action: 'APPOINTMENT_CANCELLED',
    fieldChanged: 'status',
    oldValue: { status: appointment.status },
    newValue: {
      status: 'CANCELLED',
      reason,
      withinCancellationWindow: withinWindow,
    },
    performedById,
  })

  if (appointment.status !== 'COMPLETED' && appointment.status !== 'NO_SHOW') {
    const releasedPackage = await packageUsageService.releasePackageSession(appointmentId)
    if (releasedPackage) {
      await auditService.logAudit({
        clinicId: appointment.clinicId,
        entityType: 'Appointment',
        entityId: appointmentId,
        action: 'PACKAGE_SESSION_RELEASED',
        newValue: {
          patientPackageId: releasedPackage.id,
        },
        performedById,
      })
    }
  }

  // Send cancellation email
  await emailService.sendAppointmentCancellation({
    to: updated.patient.email,
    patientName: updated.patient.name,
    appointmentDate: updated.startTime.toLocaleString(),
    serviceName: updated.service.name,
    reason,
  })

  try {
    await waitlistService.offerSlotToWaitlist({
      clinicId: appointment.clinicId,
      providerId: appointment.providerId,
      serviceId: appointment.serviceId,
      slotStartTime: appointment.startTime,
      slotEndTime: appointment.endTime,
      locationId: appointment.locationId,
    })
  } catch {
    // Best-effort: do not fail cancellation if waitlist offer fails
  }

  // CTO-37: take the time back off the provider's Google Calendar.
  enqueueCalendarSync({
    kind: 'delete',
    appointmentId: appointment.id,
    clinicId: appointment.clinicId,
    userId: performedById ?? null,
  })

  return {
    appointment: updated,
    lateCancellation: withinWindow,
    cancellationFee,
  }
}

export interface RescheduleAppointmentData {
  locationId?: string | null
  newStartTime: string | Date
  newEndTime: string | Date
  slotHoldId?: string
}

export const rescheduleAppointment = async (
  oldAppointmentId: string,
  data: RescheduleAppointmentData,
  performedById: string,
  where: { clinicId?: string; patientId?: string; providerId?: string } = {}
) => {
  const oldAppointment = await prisma.appointment.findFirst({
    where: { id: oldAppointmentId, ...clinicScope(), ...where },
    include: { service: true },
  })
  if (!oldAppointment) {
    const err = new Error('Appointment not found') as ApiError
    err.statusCode = 404
    throw err
  }
  if (oldAppointment.status === 'CANCELLED') {
    const err = new Error('Cannot reschedule a cancelled appointment') as ApiError
    err.statusCode = 400
    throw err
  }
  if (oldAppointment.status === 'RESCHEDULED') {
    const err = new Error('Appointment has already been rescheduled') as ApiError
    err.statusCode = 400
    throw err
  }
  const { newStartTime, newEndTime } = data
  const existingPackageUsage = await prisma.packageSessionUsage.findUnique({
    where: { appointmentId: oldAppointmentId },
  })
  const createData: CreateAppointmentData = {
    locationId: data.locationId ?? oldAppointment.locationId,
    providerId: oldAppointment.providerId,
    serviceId: oldAppointment.serviceId,
    patientId: oldAppointment.patientId,
    startTime: newStartTime,
    endTime: newEndTime,
  }
  const { appointment: newAppointment } = await createAppointment(
    createData,
    oldAppointment.clinicId,
    {
      performedById,
      excludeAppointmentId: oldAppointmentId,
      slotHoldId: data.slotHoldId,
      bookingSource: BookingSource.PATIENT_PORTAL,
      patientPackageId: existingPackageUsage?.patientPackageId,
      skipPackageSessionConsumption: Boolean(existingPackageUsage),
      rescheduleFromAppointmentId: oldAppointmentId,
    }
  )
  const updatedOld = await prisma.appointment.findUnique({
    where: { id: oldAppointmentId, clinicId: oldAppointment.clinicId },
    include: {
      clinic: { select: { id: true, name: true } },
      location: { select: { id: true, name: true } },
      provider: {
        include: {
          disciplines: { include: { discipline: { select: { id: true, name: true } } } },
          user: { select: { id: true, name: true } },
        },
      },
      service: { select: { id: true, name: true, duration: true } },
      patient: { select: { id: true, name: true, email: true } },
      rescheduledTo: {
        include: {
          clinic: { select: { id: true, name: true } },
          location: { select: { id: true, name: true } },
          provider: {
            include: {
              disciplines: { include: { discipline: { select: { id: true, name: true } } } },
              user: { select: { id: true, name: true } },
            },
          },
          service: { select: { id: true, name: true, duration: true } },
          patient: { select: { id: true, name: true, email: true } },
        },
      },
    },
  })
  await auditService.logAudit({
    clinicId: oldAppointment.clinicId,
    entityType: 'Appointment',
    entityId: oldAppointmentId,
    action: 'APPOINTMENT_RESCHEDULED',
    fieldChanged: 'status',
    oldValue: { status: oldAppointment.status, appointmentId: oldAppointmentId },
    newValue: { status: 'RESCHEDULED', newAppointmentId: newAppointment.id },
    performedById,
  })

  const transferredUsage = await packageUsageService.transferPackageSessionReservation(
    oldAppointmentId,
    newAppointment.id
  )
  if (transferredUsage) {
    await auditService.logAudit({
      clinicId: oldAppointment.clinicId,
      entityType: 'Appointment',
      entityId: newAppointment.id,
      action: 'PACKAGE_SESSION_TRANSFERRED',
      newValue: {
        fromAppointmentId: oldAppointmentId,
      },
      performedById,
    })
  }
  // CTO-37: the old slot comes off the calendar and the new one goes on. Two
  // jobs rather than one move, so a half-done sync still converges.
  enqueueCalendarSync({
    kind: 'delete',
    appointmentId: oldAppointmentId,
    clinicId: oldAppointment.clinicId,
    userId: performedById ?? null,
  })
  enqueueCalendarSync({
    kind: 'upsert',
    appointmentId: newAppointment.id,
    clinicId: oldAppointment.clinicId,
    userId: performedById ?? null,
  })

  return {
    oldAppointment: updatedOld,
    newAppointment,
  }
}

export const getAppointmentsByPatient = async (
  patientId: string,
  clinicId?: string | null,
  options?: { startDate?: Date; endDate?: Date }
) => {
  const where: Record<string, unknown> = { patientId, ...clinicScope() }
  if (clinicId) where.clinicId = clinicId
  if (options?.startDate || options?.endDate) {
    where.startTime = {}
    if (options.startDate) (where.startTime as { gte?: Date }).gte = options.startDate
    if (options.endDate) (where.startTime as { lte?: Date }).lte = options.endDate
  }
  return prisma.appointment.findMany({
    where,
    orderBy: { startTime: 'desc' },
    include: {
      location: { select: { id: true, name: true } },
      provider: {
        include: {
          disciplines: { include: { discipline: { select: { id: true, name: true } } } },
          user: { select: { id: true, name: true } },
        },
      },
      // F17: the cancellation policy (not PHI) travels with every list, so
      // the appointments list can cancel a single visit and state the real
      // terms. Without it the dialog, which is shared with the calendar
      // sheet and the patient's own actions, would quietly describe every
      // cancellation as free.
      service: {
        select: {
          id: true,
          name: true,
          cancellationWindowHours: true,
          cancellationFeeType: true,
          cancellationFeeValue: true,
        },
      },
    },
  })
}

export const getAppointmentsByProvider = async (
  providerId: string,
  clinicId?: string | null,
  options?: { startDate?: Date; endDate?: Date }
) => {
  const where: Record<string, unknown> = { providerId, ...clinicScope() }
  if (clinicId) where.clinicId = clinicId
  if (options?.startDate || options?.endDate) {
    where.startTime = {}
    if (options.startDate) (where.startTime as { gte?: Date }).gte = options.startDate
    if (options.endDate) (where.startTime as { lte?: Date }).lte = options.endDate
  }
  return prisma.appointment.findMany({
    where,
    orderBy: { startTime: 'asc' },
    include: {
      location: { select: { id: true, name: true } },
      // F17: the cancellation policy (not PHI) travels with every list, so
      // the appointments list can cancel a single visit and state the real
      // terms. Without it the dialog, which is shared with the calendar
      // sheet and the patient's own actions, would quietly describe every
      // cancellation as free.
      service: {
        select: {
          id: true,
          name: true,
          cancellationWindowHours: true,
          cancellationFeeType: true,
          cancellationFeeValue: true,
        },
      },
      patient: { select: { id: true, name: true, email: true } },
      // F3: the doctor's own list needs the provider too. Without it
      // `apt.provider` was undefined, which both left the clinician column
      // blank and silently disabled "Start scribe" (canStartScribe compares
      // appointment.provider?.id against the viewer's provider id).
      provider: { select: { id: true, firstName: true, lastName: true } },
    },
  })
}

export const getAppointmentsByClinic = async (
  clinicId: string,
  options?: { startDate?: Date; endDate?: Date }
) => {
  const where: Record<string, unknown> = { clinicId }
  if (options?.startDate || options?.endDate) {
    where.startTime = {}
    if (options.startDate) (where.startTime as { gte?: Date }).gte = options.startDate
    if (options.endDate) (where.startTime as { lte?: Date }).lte = options.endDate
  }
  return prisma.appointment.findMany({
    where,
    orderBy: { startTime: 'desc' },
    include: {
      location: { select: { id: true, name: true } },
      provider: {
        include: {
          disciplines: { include: { discipline: { select: { id: true, name: true } } } },
          user: { select: { id: true, name: true } },
        },
      },
      // F17: the cancellation policy (not PHI) travels with every list, so
      // the appointments list can cancel a single visit and state the real
      // terms. Without it the dialog, which is shared with the calendar
      // sheet and the patient's own actions, would quietly describe every
      // cancellation as free.
      service: {
        select: {
          id: true,
          name: true,
          cancellationWindowHours: true,
          cancellationFeeType: true,
          cancellationFeeValue: true,
        },
      },
      patient: { select: { id: true, name: true, email: true } },
    },
  })
}

/** F2: the widest window a calendar may ask for in one request. */
export const CALENDAR_MAX_SPAN_DAYS = 62

export interface CalendarRangeParams {
  clinicId: string
  /** Omit for every doctor in the clinic (admins and front desk only). */
  providerId?: string | null
  start: Date
  end: Date
}

/**
 * F2: a staff-side slot hold, clinic-scoped from the session.
 *
 * Thin wrappers over slotHoldService so the controller does not reach past
 * the service layer, and so the follow-up flow and the scribe screen share
 * one entry point. The hold keeps slotHoldService's advisory lock and its
 * in-lock availability re-validation, which throws 409 `invalid_slot`.
 */
export const createStaffSlotHold = async (input: slotHoldService.CreateSlotHoldInput) =>
  slotHoldService.createSlotHold(input)

export const releaseStaffSlotHold = async (
  holdId: string,
  clinicId: string,
  performedById?: string
) => slotHoldService.releaseSlotHold(holdId, clinicId, performedById)

/**
 * F2: appointments for a calendar view.
 *
 * Deliberately not one of the existing list endpoints. Two differences matter:
 *
 *  - the window is an OVERLAP test (`startTime < end AND endTime > start`), not
 *    `startTime BETWEEN`. The existing lists drop a visit that begins before
 *    the window and runs into it, which a calendar must still draw;
 *  - the span is capped, because the existing lists have neither a cap nor
 *    pagination and an admin view on a busy clinic would pull the lot.
 */
/**
 * F18 + F10: the visit type and the originating visit, for any read that
 * builds its own `select`. Five of the six appointment read sites use
 * `include`, which returns every scalar, so only the calendar needs this;
 * it exists so the next column added does not have to be hunted for.
 */
export const appointmentVisitTypeSelect = {
  visitType: true,
  followUpForId: true,
} satisfies Prisma.AppointmentSelect

export const getAppointmentsForCalendar = async (params: CalendarRangeParams) => {
  const { clinicId, providerId, start, end } = params

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw createApiError('start and end must be valid dates', 400, 'validation_error')
  }
  if (end <= start) {
    throw createApiError('end must be after start', 400, 'validation_error')
  }
  const spanDays = (end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000)
  if (spanDays > CALENDAR_MAX_SPAN_DAYS) {
    throw createApiError(
      `Choose a window of ${CALENDAR_MAX_SPAN_DAYS} days or fewer.`,
      400,
      'range_too_large'
    )
  }

  return prisma.appointment.findMany({
    where: {
      clinicId,
      ...(providerId ? { providerId } : {}),
      startTime: { lt: end },
      endTime: { gt: start },
    },
    orderBy: { startTime: 'asc' },
    select: {
      id: true,
      clinicId: true,
      providerId: true,
      serviceId: true,
      patientId: true,
      locationId: true,
      startTime: true,
      endTime: true,
      status: true,
      mode: true,
      timezone: true,
      recurringSeriesId: true,
      // F18/F10. This is the one read site with an explicit select rather
      // than an include, so a new Appointment column reaches every other
      // endpoint for free and silently never reaches the calendar. Hence the
      // shared fragment: the next field added only has to be put in one
      // place.
      ...appointmentVisitTypeSelect,
      location: { select: { id: true, name: true } },
      service: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true } },
      provider: { select: { id: true, firstName: true, lastName: true } },
    },
  })
}

export const getAppointmentById = async (
  id: string,
  where: { clinicId?: string; patientId?: string; providerId?: string } = {}
) => {
  return prisma.appointment.findFirst({
    where: { id, ...clinicScope(), ...where } as {
      id: string
      clinicId?: string
      patientId?: string
      providerId?: string
    },
    include: {
      // collectPaymentBeforeVisit is clinic policy, not PHI: the staff screen
      // uses it to decide whether Remind patient is offered at all, and the
      // patient's own page uses it to say why they were asked to pay (F11).
      clinic: { select: { id: true, name: true, collectPaymentBeforeVisit: true } },
      location: { select: { id: true, name: true } },
      provider: {
        include: {
          disciplines: { include: { discipline: { select: { id: true, name: true } } } },
          user: { select: { id: true, name: true } },
        },
      },
      // Cancellation policy (not PHI) so the UI can state it before a
      // patient or staff member cancels (F1.3).
      service: {
        select: {
          id: true,
          name: true,
          duration: true,
          cancellationWindowHours: true,
          cancellationFeeType: true,
          cancellationFeeValue: true,
        },
      },
      patient: { select: { id: true, name: true, email: true } },
    },
  })
}

export interface AppointmentTimelineEvent {
  timestamp: Date
  action: string
  performedById: string | null
  details: { oldValue?: unknown; newValue?: unknown }
}

export const getAppointmentTimeline = async (
  appointmentId: string,
  where: { clinicId?: string; patientId?: string; providerId?: string } = {}
): Promise<{ appointmentId: string; events: AppointmentTimelineEvent[] }> => {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, ...clinicScope(), ...where },
    select: { id: true, clinicId: true },
  })
  if (!appointment) {
    const err = new Error('Appointment not found') as ApiError
    err.statusCode = 404
    throw err
  }

  const logs = await prisma.auditLog.findMany({
    where: {
      clinicId: appointment.clinicId,
      entityType: 'Appointment',
      entityId: appointmentId,
    },
    orderBy: { createdAt: 'asc' },
    select: {
      createdAt: true,
      action: true,
      performedById: true,
      oldValue: true,
      newValue: true,
    },
  })

  const events: AppointmentTimelineEvent[] = logs.map((log) => ({
    timestamp: log.createdAt,
    action: log.action,
    performedById: log.performedById,
    details: {
      ...(log.oldValue != null &&
        log.oldValue !== undefined && { oldValue: log.oldValue as unknown }),
      ...(log.newValue != null &&
        log.newValue !== undefined && { newValue: log.newValue as unknown }),
    },
  }))

  return {
    appointmentId,
    events,
  }
}

export const getProviderByUserId = async (userId: string) => {
  return prisma.provider.findFirst({
    where: { userId, ...clinicScope() },
  })
}

export const updateAppointmentStatus = async (
  id: string,
  status: AppointmentStatus,
  req: Request
) => {
  const appointment = await prisma.appointment.findUnique({ where: { id, ...clinicScope() } })
  if (!appointment) {
    const err = new Error('Appointment not found') as ApiError
    err.statusCode = 404
    throw err
  }

  if (req.user?.role === 'PROVIDER') {
    const provider = await getProviderByUserId(req.user.id)
    if (!provider || provider.id !== appointment.providerId) {
      const err = new Error('Access denied') as ApiError
      err.statusCode = 403
      throw err
    }
    const allowedStatuses = ['CONFIRMED', 'COMPLETED', 'NO_SHOW', 'CANCELLED']
    if (!allowedStatuses.includes(status)) {
      const err = new Error(
        'Provider can only update status to CONFIRMED, COMPLETED, NO_SHOW, or CANCELLED'
      ) as ApiError
      err.statusCode = 403
      throw err
    }
  }

  if (req.user?.role === 'PATIENT') {
    if (appointment.patientId !== req.user.id) {
      const err = new Error('Access denied') as ApiError
      err.statusCode = 403
      throw err
    }
    const allowedStatuses = ['CANCELLED']
    if (!allowedStatuses.includes(status)) {
      const err = new Error('Patient can only cancel appointments') as ApiError
      err.statusCode = 403
      throw err
    }
  }

  if (req.user?.role === 'FRONT_DESK' && req.clinicId !== appointment.clinicId) {
    const err = new Error('Access denied') as ApiError
    err.statusCode = 403
    throw err
  }

  const updated = await prisma.appointment.update({
    where: { id, clinicId: appointment.clinicId },
    data: {
      status,
      ...(status === AppointmentStatus.CONFIRMED &&
      appointment.status === AppointmentStatus.PENDING_PROVIDER_APPROVAL
        ? { approvalStatus: ApprovalStatus.APPROVED }
        : {}),
      updatedById: req.user?.id ?? null,
    },
    include: {
      location: { select: { id: true, name: true } },
      provider: {
        include: {
          disciplines: { include: { discipline: { select: { id: true, name: true } } } },
          user: { select: { id: true, name: true } },
        },
      },
      service: { select: { id: true, name: true } },
      patient: { select: { id: true, name: true, email: true } },
    },
  })

  // Audited after the write succeeds: re-activating a cancelled appointment
  // into a now-taken slot is refused by the B1.1 constraint (409), and must
  // not leave an audit row for a change that never happened.
  const performedById = req.user?.id
  if (performedById && appointment.status !== status) {
    await auditService.logAudit({
      clinicId: appointment.clinicId,
      entityType: 'Appointment',
      entityId: id,
      action: 'UPDATE',
      fieldChanged: 'status',
      oldValue: appointment.status,
      newValue: status,
      performedById,
    })
  }

  // CTO-39: completions and no-shows (scribe adoption = approvals / completions).
  if (appointment.status !== status) {
    if (status === AppointmentStatus.COMPLETED) {
      trackUsage('appointment.completed', { mode: appointment.mode })
    } else if (status === AppointmentStatus.NO_SHOW) {
      trackUsage('appointment.no_show', { mode: appointment.mode })
    }
  }

  if (
    status === AppointmentStatus.CANCELLED &&
    appointment.status !== AppointmentStatus.CANCELLED
  ) {
    await packageUsageService.releasePackageSession(id)
  }

  // CTO-37: this is the second cancellation route (it sends no e-mail and makes
  // no waitlist offer), so the calendar has to be kept in step here too or a
  // cancellation made from the dashboard would linger on the doctor's calendar.
  if (appointment.status !== status) {
    const gone = status === AppointmentStatus.CANCELLED || status === AppointmentStatus.NO_SHOW
    enqueueCalendarSync({
      kind: gone ? 'delete' : 'upsert',
      appointmentId: id,
      clinicId: appointment.clinicId,
      userId: performedById ?? null,
    })
  }

  return updated
}
