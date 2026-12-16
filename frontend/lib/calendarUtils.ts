import { differenceInMinutes, parseISO } from 'date-fns'
import {
  addDaysToDateKey,
  formatDateKey,
  startOfDayInZone,
  startOfWeekKey,
  zonedParts,
} from '@/lib/timezone'

/**
 * Calendar geometry and fetch windows.
 *
 * INVARIANT: nothing in this module may read the runtime's local time zone.
 *
 * A day is a calendar date key ("yyyy-MM-dd") in the clinic's display zone, and
 * it only becomes an instant at the fetch boundary, via startOfDayInZone. That
 * is the whole fix for visits landing in the wrong column: the window used to be
 * built from the browser's midnight while blocks were placed by their clock time
 * in the display zone, so the two disagreed whenever the viewer sat in another
 * zone. Reach for a date-fns `format` or a `new Date(y, m, d)` here and the bug
 * comes straight back -- use lib/timezone instead.
 */

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

/**
 * The grid covers the whole day, every day.
 *
 * It used to run 06:00 to 21:00, which quietly lost both ends: a 05:00 visit
 * was clamped onto the 6 AM row by the `Math.max(0, ...)` below, and anything
 * after 21:00 was drawn past the last row and clipped by the overlay's
 * `overflow-hidden`. In both cases the visit WAS fetched -- the windows have
 * always been true midnights -- and then hidden by the grid. Covering 00:00 to
 * 24:00 does not paper over those two bugs, it puts them out of reach: there
 * is no longer any hour for a visit to fall outside.
 */
export const DAY_START_HOUR = 0
export const DAY_END_HOUR = 24

/**
 * The hours the grid shades as "the working day" and opens scrolled to.
 *
 * PRESENTATION ONLY. This is not the clinic's hours and must never be read as
 * them: real working hours are per provider per weekday, live on the server
 * (ProviderAvailability), and are what the booking path enforces when it
 * refuses a time with `outside_provider_hours`. The frontend has no clinic
 * opening-hours source at all, so these two numbers exist to point the eye at
 * the middle of the day, nothing more. Booking outside them is perfectly
 * legal and must keep drawing normally.
 */
export const WORKING_START_HOUR = 7
export const WORKING_END_HOUR = 19

/**
 * The fetch window for the week containing `dateKey`: Monday 00:00 up to, but
 * not including, the following Monday 00:00, both in the display zone.
 *
 * The end is exclusive to match the calendar endpoint, which filters
 * `startTime < end AND endTime > start` -- so there is no one-millisecond hole
 * and a visit starting exactly at midnight is counted once. Across a DST
 * transition the window is 167 or 169 hours rather than 168, which is correct.
 */
export function getWeekRange(dateKey: string): { start: Date; end: Date } {
  const monday = startOfWeekKey(dateKey)
  return {
    start: startOfDayInZone(monday),
    end: startOfDayInZone(addDaysToDateKey(monday, 7)),
  }
}

/**
 * The fetch window for one clinic day: local midnight up to, but not including,
 * the next local midnight. 23, 24 or 25 hours depending on DST, which falls out
 * of the key arithmetic rather than being special-cased.
 */
export function getDayRange(dateKey: string): { start: Date; end: Date } {
  return {
    start: startOfDayInZone(dateKey),
    end: startOfDayInZone(addDaysToDateKey(dateKey, 1)),
  }
}

/** The seven date keys of the week containing `dateKey`, Monday first. */
export function getWeekDateKeys(dateKey: string): string[] {
  const monday = startOfWeekKey(dateKey)
  return Array.from({ length: 7 }, (_, i) => addDaysToDateKey(monday, i))
}

/**
 * "Dec 14 – Dec 20".
 *
 * `endKey` is the Sunday of the week (the seventh key), not the exclusive end of
 * the fetch window, or the label reads a day long.
 */
export function formatWeekLabel(startKey: string, endKey: string): string {
  const opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }
  return `${formatDateKey(startKey, opts)} – ${formatDateKey(endKey, opts)}`
}

/** "Mon, Dec 14" */
export function formatDayLabel(dateKey: string): string {
  return formatDateKey(dateKey, { weekday: 'short', month: 'short', day: 'numeric' })
}

