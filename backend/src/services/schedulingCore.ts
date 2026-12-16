import { DateTime } from 'luxon'
import {
  AppointmentStatus,
  ApprovalStatus,
  PaymentRequirementType,
  PaymentStatus,
} from '@prisma/client'

export interface SchedulingSlot {
  providerId: string
  locationId: string | null
  serviceId: string
  timezone: string
  start: string
  end: string
}

export interface BlockedInterval {
  start: Date
  end: Date
}

export const MIN_APPOINTMENT_DURATION_MINUTES = 30
export const DEFAULT_SLOT_STEP_MINUTES = 30

/**
 * How far into the past a start time may still be accepted.
 *
 * Not zero, because the client computes `startTime` and then the request has to
 * travel and the transaction has to queue: the front desk's walk-in helper
 * rounds "now" up to the next five minutes, so it is always future at send time,
 * but a slow request should not become a 400. Two minutes absorbs that without
 * being a back-dating loophole.
 *
 * It lives here, in the pure scheduling layer, because two things depend on it
 * and they must not disagree: `validateAppointmentWindow` refuses a booking
 * outside it, and `computeProviderDaySlots` declines to OFFER a slot outside
 * it. A list that advertises a time the booking endpoint would reject is the
 * P0c defect; one constant is what keeps them in step.
 */
export const PAST_BOOKING_TOLERANCE_MINUTES = 2

/**
 * Drops slots that have already started, so a list never offers a time the
 * booking endpoint would refuse with `past_start` (P0c).
 *
 * Deliberately filters on `start`, not `end`: a slot half elapsed is not a
 * shorter appointment, it is a past one. The tolerance keeps a slot that began
 * 90 seconds ago and drops one from three minutes ago, matching
 * `validateAppointmentWindow` exactly -- the two must not disagree.
 */
export function dropPastSlots<T extends { start: string }>(slots: T[], now: Date): T[] {
  const earliestStart = now.getTime() - PAST_BOOKING_TOLERANCE_MINUTES * 60_000
  return slots.filter((slot) => new Date(slot.start).getTime() >= earliestStart)
}

export interface AppointmentLifecycleState {
  status: AppointmentStatus
  approvalStatus: ApprovalStatus
  paymentStatus: PaymentStatus
}

export function buildSlotFingerprint(slot: {
  providerId: string
  locationId: string | null
  start: string | Date
  end: string | Date
}): string {
  const start = typeof slot.start === 'string' ? slot.start : slot.start.toISOString()
  const end = typeof slot.end === 'string' ? slot.end : slot.end.toISOString()
  return [slot.providerId, slot.locationId ?? 'none', start, end].join('|')
}

export function getDateWindow(date: string, timezone: string) {
  const day = DateTime.fromISO(date, { zone: timezone })
  const start = day.startOf('day')
  const end = day.endOf('day')
  return {
    start,
    end,
    weekday: start.weekday % 7,
  }
}

export function toUtcFromLocal(date: string, time: string, timezone: string) {
  return DateTime.fromISO(`${date}T${time}`, { zone: timezone }).toUTC()
}

export function rangeOverlaps(
  first: { start: Date; end: Date },
  second: { start: Date; end: Date }
) {
  return first.start < second.end && first.end > second.start
}

export function isBlockedByIntervals(slot: { start: Date; end: Date }, blocked: BlockedInterval[]) {
  return blocked.some((interval) => rangeOverlaps(slot, interval))
}

export function buildCandidateSlots(params: {
  date: string
  timezone: string
  locationId: string | null
  providerId: string
  serviceId: string
  durationMinutes: number
  schedules: Array<{ startTime: string; endTime: string }>
  blocked: BlockedInterval[]
  stepMinutes?: number
}): SchedulingSlot[] {
  const {
    date,
    timezone,
    locationId,
    providerId,
    serviceId,
    durationMinutes,
    schedules,
    blocked,
    stepMinutes = DEFAULT_SLOT_STEP_MINUTES,
  } = params

  const slots: SchedulingSlot[] = []

  for (const schedule of schedules) {
    let cursor = toUtcFromLocal(date, schedule.startTime, timezone)
    const scheduleEnd = toUtcFromLocal(date, schedule.endTime, timezone)

    while (cursor < scheduleEnd) {
      const slotEnd = cursor.plus({ minutes: durationMinutes })
      if (slotEnd > scheduleEnd) break

      const slotRange = {
        start: cursor.toJSDate(),
        end: slotEnd.toJSDate(),
      }

      if (!isBlockedByIntervals(slotRange, blocked)) {
        slots.push({
          providerId,
          locationId,
          serviceId,
          timezone,
          start: cursor.toUTC().toISO()!,
          end: slotEnd.toUTC().toISO()!,
        })
      }

      cursor = cursor.plus({ minutes: stepMinutes })
    }
  }

  return slots
}

