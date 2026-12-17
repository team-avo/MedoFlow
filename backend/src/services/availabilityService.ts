import { DateTime } from 'luxon'
import type { Prisma, ProviderUnavailability } from '@prisma/client'
import prisma, { type TxClient } from '../config/prisma'
import type { ApiError } from '../types/errors'
import * as auditService from './auditService'
import { clinicScope } from '../config/tenantContext'
import type { BlockedInterval, SchedulingSlot } from './schedulingCore'
import {
  buildCandidateSlots,
  DEFAULT_SLOT_STEP_MINUTES,
  getDateWindow,
  isSlotWithinSchedules,
  dropPastSlots,
  MIN_APPOINTMENT_DURATION_MINUTES,
} from './schedulingCore'

const CANCELLED_STATUS = 'CANCELLED'
const RESCHEDULED_STATUS = 'RESCHEDULED'
const ONLINE_LOCATION_NAME = 'Online'

/** Either the client or a transaction: only the delegates slot computation reads. */
type SlotsDb = Pick<
  TxClient,
  'provider' | 'appointment' | 'slotHold' | 'providerUnavailability' | 'googleCalendarEvent'
>

function parseTime(timeStr: string): { hours: number; minutes: number } {
  const [h, m] = timeStr.split(':').map(Number)
  return { hours: h ?? 0, minutes: m ?? 0 }
}

function timeStringToMinutes(timeStr: string): number {
  const { hours, minutes } = parseTime(timeStr)
  return hours * 60 + minutes
}

function addMinutes(date: Date, minutes: number): Date {
  const result = new Date(date)
  result.setMinutes(result.getMinutes() + minutes)
  return result
}

function getTimeWindowMinutes(startTime: string, endTime: string): number {
  return timeStringToMinutes(endTime) - timeStringToMinutes(startTime)
}

function assertValidAvailabilityWindow(startTime: string, endTime: string) {
  const windowMinutes = getTimeWindowMinutes(startTime, endTime)

  if (windowMinutes <= 0) {
    const err = new Error('End time must be after start time') as ApiError
    err.statusCode = 400
    throw err
  }

  if (windowMinutes < MIN_APPOINTMENT_DURATION_MINUTES) {
    const err = new Error(
      `Availability windows must be at least ${MIN_APPOINTMENT_DURATION_MINUTES} minutes`
    ) as ApiError
    err.statusCode = 400
    throw err
  }
}

