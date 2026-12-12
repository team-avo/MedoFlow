import {
  startOfWeek,
  endOfWeek,
  addWeeks,
  subWeeks,
  addDays,
  format,
  parseISO,
  isSameDay,
  setHours,
  setMinutes,
  differenceInMinutes,
} from 'date-fns'
import { zonedParts } from '@/lib/timezone'

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

export const SLOT_START_HOUR = 6
export const SLOT_END_HOUR = 21
export const SLOT_INTERVAL_MINUTES = 30

export function getWeekRange(date: Date): { start: Date; end: Date } {
  const start = startOfWeek(date, { weekStartsOn: 1 })
  const end = endOfWeek(date, { weekStartsOn: 1 })
  return { start, end }
}

export function getNextWeek(date: Date): Date {
  return addWeeks(date, 1)
}

export function getPrevWeek(date: Date): Date {
  return subWeeks(date, 1)
}

export function formatWeekLabel(start: Date, end: Date): string {
  return `${format(start, 'MMM d')} – ${format(end, 'MMM d')}`
}

export function getTimeSlots(): Date[] {
  const slots: Date[] = []
  const base = new Date(2000, 0, 1)
  for (let h = SLOT_START_HOUR; h < SLOT_END_HOUR; h++) {
    for (let m = 0; m < 60; m += SLOT_INTERVAL_MINUTES) {
      slots.push(setMinutes(setHours(base, h), m))
    }
  }
  return slots
}

export function getSlotIndex(date: Date): number {
  const base = setMinutes(setHours(new Date(date), SLOT_START_HOUR), 0)
  return differenceInMinutes(date, base) / SLOT_INTERVAL_MINUTES
}

/** Mon = 0 … Sun = 6, by the appointment's weekday in the display zone. */
export function getDayColumn(date: Date): number {
  const d = zonedParts(date).weekday
  return d === 0 ? 6 : d - 1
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

export function isToday(date: Date): boolean {
  return isSameDay(date, new Date())
}

export function getWeekDates(start: Date): Date[] {
  const dates: Date[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(start)
    d.setDate(d.getDate() + i)
    dates.push(d)
  }
  return dates
}

// ---------------------------------------------------------------------------
// Day view (F2)
// ---------------------------------------------------------------------------

/** Midnight-to-midnight around `date`, the fetch window for the day view. */
export function getDayRange(date: Date): { start: Date; end: Date } {
  const start = new Date(date)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { start, end }
}

export function getNextDay(date: Date): Date {
  return addDays(date, 1)
}

export function getPrevDay(date: Date): Date {
  return addDays(date, -1)
}

export function formatDayLabel(date: Date): string {
  return format(date, 'EEE, MMM d')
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
