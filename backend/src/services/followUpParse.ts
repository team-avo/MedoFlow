/**
 * F2: the follow-up the provider and patient agreed out loud.
 *
 * Mirrors `parseScribeOrders` in rxMappingService: accept whatever shape the
 * model produced, keep only what is clearly stated, and never invent one. A
 * follow-up becomes a held slot and then a booked appointment, so a wrong
 * one costs the clinic a real appointment slot — the bar for keeping it is
 * deliberately high.
 */

/** Longest interval we will act on: beyond this, a doctor books it by hand. */
export const MAX_FOLLOW_UP_DAYS = 365
/** Shortest: "come back tomorrow" is 1; "later today" is not a follow-up visit. */
export const MIN_FOLLOW_UP_DAYS = 1
const MAX_RAW_TEXT = 500

export interface ScribeFollowUp {
  /** Whole days from this visit to the proposed one. */
  intervalDays: number
  /** What was actually said, for the doctor to check the proposal against. */
  rawText: string | null
}

/** Words the model may return instead of a number. */
const WORD_INTERVALS: Record<string, number> = {
  tomorrow: 1,
  'a day': 1,
  'a week': 7,
  week: 7,
  fortnight: 14,
  'two weeks': 14,
  'a fortnight': 14,
  'a month': 30,
  month: 30,
  'three months': 90,
  'six months': 180,
  'a year': 365,
  year: 365,
}

const UNIT_DAYS: Record<string, number> = {
  day: 1,
  days: 1,
  week: 7,
  weeks: 7,
  month: 30,
  months: 30,
  year: 365,
  years: 365,
}

/** "5" | "5 days" | "two weeks" | 5 → whole days, or null when unreadable. */
const asIntervalDays = (value: unknown): number | null => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return clampInterval(Math.round(value))
  }
  if (typeof value !== 'string') return null

  const text = value.trim().toLowerCase()
  if (!text) return null

  // "5", "5 days", "6 weeks", "3 months"
  const match = text.match(/^(\d+(?:\.\d+)?)\s*([a-z]+)?$/)
  if (match) {
    const n = Number.parseFloat(match[1]!)
    if (!Number.isFinite(n)) return null
    const unit = match[2]
    const perUnit = unit ? UNIT_DAYS[unit] : 1
    // An unrecognised unit means we did not understand it; do not guess.
    if (unit && !perUnit) return null
    return clampInterval(Math.round(n * (perUnit ?? 1)))
  }

  const worded = WORD_INTERVALS[text]
  return worded ? clampInterval(worded) : null
}

/** Out-of-range intervals are rejected, not squashed to a boundary. */
const clampInterval = (days: number): number | null =>
  days >= MIN_FOLLOW_UP_DAYS && days <= MAX_FOLLOW_UP_DAYS ? days : null

/**
 * The follow-up the model reported, or null. Null means "no follow-up
 * proposal", which is always a safe answer: the doctor can still book one.
 */
export function parseScribeFollowUp(value: unknown): ScribeFollowUp | null {
  if (value === null || value === undefined) return null

  // A bare number or string ("5", "two weeks") is accepted as the interval.
  if (typeof value === 'number' || typeof value === 'string') {
    const intervalDays = asIntervalDays(value)
    return intervalDays === null ? null : { intervalDays, rawText: null }
  }

  if (typeof value !== 'object' || Array.isArray(value)) return null

  const rec = value as Record<string, unknown>

  // An explicit negative ("followUp": {"agreed": false}) is not a follow-up.
  if (rec.agreed === false || rec.needed === false) return null

  const intervalDays = asIntervalDays(
    rec.intervalDays ?? rec.interval_days ?? rec.interval ?? rec.days ?? rec.inDays
  )
  if (intervalDays === null) return null

  const rawSource = rec.rawText ?? rec.raw_text ?? rec.text ?? rec.quote ?? rec.said
  const rawText =
    typeof rawSource === 'string' && rawSource.trim()
      ? rawSource.trim().slice(0, MAX_RAW_TEXT)
      : null

  return { intervalDays, rawText }
}