/**
 * How wide a hole between two shifts is treated as no hole at all.
 *
 * One minute, and it exists for exactly one reason: a shift that runs to the
 * end of the day is stored as `23:59`, because `24:00` is not a time of day.
 * A clinic open around the clock therefore has rows that stop sixty seconds
 * short of the next day's `00:00` row, and a visit beginning at 23:46 fell
 * into that gap even though the clinic never closes. A minute cannot hide a
 * real break in a clinician's day, so bridging it costs nothing; the lunch
 * hour in the split-shift test below is still a gap, and still refused.
 */
const SHIFT_BRIDGE_MINUTES = 1

interface ShiftWindow {
  start: DateTime
  end: DateTime
}

/** Shifts that overlap, or sit within SHIFT_BRIDGE_MINUTES, become one window. */
function mergeShiftWindows(windows: ShiftWindow[]): ShiftWindow[] {
  const sorted = [...windows].sort((a, b) => a.start.toMillis() - b.start.toMillis())
  const merged: ShiftWindow[] = []

  for (const window of sorted) {
    const previous = merged[merged.length - 1]
    if (previous && window.start.diff(previous.end, 'minutes').minutes <= SHIFT_BRIDGE_MINUTES) {
      previous.end = window.end > previous.end ? window.end : previous.end
      continue
    }
    merged.push({ ...window })
  }

  return merged
}

/**
 * Is this appointment engulfed by the clinician's working hours?
 *
 * `nextDaySchedules` is what lets a visit run past midnight. Availability is
 * stored as weekly rows, one weekday each, so nothing in the start day's rows
 * can ever engulf an interval that ends the following morning: a 24/7 clinic
 * refused a walk-in booked at 23:46 for a 30-minute visit, with
 * `outside_provider_hours`, which is not a refusal anyone at that front desk
 * could act on. The next day's shifts are merged in and the question is asked
 * of the merged windows instead. Omit them and the behaviour is unchanged.
 *
 * Still engulfment, not overlap: a visit spanning a lunch break is refused,
 * and that is deliberate.
 */
export function isSlotWithinSchedules(params: {
  date: string
  timezone: string
  start: Date
  end: Date
  schedules: Array<{ startTime: string; endTime: string }>
  nextDaySchedules?: Array<{ startTime: string; endTime: string }>
}) {
  const slotStart = DateTime.fromJSDate(params.start, { zone: 'utc' })
  const slotEnd = DateTime.fromJSDate(params.end, { zone: 'utc' })

  const nextDate = DateTime.fromISO(params.date, { zone: params.timezone })
    .plus({ days: 1 })
    .toISODate()

  const toWindow = (date: string) => (schedule: { startTime: string; endTime: string }) => ({
    start: toUtcFromLocal(date, schedule.startTime, params.timezone),
    end: toUtcFromLocal(date, schedule.endTime, params.timezone),
  })

  const windows = [
    ...params.schedules.map(toWindow(params.date)),
    ...(nextDate ? (params.nextDaySchedules ?? []).map(toWindow(nextDate)) : []),
  ]

  return mergeShiftWindows(windows).some(
    (window) => window.start <= slotStart && slotEnd <= window.end
  )
}

export function deriveAppointmentLifecycle(params: {
  requiresProviderApproval: boolean
  requiresPrepayment: boolean
  prepaymentType: string | null | undefined
  priceAtBooking: PrismaDecimalLike
  depositAmount?: PrismaDecimalLike | null
}) {
  const paymentRequirementType =
    params.requiresPrepayment && params.prepaymentType === 'DEPOSIT'
      ? PaymentRequirementType.DEPOSIT
      : params.requiresPrepayment
        ? PaymentRequirementType.FULL
        : PaymentRequirementType.NONE

  const approvalStatus = params.requiresProviderApproval
    ? ApprovalStatus.PENDING
    : ApprovalStatus.NOT_REQUIRED

  const appointmentStatus = params.requiresProviderApproval
    ? AppointmentStatus.PENDING_PROVIDER_APPROVAL
    : params.requiresPrepayment
      ? AppointmentStatus.PENDING_PAYMENT
      : AppointmentStatus.CONFIRMED

  const paymentStatus =
    paymentRequirementType === PaymentRequirementType.NONE
      ? PaymentStatus.NONE
      : PaymentStatus.PENDING

  const depositAmount =
    paymentRequirementType === PaymentRequirementType.DEPOSIT
      ? (params.depositAmount ?? null)
      : paymentRequirementType === PaymentRequirementType.FULL
        ? params.priceAtBooking
        : null

  return {
    appointmentStatus,
    approvalStatus,
    paymentRequirementType,
    paymentStatus,
    depositAmount,
  }
}

