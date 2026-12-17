/**
 * One display time zone for every appointment, slot and visit time in the UI.
 *
 * Set NEXT_PUBLIC_DISPLAY_TIMEZONE to an IANA zone (e.g. "America/Los_Angeles")
 * to pin it for a deployment. Unset, the default, it is the viewer's system
 * zone. The API always speaks UTC ISO strings; clinic opening hours are defined
 * in the clinic location's zone on the server. All formatting goes through
 * Intl with one locale, so every screen shows the same slot the same way.
 */

export const DISPLAY_LOCALE = 'en-US'

type DateInput = Date | string | number

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/**
 * F20: the zone in force right now, set by DisplayTimeZoneProvider from the
 * clinic's own zone and the viewer's choice.
 *
 * Module-level rather than a hook, because 33 files make about 55 calls into
 * the formatters below and rewriting every one of them into a hook would be a
 * far larger and riskier change than the feature asks for. They re-read this
 * on the next render, which the provider forces.
 *
 * **Client only.** On the server this stays null for the life of the process:
 * one module-level zone shared between concurrent requests would print one
 * clinic's times in another clinic's zone. The server therefore keeps the
 * env-or-system behaviour below, and the provider applies the real zone after
 * mount, which also keeps the first client render identical to the server's
 * and so cannot produce a hydration mismatch.
 */
let activeDisplayTimeZone: string | null = null

export function setActiveDisplayTimeZone(tz: string | null): void {
  if (typeof window === 'undefined') return
  activeDisplayTimeZone = tz && isValidTimeZone(tz) ? tz : null
}

/** The active zone, else the configured one if valid, else the system zone. */
export function getDisplayTimeZone(): string {
  if (activeDisplayTimeZone) return activeDisplayTimeZone
  const configured = process.env.NEXT_PUBLIC_DISPLAY_TIMEZONE?.trim()
  if (configured && isValidTimeZone(configured)) return configured
  return systemTimeZone()
}

/** For tests and for the provider's own teardown. */
export function resetActiveDisplayTimeZone(): void {
  activeDisplayTimeZone = null
}

/** A short zone marker, e.g. "CST" or "IST", for labelling a column of times. */
export function displayTimeZoneAbbreviation(at: Date = new Date(), tz?: string): string {
  const timeZone = tz || getDisplayTimeZone()
  return (
    new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone, timeZoneName: 'short' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value || timeZone
  )
}

/**
 * A readable name for the display zone, e.g. "India Standard Time" or
 * "Pacific Daylight Time" (IANA ids can be legacy aliases such as
 * "Asia/Calcutta", which read oddly in the UI).
 */