async function ensureOnlineLocation(providerId: string, clinicId: string) {
  let location = await prisma.location.findFirst({
    where: {
      clinicId,
      isActive: true,
      name: { equals: ONLINE_LOCATION_NAME, mode: 'insensitive' },
    },
    select: { id: true, timezone: true },
  })

  if (!location) {
    const fallbackLocation = await prisma.location.findFirst({
      where: { clinicId, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { timezone: true },
    })

    location = await prisma.location.create({
      data: {
        clinicId,
        name: ONLINE_LOCATION_NAME,
        address: 'Online',
        timezone: fallbackLocation?.timezone ?? 'UTC',
      },
      select: { id: true, timezone: true },
    })
  }

  const existingAssignment = await prisma.providerLocationAssignment.findFirst({
    where: { providerId, locationId: location.id },
    select: { id: true },
  })

  if (!existingAssignment) {
    const hasAssignments = await prisma.providerLocationAssignment.findFirst({
      where: { providerId },
      select: { id: true },
    })

    await prisma.providerLocationAssignment.create({
      data: {
        providerId,
        locationId: location.id,
        isPrimary: !hasAssignments,
      },
    })
  }

  return location.id
}

export interface GetAvailableSlotsParams {
  providerId: string
  serviceId: string
  locationId?: string | null
  serviceDurationMinutes: number
  date: string
  clinicId?: string
}

/** What slot computation needs to know about a provider (one query loads it). */
const providerForSlotsInclude = (serviceId: string) =>
  ({
    providerAvailability: true,
    locationAssignments: {
      where: { location: { isActive: true } },
      include: { location: true },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    },
    providerServices: {
      where: { serviceId },
      include: { service: true },
    },
  }) satisfies Prisma.ProviderInclude

type ProviderForSlots = Prisma.ProviderGetPayload<{
  include: ReturnType<typeof providerForSlotsInclude>
}>

type TimeRange = { startTime: Date; endTime: Date }

/** Bookings that can block a provider's slots, possibly spanning many days. */
interface ProviderBlockers {
  appointments: TimeRange[]
  holds: (TimeRange & { expiresAt: Date })[]
  unavailabilities: ProviderUnavailability[]
  /** CTO-37: busy windows synced from the provider's Google Calendar. */
  externalBusy: TimeRange[]
}

const NO_BLOCKERS: ProviderBlockers = {
  appointments: [],
  holds: [],
  unavailabilities: [],
  externalBusy: [],
}

/**
 * Where and when a provider works on one calendar date: the resolved
 * location + timezone, that date's window in the timezone, and the matching
 * weekly schedules. Pure.
 */
function resolveProviderDay(
  provider: ProviderForSlots,
  date: string,
  requestedLocationId: string | null | undefined
) {
  const assignedLocation = requestedLocationId
    ? provider.locationAssignments.find((a) => a.locationId === requestedLocationId)
    : provider.locationAssignments[0]

  const timezone =
    assignedLocation?.location.timezone ||
    provider.locationAssignments[0]?.location.timezone ||
    'UTC'
  const locationId = assignedLocation?.locationId ?? requestedLocationId ?? null

  const { start, end, weekday } = getDateWindow(date, timezone)
  const schedules = provider.providerAvailability.filter(
    (availability) =>
      availability.weekday === weekday &&
      ((availability.locationId ?? null) === (locationId ?? null) ||
        availability.locationId == null)
  )
  return { timezone, locationId, start, end, schedules }
}

/**
 * Does the requested window fall inside a shift this clinician actually works?
 *
 * The booking path had NO availability check at all: the only one lived inside
 * createSlotHold, so a staff booking made without a hold went straight through,
 * which is how a Sunday slot was accepted for a clinician who works Monday to
 * Friday. `resolveProviderDay` quietly returns an empty schedule list for a day
 * with no availability row, and `getAvailableSlots` then returns no slots at
 * all, so nothing downstream noticed.
 *
 * Deliberately NOT implemented with getAvailableSlots + buildSlotFingerprint,
 * the way createSlotHold re-validates: buildCandidateSlots walks a 30-minute
 * grid, so a walk-in booked at "now + 5 minutes" and every visit starting at
 * quarter past would be refused for landing between candidates. This asks the
 * one question that was missing, which is engulfment by a shift.
 *
 * The weekday and location filter mirrors resolveProviderDay by hand rather
 * than calling it: createAppointment has already resolved the location and the
 * timezone it stamps on the row, while resolveProviderDay derives its own from
 * the provider's assignment list, and the two can disagree when no location was
 * requested.
 *
 * Weekly shifts only. ProviderUnavailability (holidays, blocked days) is still
 * unchecked here; see the branch notes.
 */
export const findProviderHoursConflict = async (
  params: {
    providerId: string
    locationId: string
    timezone: string
    startTime: Date
    endTime: Date
  },
  db: Pick<SlotsDb, 'provider'> | Pick<TxClient, 'providerAvailability'> = prisma
): Promise<'no_hours_that_day' | 'outside_hours' | null> => {
  const client = db as Pick<TxClient, 'providerAvailability'>
  const date = DateTime.fromJSDate(params.startTime, { zone: params.timezone }).toISODate()
  if (!date) return null
  const { weekday } = getDateWindow(date, params.timezone)

  // The next weekday comes along too, because a visit beginning late in the
  // evening ends on the following date and a weekly shift row belongs to one
  // weekday; isSlotWithinSchedules merges the two before asking. Whether the
  // clinician works at all is still a question about the START day only: a
  // walk-in at 23:46 on a day off is 'no_hours_that_day', not an appointment
  // belonging to tomorrow's shift.
  const nextWeekday = (weekday + 1) % 7
  const availability = await client.providerAvailability.findMany({
    where: { providerId: params.providerId, weekday: { in: [weekday, nextWeekday] } },
    select: { startTime: true, endTime: true, locationId: true, weekday: true },
  })
  const hereOrEverywhere = availability.filter(
    (a) => (a.locationId ?? null) === params.locationId || a.locationId == null
  )
  const schedules = hereOrEverywhere.filter((a) => a.weekday === weekday)
  if (schedules.length === 0) return 'no_hours_that_day'

  return isSlotWithinSchedules({
    date,
    timezone: params.timezone,
    start: params.startTime,
    end: params.endTime,
    schedules,
    nextDaySchedules: hereOrEverywhere.filter((a) => a.weekday === nextWeekday),
  })
    ? null
    : 'outside_hours'
}

/** An unavailability row as a blocked interval (server-local clock, as stored). */
function unavailabilityToInterval(unav: ProviderUnavailability): BlockedInterval {
  const baseDate = new Date(unav.date)
  baseDate.setHours(0, 0, 0, 0)
  const unavStart = unav.startTime
    ? (() => {
        const d = new Date(baseDate)
        const [h, m] = unav.startTime.split(':').map(Number)
        d.setHours(h ?? 0, m ?? 0, 0, 0)
        return d
      })()
    : new Date(baseDate)
  const unavEnd = unav.endTime
    ? (() => {
        const d = new Date(baseDate)
        const [h, m] = unav.endTime.split(':').map(Number)
        d.setHours(h ?? 0, m ?? 0, 0, 0)
        return d
      })()
    : new Date(baseDate)
  unavEnd.setHours(23, 59, 59, 999)
  return { start: unavStart, end: unavEnd }
}

/**
 * The free slots for one provider on one date, given every blocker that might
 * touch it. Pure: blockers outside the date's window are filtered here with
 * the same predicates the per-day queries use, so callers can pass rows
 * loaded for a whole range (B1.3) or for just that day.
 */
function computeProviderDaySlots(
  provider: ProviderForSlots,
  params: {
    serviceId: string
    serviceDurationMinutes: number
    date: string
    locationId?: string | null
  },
  blockers: ProviderBlockers,
  now: Date
): SchedulingSlot[] {
  if (!provider.isActive) return []
  if (provider.providerServices.length === 0) return []

  const day = resolveProviderDay(provider, params.date, params.locationId)
  if (day.schedules.length === 0) return []

  const dayStart = day.start.toJSDate()
  const dayEnd = day.end.toJSDate()
  const overlapsDay = (r: TimeRange) => r.startTime < dayEnd && r.endTime > dayStart
  const unavUpper = day.end.plus({ milliseconds: 1 }).toJSDate()
  const bufferMinutes = provider.bufferMinutes ?? 0

  const blocked: BlockedInterval[] = []
  for (const apt of blockers.appointments) {
    if (!overlapsDay(apt)) continue
    blocked.push({
      start: new Date(apt.startTime),
      end: addMinutes(new Date(apt.endTime), bufferMinutes),
    })
  }
  for (const hold of blockers.holds) {
    if (hold.expiresAt <= now || !overlapsDay(hold)) continue
    blocked.push({ start: new Date(hold.startTime), end: new Date(hold.endTime) })
  }
  for (const unav of blockers.unavailabilities) {
    if (unav.date < dayStart || unav.date >= unavUpper) continue
    blocked.push(unavailabilityToInterval(unav))
  }
  // CTO-37: time the provider is busy elsewhere. No buffer is added: the
  // buffer is a courtesy around OUR appointments, and an outside commitment
  // carries no claim on the minutes after it.
  for (const busy of blockers.externalBusy) {
    if (!overlapsDay(busy)) continue
    blocked.push({ start: new Date(busy.startTime), end: new Date(busy.endTime) })
  }

  const candidates = buildCandidateSlots({
    date: params.date,
    timezone: day.timezone,
    locationId: day.locationId,
    providerId: provider.id,
    serviceId: params.serviceId,
    durationMinutes: Math.max(params.serviceDurationMinutes, MIN_APPOINTMENT_DURATION_MINUTES),
    schedules: day.schedules.map((schedule) => ({
      startTime: schedule.startTime,
      endTime: schedule.endTime,
    })),
    blocked,
    stepMinutes: DEFAULT_SLOT_STEP_MINUTES,
  })

  // P0c: a time that has already passed cannot be booked, so it is not offered.
  // `validateAppointmentWindow` refuses anything earlier than this with a 400
  // `past_start`, and a list that advertises a time the booking endpoint would
  // reject is the whole defect: at 22:35 the staff dialog was still showing
  // 09:00, and the voice agent was reading the four EARLIEST slots of the day
  // down the phone to an afternoon caller.
  //
  // The filter sits here rather than in `buildCandidateSlots`, which stays a
  // pure function of its arguments, and rather than in the availability
  // controller, which is only one of this function's five callers (the voice
  // agent, follow-up proposals, slot holds and the legacy provider route are
  // the others). Every path to a bookable slot runs through here.
  //
  // The boundary itself lives in `dropPastSlots`, next to the tolerance it
  // reads, so this and the booking path cannot drift apart.
  return dropPastSlots(candidates, now)
}

/**
 * Every blocker for the given providers that overlaps [from, to): live
 * appointments, active holds and unavailability days, three queries no
 * matter how many providers or days are asked about.
 */
async function loadBlockers(
  clinicId: string,
  providerIds: string[],
  from: Date,
  to: Date,
  now: Date,
  db: SlotsDb = prisma
): Promise<Map<string, ProviderBlockers>> {
  const [appointments, holds, unavailabilities, externalBusy] = await Promise.all([
    db.appointment.findMany({
      where: {
        clinicId,
        providerId: { in: providerIds },
        status: { notIn: [CANCELLED_STATUS, RESCHEDULED_STATUS] },
        startTime: { lt: to },
        endTime: { gt: from },
      },
      select: { providerId: true, startTime: true, endTime: true },
    }),
    db.slotHold.findMany({
      where: {
        clinicId,
        providerId: { in: providerIds },
        status: 'ACTIVE',
        expiresAt: { gt: now },
        startTime: { lt: to },
        endTime: { gt: from },
      },
      select: { providerId: true, startTime: true, endTime: true, expiresAt: true },
    }),
    db.providerUnavailability.findMany({
      where: { providerId: { in: providerIds }, date: { gte: from, lt: to } },
    }),
    // CTO-37: busy windows pulled from connected Google Calendars. Only the
    // synced INBOUND_BUSY rows block; the events we pushed for our own
    // appointments are already covered by the appointment itself.
    db.googleCalendarEvent.findMany({
      where: {
        clinicId,
        providerId: { in: providerIds },
        source: 'INBOUND_BUSY',
        status: { not: 'cancelled' },
        startTime: { lt: to },
        endTime: { gt: from },
      },
      select: { providerId: true, startTime: true, endTime: true },
    }),
  ])

  const byProvider = new Map<string, ProviderBlockers>()
  for (const id of providerIds) {
    byProvider.set(id, { appointments: [], holds: [], unavailabilities: [], externalBusy: [] })
  }
  for (const a of appointments) byProvider.get(a.providerId)?.appointments.push(a)
  for (const h of holds) byProvider.get(h.providerId)?.holds.push(h)
  for (const u of unavailabilities) byProvider.get(u.providerId)?.unavailabilities.push(u)
  for (const b of externalBusy) {
    if (b.providerId) byProvider.get(b.providerId)?.externalBusy.push(b)
  }
  return byProvider
}

/**
 * Pass `db` (a transaction) when the caller holds a transaction open, so the
 * reads run on its connection instead of separate ones from the pool.
 */
export const getAvailableSlots = async (
  params: GetAvailableSlotsParams,
  db: SlotsDb = prisma
): Promise<SchedulingSlot[]> => {
  const { providerId, serviceId, date, clinicId } = params

  const provider = await db.provider.findFirst({
    where: { id: providerId, isActive: true, ...(clinicId ? { clinicId } : clinicScope()) },
    include: providerForSlotsInclude(serviceId),
  })

  if (!provider) return []
  if (!provider.isActive) return []
  if (provider.providerServices.length === 0) return []

  const day = resolveProviderDay(provider, date, params.locationId)
  if (day.schedules.length === 0) return []

  const now = new Date()
  const blockers = await loadBlockers(
    provider.clinicId,
    [provider.id],
    day.start.toJSDate(),
    day.end.plus({ milliseconds: 1 }).toJSDate(),
    now,
    db
  )

  return computeProviderDaySlots(provider, params, blockers.get(provider.id) ?? NO_BLOCKERS, now)
}

export interface PreviewAvailabilityUpdateParams {
  providerId: string
  weekday: number
  /**
   * The window the weekday is becoming, or `null` when the hours are being
   * removed outright. Removing them strands every booking on that weekday,
   * which is why a delete needs this preview just as much as a narrowing does.
   */
  newStartTime: string | null
  newEndTime: string | null
}

/**
 * Which of this provider's future bookings would fall outside their hours if
 * this weekday became `newStartTime`-`newEndTime` (or `null`, meaning the
 * hours go away).
 *
 * F16: this used to read every appointment with `getDay()` and
 * `getHours()`, which are the SERVER's clock, not the clinic's. On a box in
 * UTC a 9am New York visit is 14:00 and, five days a week, a different
 * weekday from the one the doctor is editing -- so the impact preview missed
 * bookings it exists to find and invented others. Every appointment row
 * already stores the `timezone` it was booked in, so each one is read in its
 * own zone. The window strings are clinic-local wall-clock, so they need no
 * conversion: the comparison is wall-clock against wall-clock.
 */
export const previewAvailabilityUpdate = async (
  params: PreviewAvailabilityUpdateParams
): Promise<{ affectedCount: number; affectedAppointmentIds: string[] }> => {
  const { providerId, weekday, newStartTime, newEndTime } = params
  const now = new Date()

  const appointments = await prisma.appointment.findMany({
    where: {
      providerId,
      ...clinicScope(),
      status: { notIn: [CANCELLED_STATUS, RESCHEDULED_STATUS] },
      startTime: { gte: now },
    },
    select: { id: true, startTime: true, endTime: true, timezone: true },
  })

  const removing = newStartTime === null || newEndTime === null
  const newStartMinutes = newStartTime === null ? 0 : timeStringToMinutes(newStartTime)
  const newEndMinutes = newEndTime === null ? 0 : timeStringToMinutes(newEndTime)
  const affectedAppointmentIds: string[] = []

  for (const apt of appointments) {
    const zone = apt.timezone || 'UTC'
    const start = DateTime.fromJSDate(apt.startTime, { zone })
    const end = DateTime.fromJSDate(apt.endTime, { zone })
    // Luxon weekday is 1 (Monday) to 7 (Sunday); the column is 0 (Sunday) to
    // 6, the same `% 7` convention getDateWindow uses.
    if (start.weekday % 7 !== weekday) continue

    if (removing) {
      affectedAppointmentIds.push(apt.id)
      continue
    }

    const aptStartMinutes = start.hour * 60 + start.minute
    // An appointment ending exactly at midnight closes the day it began, so
    // measure its end from the start's day rather than reading 00:00 as the
    // earliest minute of the morning and calling a 23:30-00:00 visit
    // "outside" every window there is.
    const aptEndMinutes =
      end.hour * 60 + end.minute + (end.toISODate() !== start.toISODate() ? 24 * 60 : 0)

    if (aptStartMinutes < newStartMinutes || aptEndMinutes > newEndMinutes) {
      affectedAppointmentIds.push(apt.id)
    }
  }

  return {
    affectedCount: affectedAppointmentIds.length,
    affectedAppointmentIds,
  }
}

export interface CreateAvailabilityData {
  providerId: string
  locationId?: string | null
  weekday: number
  startTime: string
  endTime: string
}

export const createAvailability = async (
  data: CreateAvailabilityData,
  clinicId: string,
  performedById: string
) => {
  assertValidAvailabilityWindow(data.startTime, data.endTime)

  const provider = await prisma.provider.findFirst({
    where: { id: data.providerId, clinicId },
  })
  if (!provider) {
    const err = new Error('Provider not found') as ApiError
    err.statusCode = 404
    throw err
  }
  // CTO-34: hours for a specific location the provider works at use that
  // location (and its timezone); otherwise the online location, as before.
  const assigned = data.locationId
    ? await prisma.providerLocationAssignment.findFirst({
        where: {
          providerId: data.providerId,
          locationId: data.locationId,
          location: { clinicId, isActive: true },
        },
        select: { locationId: true },
      })
    : null
  if (data.locationId && !assigned) {
    const err = new Error('The provider does not work at that location') as ApiError
    err.statusCode = 400
    throw err
  }
  const locationId = assigned?.locationId ?? (await ensureOnlineLocation(data.providerId, clinicId))
  const created = await prisma.providerAvailability.create({
    data: {
      providerId: data.providerId,
      locationId,
      weekday: data.weekday,
      startTime: data.startTime,
      endTime: data.endTime,
    },
  })
  await auditService.logAudit({
    clinicId,
    entityType: 'ProviderAvailability',
    entityId: created.id,
    action: 'CREATE',
    performedById,
  })
  return created
}

export interface UpdateAvailabilityOptions {
  force?: boolean
}

export const updateAvailability = async (
  id: string,
  data: Partial<Pick<CreateAvailabilityData, 'weekday' | 'startTime' | 'endTime'>>,
  clinicId: string,
  performedById: string,
  options?: UpdateAvailabilityOptions
) => {
  const existing = await requireOwnAvailability(id, clinicId)

  const newWeekday = data.weekday ?? existing.weekday
  const newStartTime = data.startTime ?? existing.startTime
  const newEndTime = data.endTime ?? existing.endTime

  assertValidAvailabilityWindow(newStartTime, newEndTime)

  const preview = await previewAvailabilityUpdate({
    providerId: existing.providerId,
    weekday: newWeekday,
    newStartTime,
    newEndTime,
  })

  if (preview.affectedCount > 0 && !options?.force) {
    return {
      requiresConfirmation: true as const,
      affectedCount: preview.affectedCount,
      affectedAppointmentIds: preview.affectedAppointmentIds,
    }
  }

  // F16: this used to overwrite locationId with the online location on EVERY
  // update, so editing the start time of a window attached to a real clinic
  // site quietly moved those hours to "Online" -- and with them the timezone
  // the day window is computed in (CTO-34). Worse for the common case: a null
  // locationId means "every location this provider works at", which is what
  // ownerProviderService seeds a new owner-doctor with, so a single edit
  // narrowed their hours to one invented site. An edit to the times is an
  // edit to the times; the column is left alone.
  const updated = await prisma.providerAvailability.update({
    where: { id },
    data: {
      ...(data.weekday !== undefined && { weekday: data.weekday }),
      ...(data.startTime !== undefined && { startTime: data.startTime }),
      ...(data.endTime !== undefined && { endTime: data.endTime }),
    },
  })
  const changes: string[] = []
  if (data.weekday !== undefined && data.weekday !== existing.weekday) changes.push('weekday')
  if (data.startTime !== undefined && data.startTime !== existing.startTime)
    changes.push('startTime')
  if (data.endTime !== undefined && data.endTime !== existing.endTime) changes.push('endTime')
  for (const field of changes) {
    const oldVal = (existing as Record<string, unknown>)[field]
    const newVal = (updated as Record<string, unknown>)[field]
    if (oldVal !== newVal) {
      await auditService.logAudit({
        clinicId,
        entityType: 'ProviderAvailability',
        entityId: id,
        action: 'UPDATE',
        fieldChanged: field,
        oldValue: oldVal,
        newValue: newVal,
        performedById,
      })
    }
  }

  if (preview.affectedCount > 0 && options?.force) {
    await auditService.logAudit({
      clinicId,
      entityType: 'ProviderAvailability',
      entityId: id,
      action: 'AVAILABILITY_UPDATED_WITH_IMPACT',
      newValue: {
        affectedCount: preview.affectedCount,
        affectedAppointmentIds: preview.affectedAppointmentIds,
      },
      performedById,
    })
  }

  return updated
}

/**
 * The availability row, but only if it belongs to this clinic.
 *
 * Deliberately two queries rather than one with `include: { provider: true }`.
 * ProviderAvailability has no clinicId of its own, so row-level security does
 * not hide it -- but it DOES hide the Provider behind it, and Prisma refuses a
 * required relation that came back null: "Inconsistent query result: Field
 * provider is required". So the include form answered a cross-tenant id with a
 * 500 where it meant 404, which both looks like a server fault and tells the
 * caller the id exists somewhere. Reading the provider separately, scoped to
 * the clinic, makes "not yours" and "not there" the same answer.
 */
async function requireOwnAvailability(id: string, clinicId: string) {
  const existing = await prisma.providerAvailability.findFirst({ where: { id } })
  const provider = existing
    ? await prisma.provider.findFirst({
        where: { id: existing.providerId, clinicId },
        select: { id: true },
      })
    : null
  if (!existing || !provider) {
    const err = new Error('Availability not found') as ApiError
    err.statusCode = 404
    throw err
  }
  return existing
}

/**
 * F16: a provider's weekly hours. `providerController.getById` already
 * returns these nested inside the whole provider record, but a doctor
 * reading their own hours should not have to fetch a colleague-shaped
 * payload to do it, and that include is unordered.
 */
export const listAvailability = async (providerId: string, clinicId: string) => {
  const provider = await prisma.provider.findFirst({
    where: { id: providerId, clinicId },
    select: { id: true },
  })
  if (!provider) {
    const err = new Error('Provider not found') as ApiError
    err.statusCode = 404
    throw err
  }
  const rows = await prisma.providerAvailability.findMany({
    where: { providerId },
    orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
    select: { id: true, weekday: true, startTime: true, endTime: true, locationId: true },
  })

  // `locationId` is a bare column: ProviderAvailability declares no relation
  // to Location and no foreign key, so it cannot be `include`d. The screen
  // needs the name and the zone the hours are read in, so they are looked up
  // in one extra query rather than left for the client to join.
  const locationIds = [...new Set(rows.map((r) => r.locationId).filter((v): v is string => !!v))]
  const locations = locationIds.length
    ? await prisma.location.findMany({
        where: { id: { in: locationIds }, clinicId },
        select: { id: true, name: true, timezone: true },
      })
    : []
  const byId = new Map(locations.map((l) => [l.id, l]))

  return rows.map((row) => ({
    ...row,
    // A null locationId means every location this provider works at, which is
    // what a new owner-doctor is seeded with; it is not a missing value.
    location: row.locationId ? (byId.get(row.locationId) ?? null) : null,
  }))
}

/**
 * F16: removing a weekly window. There was no delete path at all, so hours
 * added by mistake could only be narrowed, never taken away, and a doctor
 * who does not work Fridays any more had no way to say so.
 *
 * Guarded by the same impact preview as a narrowing, and for the same
 * reason: this strands every future booking on that weekday, not merely the
 * ones outside a new window.
 */
export const deleteAvailability = async (
  id: string,
  clinicId: string,
  performedById: string,
  options?: UpdateAvailabilityOptions
) => {
  const existing = await requireOwnAvailability(id, clinicId)

  const preview = await previewAvailabilityUpdate({
    providerId: existing.providerId,
    weekday: existing.weekday,
    newStartTime: null,
    newEndTime: null,
  })

  if (preview.affectedCount > 0 && !options?.force) {
    return {
      requiresConfirmation: true as const,
      affectedCount: preview.affectedCount,
      affectedAppointmentIds: preview.affectedAppointmentIds,
    }
  }

  await prisma.providerAvailability.delete({ where: { id } })

  await auditService.logAudit({
    clinicId,
    entityType: 'ProviderAvailability',
    entityId: id,
    action: 'DELETE',
    oldValue: {
      weekday: existing.weekday,
      startTime: existing.startTime,
      endTime: existing.endTime,
    },
    performedById,
  })

  if (preview.affectedCount > 0) {
    await auditService.logAudit({
      clinicId,
      entityType: 'ProviderAvailability',
      entityId: id,
      action: 'AVAILABILITY_REMOVED_WITH_IMPACT',
      newValue: {
        affectedCount: preview.affectedCount,
        affectedAppointmentIds: preview.affectedAppointmentIds,
      },
      performedById,
    })
  }

  return { deleted: true as const }
}

/**
 * F16: the time off a provider has booked, from today forward. There was no
 * way to read it, so the only screen that could create it could not show it
 * back, and a doctor could not tell whether a block had been saved.
 */
export const listUnavailability = async (providerId: string, clinicId: string) => {
  const provider = await prisma.provider.findFirst({
    where: { id: providerId, clinicId },
    select: { id: true },
  })
  if (!provider) {
    const err = new Error('Provider not found') as ApiError
    err.statusCode = 404
    throw err
  }
  // From the start of today, so a block covering the rest of today is still
  // listed: the rows carry a date with no time.
  const from = DateTime.now().startOf('day').toJSDate()
  return prisma.providerUnavailability.findMany({
    where: { providerId, date: { gte: from } },
    orderBy: { date: 'asc' },
    select: { id: true, date: true, startTime: true, endTime: true, reason: true },
  })
}

/** F16: time off that was entered by mistake, or is no longer being taken. */
export const deleteUnavailability = async (id: string, clinicId: string, performedById: string) => {
  // Two queries, for the reason requireOwnAvailability records: the row has no
  // clinicId, RLS hides the Provider behind it, and a required relation that
  // came back null is a Prisma error rather than an empty result.
  const existing = await prisma.providerUnavailability.findFirst({ where: { id } })
  const owner = existing
    ? await prisma.provider.findFirst({
        where: { id: existing.providerId, clinicId },
        select: { id: true },
      })
    : null
  if (!existing || !owner) {
    const err = new Error('Time off not found') as ApiError
    err.statusCode = 404
    throw err
  }
  await prisma.providerUnavailability.delete({ where: { id } })
  await auditService.logAudit({
    clinicId,
    entityType: 'ProviderUnavailability',
    entityId: id,
    action: 'DELETE',
    oldValue: {
      date: existing.date,
      startTime: existing.startTime,
      endTime: existing.endTime,
    },
    performedById,
  })
  return { deleted: true as const }
}

export interface CreateUnavailabilityData {
  providerId: string
  date: string
  startTime?: string
  endTime?: string
  reason?: string
}

export const createUnavailability = async (
  data: CreateUnavailabilityData,
  clinicId: string,
  performedById: string
) => {
  const provider = await prisma.provider.findFirst({
    where: { id: data.providerId, clinicId },
  })
  if (!provider) {
    const err = new Error('Provider not found') as ApiError
    err.statusCode = 404
    throw err
  }
  const created = await prisma.providerUnavailability.create({
    data: {
      providerId: data.providerId,
      date: new Date(data.date),
      startTime: data.startTime ?? null,
      endTime: data.endTime ?? null,
      reason: data.reason ?? null,
    },
  })
  await auditService.logAudit({
    clinicId,
    entityType: 'ProviderUnavailability',
    entityId: created.id,
    action: 'CREATE',
    performedById,
  })
  return created
}
/**
 * Dates in [startDate, endDate] on which at least one eligible provider has a
 * free slot for the service. Set-based (B1.3): one query each for the
 * service and the providers (with schedules + locations), then the three
 * blocker tables once over the whole window, then a pure per-day/per-provider
 * pass in memory: a bounded number of queries instead of a round of queries
 * per day per provider. Results are identical to calling getAvailableSlots
 * for every day/provider (tested against that reference).
 */
export const getAvailableDatesInRange = async (params: {
  clinicId: string
  serviceId: string
  providerId?: string
  locationId?: string | null
  startDate: string
  endDate: string
}): Promise<string[]> => {
  const { clinicId, serviceId, providerId, locationId, startDate, endDate } = params

  const start = DateTime.fromISO(startDate).startOf('day')
  const end = DateTime.fromISO(endDate).endOf('day')
  if (!start.isValid || !end.isValid || end < start) return []

  const service = await prisma.service.findUnique({
    where: { id: serviceId, clinicId },
    select: { duration: true },
  })
  if (!service) return []

  const providers = await prisma.provider.findMany({
    where: {
      id: providerId,
      clinicId,
      isActive: true,
      providerServices: { some: { serviceId } },
    },
    include: providerForSlotsInclude(serviceId),
  })
  if (providers.length === 0) return []

  const dates: string[] = []
  for (let current = start; current <= end; current = current.plus({ days: 1 })) {
    dates.push(current.toISODate())
  }

  // Day windows are computed in each provider's own timezone (UTC-12 to
  // UTC+14), so load a day of margin on each side; computeProviderDaySlots
  // trims every blocker to the exact day window.
  const now = new Date()
  const from = DateTime.fromISO(dates[0]!, { zone: 'utc' }).minus({ days: 1 }).toJSDate()
  const to = DateTime.fromISO(dates[dates.length - 1]!, { zone: 'utc' })
    .plus({ days: 2 })
    .toJSDate()
  const blockers = await loadBlockers(
    clinicId,
    providers.map((p) => p.id),
    from,
    to,
    now
  )

  return dates.filter((date) =>
    providers.some(
      (provider) =>
        computeProviderDaySlots(
          provider,
          {
            serviceId,
            serviceDurationMinutes: service.duration,
            date,
            locationId: locationId ?? undefined,
          },
          blockers.get(provider.id) ?? NO_BLOCKERS,
          now
        ).length > 0
    )
  )
}