type PrismaDecimalLike = {
  toString(): string
} | null

export function resolveAppointmentLifecycle(params: {
  requiresProviderApproval: boolean
  paymentRequirementType: PaymentRequirementType
}): AppointmentLifecycleState {
  const requiresPayment = params.paymentRequirementType !== PaymentRequirementType.NONE

  // Payment takes precedence for the initial status to ensure the clinic gets paid first
  if (requiresPayment) {
    return {
      status: AppointmentStatus.PENDING_PAYMENT,
      approvalStatus: params.requiresProviderApproval
        ? ApprovalStatus.PENDING
        : ApprovalStatus.NOT_REQUIRED,
      paymentStatus: PaymentStatus.PENDING,
    }
  }

  if (params.requiresProviderApproval) {
    return {
      status: AppointmentStatus.PENDING_PROVIDER_APPROVAL,
      approvalStatus: ApprovalStatus.PENDING,
      paymentStatus: PaymentStatus.NONE,
    }
  }

  return {
    status: AppointmentStatus.CONFIRMED,
    approvalStatus: ApprovalStatus.NOT_REQUIRED,
    paymentStatus: PaymentStatus.NONE,
  }
}

/**
 * F11: may this appointment be paid for online, right now?
 *
 * Until F11 the answer was simply "it is PENDING_PAYMENT with a live hold",
 * because the only thing anyone paid for online was a booking being held open
 * while the card went through. A follow-up booked from a consultation is a
 * different thing: it is CONFIRMED the moment the doctor agrees it, with
 * nothing owed at the door and no hold, and the clinic may still want the
 * patient to pay before they come. The visit stands either way.
 *
 * So the rule is a predicate rather than two throws in the middle of the money
 * path, and it is pure, so every branch can be read off a table before it is
 * wired to anything that moves money.
 *
 * What stops an unpaid follow-up being cancelled: releaseExpiredPendingPayments
 * selects strictly on status PENDING_PAYMENT with a lapsed bookingHoldExpiresAt.
 * A CONFIRMED follow-up matches neither clause, so the sweep can never touch
 * it. That is what makes "even if they do not pay, they can come" true by
 * construction and not by convention.
 */
export type PaymentBlock =
  | 'invalid_state'
  | 'expired_hold'
  | 'nothing_to_pay'
  | 'invoice_partially_paid'

export interface PaymentReadiness {
  status: AppointmentStatus
  paymentStatus: PaymentStatus
  /** What this payment would charge: the deposit if there is one, else the price. */
  amountToCharge: number
  /** The hold keeping a slot open while a booking is paid for. Null if none. */
  holdExpiresAt: Date | null
  /**
   * An invoice for this visit that has been part paid, usually at the desk.
   * Charging the booking price again would take the money twice, so the link
   * refuses and the rest is collected from the invoice.
   */
  invoicePartiallyPaid?: boolean
}

export function canTakePaymentNow(
  appointment: PaymentReadiness,
  now: Date
): { ok: true } | { ok: false; code: PaymentBlock } {
  // A package-covered follow-up has a price of 0. There is no payment to take,
  // and Stripe would refuse a zero-amount intent anyway.
  if (!(appointment.amountToCharge > 0)) {
    return { ok: false, code: 'nothing_to_pay' }
  }
  if (appointment.paymentStatus === PaymentStatus.PAID) {
    return { ok: false, code: 'invalid_state' }
  }
  if (appointment.invoicePartiallyPaid) {
    return { ok: false, code: 'invoice_partially_paid' }
  }
  if (appointment.status === AppointmentStatus.PENDING_PAYMENT) {
    // Today's behaviour, unchanged: a held booking is payable until the hold
    // lapses, and after that the slot is no longer being kept.
    if (appointment.holdExpiresAt && appointment.holdExpiresAt.getTime() <= now.getTime()) {
      return { ok: false, code: 'expired_hold' }
    }
    return { ok: true }
  }
  // The new branch, and deliberately narrow: a confirmed visit with nothing
  // holding a slot open. A booking being held has a non-null hold, so it
  // cannot arrive here, and a cancelled or completed visit is refused below.
  if (appointment.status === AppointmentStatus.CONFIRMED && appointment.holdExpiresAt === null) {
    return { ok: true }
  }
  return { ok: false, code: 'invalid_state' }
}