export function displayTimeZoneLabel(at: Date = new Date(), tz?: string): string {
  const timeZone = tz || getDisplayTimeZone()
  const name = new Intl.DateTimeFormat(DISPLAY_LOCALE, { timeZone, timeZoneName: 'long' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value
  return name || timeZone
}

const toDate = (d: DateInput) => (d instanceof Date ? d : new Date(d))

/**
 * `tz` overrides the active display zone for this one call.
 *
 * It exists for a screen that must print times in a zone of its own without
 * moving everyone else's: the New appointment dialog lets a receptionist read
 * a day's open slots in a patient's zone, and it cannot do that through
 * `setActiveDisplayTimeZone`, because the dashboard layout keys on the zone
 * and would remount the page, closing the dialog over a half-filled booking.
 * Left out, which is the case nearly everywhere, nothing changes.
 */
function fmt(d: DateInput, options: Intl.DateTimeFormatOptions, tz?: string): string {
  const date = toDate(d)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(DISPLAY_LOCALE, {
    ...options,
    timeZone: tz || getDisplayTimeZone(),
  }).format(date)
}

/** "9:30 AM" */
export const formatTime = (d: DateInput, tz?: string) =>
  fmt(d, { hour: 'numeric', minute: '2-digit' }, tz)

/** "9:30 AM – 10:30 AM" */
export const formatTimeRange = (start: DateInput, end: DateInput) =>
  `${formatTime(start)} – ${formatTime(end)}`

/** "Oct 26, 2026" */
export const formatDate = (d: DateInput) => fmt(d, { dateStyle: 'medium' })

/** "Oct 26, 2026, 9:30 AM" */
export const formatDateTime = (d: DateInput) => fmt(d, { dateStyle: 'medium', timeStyle: 'short' })

/** "Mon, Oct 26" */
export const formatWeekdayDate = (d: DateInput, tz?: string) =>
  fmt(d, { weekday: 'short', month: 'short', day: 'numeric' }, tz)

/** "Monday, October 26" */
export const formatLongDate = (d: DateInput) =>
  fmt(d, { weekday: 'long', month: 'long', day: 'numeric' })

/** "Mon, Oct 26, 9:30 AM" */
export const formatShortDateTime = (d: DateInput) =>
  fmt(d, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** "Monday, Oct 26" */
export const formatDayHeading = (d: DateInput) =>
  fmt(d, { weekday: 'long', month: 'short', day: 'numeric' })

/** "9:30" (no AM/PM): for compact calendar blocks. */
export function formatClockShort(d: DateInput): string {
  const p = zonedParts(d)
  return `${p.hour % 12 || 12}:${String(p.minute).padStart(2, '0')}`
}

/** "Monday, October 26, 9:30 AM" */
export const formatLongDateTime = (d: DateInput) =>
  fmt(d, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export interface ZonedParts {
  year: number
  month: number // 1–12
  day: number
  /** 0 = Sunday … 6 = Saturday */
  weekday: number
  hour: number // 0–23
  minute: number
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

/** Calendar fields of an instant in the display zone, or in `tz` if given. */
export function zonedParts(d: DateInput, tz?: string): ZonedParts {
  const parts = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
    timeZone: tz || getDisplayTimeZone(),
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(toDate(d))
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? ''
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  }
}

/** "yyyy-MM-dd" of an instant in the display zone, or in `tz` if given. */
export function dateKeyInZone(d: DateInput = new Date(), tz?: string): string {
  const p = zonedParts(d, tz)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/** `key` (yyyy-MM-dd) plus `days` calendar days, as yyyy-MM-dd. */
export function addDaysToDateKey(key: string, days: number): string {
  const d = new Date(`${key}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * Format a calendar date key (yyyy-MM-dd) itself: no zone conversion, so
 * "2026-10-26" is always Oct 26 whatever the display zone.
 */
export function formatDateKey(key: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(DISPLAY_LOCALE, { ...options, timeZone: 'UTC' }).format(
    new Date(`${key}T12:00:00Z`)
  )
}

/**
 * How far east of UTC the display zone sits at `instant`, in milliseconds.
 *
 * Derived from the zoned calendar fields rather than a table, so it is correct
 * for half-hour zones (Asia/Kolkata) and for either side of a DST transition.
 */
function zoneOffsetMsAt(instant: Date): number {
  const p = zonedParts(instant)
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    instant.getUTCSeconds(),
    instant.getUTCMilliseconds()
  )
  return asUtc - instant.getTime()
}

/**
 * The first instant of calendar day `key` (yyyy-MM-dd) in the display zone.
 *
 * Two passes on purpose. The offset we need is the one in force *at* local
 * midnight, but we cannot know it until we know the instant, so the first pass
 * guesses with the offset at midnight UTC and the second corrects it with the
 * offset actually in force at the guess. Without the second pass every day that
 * contains a DST transition is off by an hour.
 *
 * On the rare days where local midnight does not exist (a zone that springs
 * forward at 00:00, e.g. America/Santiago), this resolves to 01:00 local, which
 * is genuinely the first instant of that calendar day.
 */
export function startOfDayInZone(key: string): Date {
  const guess = new Date(`${key}T00:00:00Z`)
  const firstPass = new Date(guess.getTime() - zoneOffsetMsAt(guess))
  return new Date(guess.getTime() - zoneOffsetMsAt(firstPass))
}

/**
 * The Monday (yyyy-MM-dd) of the week containing `key`, weeks starting Monday.
 *
 * No zone is involved: which weekday a calendar date falls on is the same in
 * every zone, so this is pure key arithmetic.
 */
export function startOfWeekKey(key: string): string {
  const day = new Date(`${key}T12:00:00Z`).getUTCDay()
  return addDaysToDateKey(key, -(day === 0 ? 6 : day - 1))
}

/** True when `key` is today in the display zone. */
export function isTodayKey(key: string, now: DateInput = new Date()): boolean {
  return key === dateKeyInZone(now)
}

/**
 * A slot's time for a slot list. Availability is requested per clinic
 * calendar day (`pickedDate`, yyyy-MM-dd); when the slot falls on another
 * date in the display zone, e.g. Los Angeles afternoons seen from India,
 * the date is added so the list is never ambiguous: "12:30 AM · Tue, Oct 27".
 */
export function formatSlotTime(start: DateInput, pickedDate?: string | null, tz?: string): string {
  const time = formatTime(start, tz)
  if (!pickedDate || dateKeyInZone(start, tz) === pickedDate) return time
  return `${time} · ${formatWeekdayDate(start, tz)}`
}
