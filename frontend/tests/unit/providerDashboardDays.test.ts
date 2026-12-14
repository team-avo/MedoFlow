/**
 * The doctor's dashboard groups its scribe queue by day.
 *
 * It used to ask the BROWSER which day an instant fell on, so a viewer east of
 * the clinic saw a visit at 19:00Z today filed under "Tomorrow" while the row
 * itself still carried a "NOW" badge. Every case here pins the display zone,
 * so the assertions hold whatever zone the runner is in -- the property that
 * makes this a regression test rather than a coincidence.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { dayLabelForKey } from '@/components/dashboard/ProviderDashboard'
import { dateKeyInZone } from '@/lib/timezone'

const zone = (tz: string) => vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', tz)

beforeEach(() => zone('UTC'))
afterEach(() => vi.unstubAllEnvs())

describe('dayLabelForKey', () => {
  it('names today and tomorrow, and dates anything further out', () => {
    expect(dayLabelForKey('2026-12-14', '2026-12-14')).toBe('Today')
    expect(dayLabelForKey('2026-12-15', '2026-12-14')).toBe('Tomorrow')
    expect(dayLabelForKey('2026-12-16', '2026-12-14')).toBe('Wednesday, Dec 16')
  })

  it('crosses a month boundary', () => {
    expect(dayLabelForKey('2027-01-01', '2026-12-31')).toBe('Tomorrow')
    expect(dayLabelForKey('2026-12-31', '2026-12-31')).toBe('Today')
  })

  it('reads the same calendar date in every zone, because a key carries no zone', () => {
    zone('Asia/Kolkata')
    expect(dayLabelForKey('2026-12-16', '2026-12-14')).toBe('Wednesday, Dec 16')
    zone('America/Los_Angeles')
    expect(dayLabelForKey('2026-12-16', '2026-12-14')).toBe('Wednesday, Dec 16')
  })
})

describe('the clinic day a visit belongs to', () => {
  // The defect, stated as the two numbers that disagreed. A visit at 19:00Z on
  // the 14th is still the 14th in New York (14:00) but already the 15th in
  // Kolkata (00:30), and the dashboard draws New York's day.
  const evening = '2026-12-14T19:00:00.000Z'

  it("files an evening visit under the clinic's day, not the viewer's", () => {
    zone('America/New_York')
    expect(dateKeyInZone(evening)).toBe('2026-12-14')
    expect(dayLabelForKey(dateKeyInZone(evening), '2026-12-14')).toBe('Today')
  })

  it('still says Today for a viewer whose own date has already rolled over', () => {
    // Same instant, same clinic zone: the viewer's machine is irrelevant now.
    zone('America/New_York')
    const key = dateKeyInZone(evening)
    expect(dayLabelForKey(key, dateKeyInZone('2026-12-14T19:05:00.000Z'))).toBe('Today')
  })
})
