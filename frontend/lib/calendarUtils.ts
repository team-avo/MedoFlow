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

export const SLOT_START_HOUR = 6
export const SLOT_END_HOUR = 21
export const SLOT_INTERVAL_MINUTES = 30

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
 * The grid's row labels: one entry per half hour, labelled on the hour only.
 *
 * Returned as plain clock fields rather than Dates so no caller can format them
 * through the runtime's local zone. The grid's rows are clock positions in the
 * display zone, not instants.
 */
export interface TimeSlot {
  hour: number
  minute: number
  /** "6 AM" on the hour, empty on the half hour. */
  label: string
}

export function getTimeSlots(): TimeSlot[] {
  const slots: TimeSlot[] = []
  for (let h = SLOT_START_HOUR; h < SLOT_END_HOUR; h++) {
    for (let m = 0; m < 60; m += SLOT_INTERVAL_MINUTES) {
      slots.push({
        hour: h,
        minute: m,
        label: m === 0 ? `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}` : '',
      })
    }
  }
  return slots
}

export function getAppointmentPosition(
  startTime: string,
  endTime: string
): { top: number; height: number } {
  const start = typeof startTime === 'string' ? parseISO(startTime) : new Date(startTime)
  const end = typeof endTime === 'string' ? parseISO(endTime) : new Date(endTime)
  // Clock time in the display zone (lib/timezone), not the runtime's local zone.
  const { hour, minute } = zonedParts(start)
  const minutesFromGridStart = hour * 60 + minute - SLOT_START_HOUR * 60
  const top = Math.max(0, minutesFromGridStart / SLOT_INTERVAL_MINUTES)
  const height = Math.max(1, differenceInMinutes(end, start) / SLOT_INTERVAL_MINUTES)
  return { top, height }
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
