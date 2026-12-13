/**
 * The zoned -> instant direction of lib/timezone.
 *
 * Every case pins the display zone, so these assertions hold whatever zone the
 * test runner's machine is in. That is the whole point: the bug these helpers
 * fix was a window built in one zone and rendered in another, and a test that
 * silently agrees with the runner's clock cannot see it.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { dateKeyInZone, isTodayKey, startOfDayInZone, startOfWeekKey } from '@/lib/timezone'

const zone = (tz: string) => vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', tz)

beforeEach(() => zone('UTC'))
afterEach(() => vi.unstubAllEnvs())

describe('startOfDayInZone', () => {
  it('resolves local midnight on both sides of a DST boundary', () => {
    zone('America/Los_Angeles')
    // PDT, UTC-7.
    expect(startOfDayInZone('2026-07-01').toISOString()).toBe('2026-07-01T07:00:00.000Z')
    // PST, UTC-8.
    expect(startOfDayInZone('2026-01-15').toISOString()).toBe('2026-01-15T08:00:00.000Z')
  })

  it('handles a half-hour offset, which an integer-hour assumption would miss', () => {
    zone('Asia/Kolkata')
    expect(startOfDayInZone('2026-12-14').toISOString()).toBe('2026-12-13T18:30:00.000Z')
  })

  it('is exactly the first instant of the day it names', () => {
    zone('Asia/Kolkata')
    const start = startOfDayInZone('2026-12-14')
    expect(dateKeyInZone(start)).toBe('2026-12-14')
    expect(dateKeyInZone(new Date(start.getTime() - 1))).toBe('2026-12-13')
  })
})

describe('startOfWeekKey', () => {
  it('finds the Monday of the week, from any day in it', () => {
    expect(startOfWeekKey('2026-12-14')).toBe('2026-12-14') // a Monday
    expect(startOfWeekKey('2026-12-17')).toBe('2026-12-14')
    // Sunday belongs to the week that began the previous Monday, not the next.
    expect(startOfWeekKey('2026-12-20')).toBe('2026-12-14')
  })

  it('does not depend on the display zone, because a weekday never does', () => {
    zone('Pacific/Kiritimati')
    const far = startOfWeekKey('2026-12-17')
    zone('Pacific/Midway')
    expect(startOfWeekKey('2026-12-17')).toBe(far)
  })
})

describe('isTodayKey', () => {
  it('asks the question in the clinic zone, not the runtime one', () => {
    zone('Asia/Kolkata')
    // 20:00 UTC on the 13th is already the 14th in Kolkata.
    const now = new Date('2026-12-13T20:00:00.000Z')
    expect(isTodayKey('2026-12-14', now)).toBe(true)
    expect(isTodayKey('2026-12-13', now)).toBe(false)
  })
})
