/**
 * Where a full-day grid opens.
 *
 * Covering all twenty-four hours is only an improvement if the pane does not
 * then open on an empty midnight. This is the whole of that decision, pulled
 * out as a pure function so it can be pinned without a DOM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openAtMinutes } from '@/components/calendar/ScheduleScroller'
import type { ScheduleColumn } from '@/components/calendar/ScheduleGrid'
import { WORKING_START_HOUR } from '@/lib/calendarUtils'

const zone = (tz: string) => vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', tz)

beforeEach(() => zone('UTC'))
afterEach(() => vi.unstubAllEnvs())

const visit = (startTime: string, endTime: string) =>
  ({
    id: `a-${startTime}`,
    startTime,
    endTime,
    status: 'CONFIRMED',
    patient: { id: 'p', name: 'Patient' },
    service: { id: 's', name: 'Consultation' },
    provider: { id: 'pr', firstName: 'Ada', lastName: 'Hopper' },
  }) as unknown as ScheduleColumn['appointments'][number]

const column = (key: string, appointments: ScheduleColumn['appointments'] = []) => ({
  key,
  appointments,
})

/** A date that is not today, so "now" never enters the calculation. */
const OTHER_DAY = '2026-06-10'
const noon = new Date('2026-12-15T12:00:00.000Z')

describe('openAtMinutes', () => {
  it('opens just before the working day when nothing is booked', () => {
    expect(openAtMinutes([column(OTHER_DAY)], noon)).toBe(WORKING_START_HOUR * 60 - 30)
  })

  it('stays on the working day when the first visit is later than it', () => {
    const afternoon = [
      column(OTHER_DAY, [visit(`${OTHER_DAY}T14:00:00Z`, `${OTHER_DAY}T14:30:00Z`)]),
    ]
    expect(openAtMinutes(afternoon, noon)).toBe(WORKING_START_HOUR * 60 - 30)
  })

  it('reaches back for an early visit, so it is never the thing you must hunt for', () => {
    const early = [column(OTHER_DAY, [visit(`${OTHER_DAY}T05:30:00Z`, `${OTHER_DAY}T06:00:00Z`)])]
    // 05:30 minus the half-hour lead-in.
    expect(openAtMinutes(early, noon)).toBe(5 * 60)
  })

  it('takes the earliest visit across a whole week, not the first column', () => {
    const week = [
      column('2026-06-08', [visit('2026-06-08T14:00:00Z', '2026-06-08T14:30:00Z')]),
      column('2026-06-09', [visit('2026-06-09T06:00:00Z', '2026-06-09T06:30:00Z')]),
    ]
    expect(openAtMinutes(week, noon)).toBe(5 * 60 + 30)
  })

  it('never scrolls above the top of the day', () => {
    const midnight = [
      column(OTHER_DAY, [visit(`${OTHER_DAY}T00:10:00Z`, `${OTHER_DAY}T00:40:00Z`)]),
    ]
    expect(openAtMinutes(midnight, noon)).toBe(0)
  })

  it('counts the current time when the period includes today', () => {
    // Today, nothing booked, and it is already past the working-day start:
    // the working hour still wins, because it is the earlier of the two.
    const today = [column('2026-12-15')]
    expect(openAtMinutes(today, noon)).toBe(WORKING_START_HOUR * 60 - 30)

    // Before the working day begins, now is what matters.
    const dawn = new Date('2026-12-15T04:00:00.000Z')
    expect(openAtMinutes(today, dawn)).toBe(3 * 60 + 30)
  })

  it('asks the clinic clock what "now" is, not the runtime', () => {
    zone('Asia/Kolkata')
    // 04:00Z is 09:30 in Kolkata, which is past the working-day start, so the
    // working hour wins; under a UTC reading of the same instant it would not.
    const todayInKolkata = [column('2026-12-15')]
    expect(openAtMinutes(todayInKolkata, new Date('2026-12-15T04:00:00.000Z'))).toBe(
      WORKING_START_HOUR * 60 - 30
    )
  })
})