/**
 * The grid's rows: one per hour of the day, each labelled.
 *
 * Returned as plain clock fields rather than Dates so no caller can format them
 * through the runtime's local zone. The grid's rows are clock positions in the
 * display zone, not instants.
 *
 * One row per hour rather than per half hour is what lets the grid show
 * twenty-four hours in the height the old one spent on fifteen. The half hour
 * is still drawn, as a hairline inside the row, because a row is tall enough
 * to hold one.
 */
export interface TimeSlot {
  hour: number
  minute: number
  /** "6 AM", "12 PM", "11 PM". */
  label: string
}

export function getTimeSlots(): TimeSlot[] {
  const slots: TimeSlot[] = []
  for (let h = DAY_START_HOUR; h < DAY_END_HOUR; h++) {
    slots.push({
      hour: h,
      minute: 0,
      label: `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`,
    })
  }
  return slots
}

/**
 * Where a visit sits on the grid, in MINUTES from midnight.
 *
 * Minutes, not rows: the caller multiplies by its own pixels-per-minute, so
 * the row height and the day's span can change without either knowing about
 * the other. While this returned fractional 30-minute slots, the two were
 * welded together and neither could move.
 */
export function getAppointmentPosition(
  startTime: string,
  endTime: string
): { topMinutes: number; durationMinutes: number } {
  const start = typeof startTime === 'string' ? parseISO(startTime) : new Date(startTime)
  const end = typeof endTime === 'string' ? parseISO(endTime) : new Date(endTime)
  // Clock time in the display zone (lib/timezone), not the runtime's local zone.
  const { hour, minute } = zonedParts(start)
  // Max(0) is now a guard against a malformed time, not a clamp that hides an
  // early visit: with DAY_START_HOUR at midnight it cannot fire for a real one.
  const topMinutes = Math.max(0, hour * 60 + minute - DAY_START_HOUR * 60)
  // A floor of fifteen minutes, so a zero-length or five-minute visit is still
  // a block the eye can find and the pointer can hit.
  const durationMinutes = Math.max(15, differenceInMinutes(end, start))
  return { topMinutes, durationMinutes }
}

// ---------------------------------------------------------------------------
// Overlapping appointments (F2)
// ---------------------------------------------------------------------------

/**
 * One appointment's horizontal slot within a day column: it occupies lane
 * `lane` of `lanes` lanes laid out side by side.
 */
export interface LaidOut<T> {
  item: T
  lane: number
  lanes: number
}

interface Placed<T> {
  item: T
  start: number
  end: number
  lane: number
}

/**
 * Lay a day's appointments out so overlapping ones sit side by side instead of
 * hiding each other.
 *
 * The calendar used to pick ONE appointment per slot with `dayApts.find(...)`,
 * so a clinic that double-books (two clinicians, or a walk-in squeezed into a
 * taken slot) simply never saw the second visit. A calendar that hides visits
 * is worse than no calendar, so every appointment is placed.
 *
 * Appointments are grouped into clusters of transitively-overlapping visits;
 * within a cluster each takes the first lane free at its start time, and the
 * whole cluster shares a lane count so the columns line up.
 */
export function layoutOverlaps<T extends { startTime: string; endTime: string }>(
  items: T[]
): LaidOut<T>[] {
  const sorted = [...items].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  )

  const out: LaidOut<T>[] = []
  let cluster: Placed<T>[] = []
  let clusterEnd = -Infinity

  const flush = () => {
    if (cluster.length === 0) return
    const lanes = Math.max(...cluster.map((c) => c.lane)) + 1
    for (const c of cluster) out.push({ item: c.item, lane: c.lane, lanes })
    cluster = []
    clusterEnd = -Infinity
  }

  for (const item of sorted) {
    const start = new Date(item.startTime).getTime()
    // A zero-or-negative length visit still needs a lane; treat it as a point.
    const end = Math.max(new Date(item.endTime).getTime(), start)

    // Nothing in the running cluster reaches this start: it begins a new one.
    if (start >= clusterEnd) flush()

    const laneEnds: number[] = []
    for (const c of cluster) {
      laneEnds[c.lane] = Math.max(laneEnds[c.lane] ?? -Infinity, c.end)
    }
    let lane = 0
    while (lane < laneEnds.length && (laneEnds[lane] ?? -Infinity) > start) lane++

    cluster.push({ item, start, end, lane })
    clusterEnd = Math.max(clusterEnd, end)
  }
  flush()

  return out
}
