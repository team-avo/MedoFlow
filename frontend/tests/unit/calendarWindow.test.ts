/**
 * The regression test for visits drawn on the wrong day.
 *
 * The calendar used to build its fetch window from the BROWSER's midnight while
 * placing blocks by their clock time in the CLINIC's display zone, so any viewer
 * outside the clinic's zone saw visits in the wrong column, or not at all.
 *
 * Every case below stubs a display zone and then asserts the window as absolute
 * instants. Under the old code those instants were the test runner's local
 * midnights, so this file is red on the pre-fix code and green here WHATEVER
 * zone the runner is in -- which is what makes it a regression test rather than
 * a coincidence that happens to hold on one machine.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import {
  formatDayLabel,
  formatWeekLabel,
  getDayRange,
  getWeekDateKeys,
  getWeekRange,
} from '@/lib/calendarUtils'
import { dateKeyInZone } from '@/lib/timezone'

const zone = (tz: string) => vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', tz)

beforeEach(() => zone('UTC'))
afterEach(() => vi.unstubAllEnvs())

describe('the day window is the clinic day, not the browser day', () => {
  it('spans clinic midnight to clinic midnight in Los Angeles', () => {
    zone('America/Los_Angeles')
    const { start, end } = getDayRange('2026-12-14')
    expect(start.toISOString()).toBe('2026-12-14T08:00:00.000Z')
    expect(end.toISOString()).toBe('2026-12-15T08:00:00.000Z')
  })

  it('spans clinic midnight to clinic midnight in Kolkata', () => {
    zone('Asia/Kolkata')
    const { start, end } = getDayRange('2026-12-14')
    expect(start.toISOString()).toBe('2026-12-13T18:30:00.000Z')
    expect(end.toISOString()).toBe('2026-12-14T18:30:00.000Z')
  })

  it('is 23 hours on the day the clocks go forward', () => {
    zone('America/Los_Angeles')
    const { start, end } = getDayRange('2027-03-14')
    expect(end.getTime() - start.getTime()).toBe(23 * 60 * 60 * 1000)
  })

  it('is 25 hours on the day the clocks go back', () => {
    zone('America/Los_Angeles')
    const { start, end } = getDayRange('2027-11-07')
    expect(end.getTime() - start.getTime()).toBe(25 * 60 * 60 * 1000)
  })
})

describe('the week window', () => {
  it('runs Monday midnight to the following Monday midnight, end exclusive', () => {
    zone('America/Los_Angeles')
    // Thursday 17 December 2026 sits in the week beginning Monday the 14th.
    const { start, end } = getWeekRange('2026-12-17')
    expect(start.toISOString()).toBe('2026-12-14T08:00:00.000Z')
    expect(end.toISOString()).toBe('2026-12-21T08:00:00.000Z')
  })

  it('names the seven days of that week, Monday first', () => {
    expect(getWeekDateKeys('2026-12-17')).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ])
  })

  it('labels the week by its Sunday, not by the exclusive window end', () => {
    const keys = getWeekDateKeys('2026-12-17')
    // Reading the window's own end here would say "Dec 14 – Dec 21", a day long.
    expect(formatWeekLabel(keys[0]!, keys[6]!)).toBe('Dec 14 – Dec 20')
  })
})

describe('a visit belongs to the column its clinic date names', () => {
  it('puts one instant in different columns depending only on the clinic zone', () => {
    // 03:00 UTC on the 15th is still the evening of the 14th in Los Angeles.
    const instant = '2026-12-15T03:00:00.000Z'
    zone('America/Los_Angeles')
    expect(dateKeyInZone(instant)).toBe('2026-12-14')
    zone('UTC')
    expect(dateKeyInZone(instant)).toBe('2026-12-15')
  })

  it('renders a date key the same whatever the display zone', () => {
    zone('Asia/Kolkata')
    const kolkata = formatDayLabel('2026-12-14')
    zone('America/Los_Angeles')
    // The key is a calendar date, so it must not shift when the zone changes.
    expect(formatDayLabel('2026-12-14')).toBe(kolkata)
    expect(kolkata).toBe('Mon, Dec 14')
  })
})
