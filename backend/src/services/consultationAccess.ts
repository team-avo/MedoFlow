import { DateTime } from 'luxon'

/**
 * When a visit's consultation room may be opened (F3.4).
 *
 * A doctor shared their screen on 9 December and a visit from 8 December
 * still opened the consultation room, minting a fresh 24-hour join token for
 * a consultation that was over. Four separate entry points had no date check
 * at all, so this rule lives in one place and every one of them asks it.
 *
 * The window closes at the END OF THE VISIT'S OWN CALENDAR DAY, in the
 * clinic's zone — not at the appointment's end time. A consultation that
 * overruns its slot is completely normal and must not be cut off mid-call,
 * which is exactly what a tighter rule would do. Yesterday's visit is closed.
 */

/** A visit can only be opened from these states. */
export const CONSULTATION_OPEN_STATUSES = ['CONFIRMED', 'COMPLETED'] as const

export interface ConsultationWindow {
  /** A Date from Prisma, or an ISO string once it has been through JSON. */
  startTime: Date | string
  endTime?: Date | string
  status: string
  /** IANA zone; appointments default to "UTC" in the schema. */
  timezone?: string | null
}

/** Normalise a possibly-bad stored zone to something luxon accepts. */
const zoneOf = (appointment: ConsultationWindow): string => {
  const zone = appointment.timezone?.trim()
  if (!zone) return 'UTC'
  return DateTime.now().setZone(zone).isValid ? zone : 'UTC'
}

/** The visit's start as a zoned luxon instant, invalid if the date is unreadable. */
const startOf = (appointment: ConsultationWindow): DateTime => {
  const raw = appointment.startTime
  const js = raw instanceof Date ? raw : new Date(raw)
  return DateTime.fromJSDate(js, { zone: zoneOf(appointment) })
}

/**
 * The instant the room stops opening: midnight at the end of the visit's day,
 * in the clinic's zone. An unreadable start date yields an invalid Date, which
 * every comparison below treats as closed.
 */
export const consultationClosesAt = (appointment: ConsultationWindow): Date =>
  startOf(appointment).endOf('day').toJSDate()

/**
 * True while this visit's consultation room may still be opened.
 *
 * Fails CLOSED when the visit has no readable start date. Opening a room is a
 * PHI surface that mints a 24-hour join token, so a caller that forgot to load
 * `startTime` must be refused loudly rather than quietly skip the check.
 */
export const canOpenConsultation = (
  appointment: ConsultationWindow,
  now: Date = new Date()
): boolean => {
  if (!CONSULTATION_OPEN_STATUSES.includes(appointment.status as 'CONFIRMED')) return false
  const closesAt = consultationClosesAt(appointment).getTime()
  if (Number.isNaN(closesAt)) return false
  return now.getTime() <= closesAt
}

/**
 * Why the room will not open, as a sentence for the clinician, or null when it
 * will. Says the date rather than just refusing, so nobody has to guess.
 */
export const consultationClosedReason = (
  appointment: ConsultationWindow,
  now: Date = new Date()
): string | null => {
  if (canOpenConsultation(appointment, now)) return null

  if (!CONSULTATION_OPEN_STATUSES.includes(appointment.status as 'CONFIRMED')) {
    return 'This appointment must be confirmed or completed to start a consultation'
  }
  const start = startOf(appointment)
  if (!start.isValid) {
    return 'This appointment has no readable date, so its consultation room cannot be opened.'
  }
  const day = start.toFormat('d LLLL yyyy')
  return `This visit was on ${day}. Its consultation room closed at the end of that day; book a new appointment to see this patient again.`
}
