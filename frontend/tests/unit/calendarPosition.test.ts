/**
 * Where a visit sits on the grid.
 *
 * This had no unit test at all: its contract was enforced only indirectly,
 * through the `calc(...)` strings asserted in the component test, which pin
 * the horizontal lanes and say nothing about the vertical. That gap is how a
 * grid that ran 06:00 to 21:00 could clamp a 5 AM visit onto the 6 AM row and
 * draw a 10 PM one past its last row, for months, with every test green.
 *
 * The zone is stubbed in every case, because which hour a visit sits on is a
 * question about the clinic's clock and not the machine running the tests.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DAY_END_HOUR,
  DAY_START_HOUR,
  getAppointmentPosition,
  getTimeSlots,
} from '@/lib/calendarUtils'

const zone = (tz: string) => vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', tz)

beforeEach(() => zone('UTC'))
afterEach(() => vi.unstubAllEnvs())

/** Minutes from midnight, as the hour the user would read. */
const at = (minutes: number) => `${Math.floor(minutes / 60)}:${minutes % 60}`

describe('getAppointmentPosition', () => {
  it('measures from midnight, in minutes', () => {
    const { topMinutes, durationMinutes } = getAppointmentPosition(
      '2026-12-15T09:00:00.000Z',
      '2026-12-15T09:30:00.000Z'
    )
    expect(topMinutes).toBe(540)
    expect(durationMinutes).toBe(30)
  })

  it('keeps a visit that does not start on the half hour off the boundary', () => {
    // A 09:15 start used to match no cell at all under per-cell rendering.
    expect(
      getAppointmentPosition('2026-12-15T09:15:00.000Z', '2026-12-15T09:45:00.000Z')
    ).toMatchObject({ topMinutes: 555, durationMinutes: 30 })
  })

  it('places an early-morning visit at its own hour, not stacked on the top row', () => {
    // THE REGRESSION. Under the 06:00 grid this came back as top 0, i.e. drawn
    // at 6 AM, indistinguishable from a visit that really was at 6.
    const early = getAppointmentPosition('2026-12-15T05:00:00.000Z', '2026-12-15T05:30:00.000Z')
    expect(early.topMinutes).toBe(300)
    expect(at(early.topMinutes)).toBe('5:0')

    const six = getAppointmentPosition('2026-12-15T06:00:00.000Z', '2026-12-15T06:30:00.000Z')
    expect(early.topMinutes).toBeLessThan(six.topMinutes)
  })

  it('places a late-evening visit inside the grid instead of past its last row', () => {
    // Under the 21:00 grid this landed below the last row and was then clipped
    // out of sight by the overlay's overflow-hidden.
    const late = getAppointmentPosition('2026-12-15T23:30:00.000Z', '2026-12-16T00:00:00.000Z')
    expect(late.topMinutes).toBe(1410)
    expect(late.topMinutes + late.durationMinutes).toBe(DAY_END_HOUR * 60)
  })

  it('reads the clock in the display zone, not the runtime zone', () => {
    // 19:00Z is 14:00 in New York. The row is New York's.
    zone('America/New_York')
    expect(
      getAppointmentPosition('2026-12-15T19:00:00.000Z', '2026-12-15T19:30:00.000Z')
    ).toMatchObject({ topMinutes: 14 * 60 })

    // Kolkata is +5:30, which catches an integer-hour assumption. The same
    // instant is 00:30 there, on the NEXT calendar day: 30 minutes past
    // midnight is the right row, and the page puts it in the right column by
    // bucketing on the display-zone date key. Position and column have to
    // agree about the zone, which is what the old grid got wrong.
    zone('Asia/Kolkata')
    expect(
      getAppointmentPosition('2026-12-15T19:00:00.000Z', '2026-12-15T19:30:00.000Z')
    ).toMatchObject({ topMinutes: 30 })
  })

  it('gives a zero-length visit a block the pointer can still hit', () => {
    expect(
      getAppointmentPosition('2026-12-15T09:00:00.000Z', '2026-12-15T09:00:00.000Z').durationMinutes
    ).toBe(15)
  })

  it('measures a long visit by its real length', () => {
    expect(
      getAppointmentPosition('2026-12-15T09:00:00.000Z', '2026-12-15T12:00:00.000Z').durationMinutes
    ).toBe(180)
  })
})

describe('getTimeSlots', () => {
  it('covers the whole day, one row per hour', () => {
    const slots = getTimeSlots()
    expect(slots).toHaveLength(DAY_END_HOUR - DAY_START_HOUR)
    expect(slots[0]).toMatchObject({ hour: 0, minute: 0, label: '12 AM' })
    expect(slots[12]).toMatchObject({ hour: 12, label: '12 PM' })
    expect(slots.at(-1)).toMatchObject({ hour: 23, label: '11 PM' })
  })

  it('labels every row, so no hour of the rail is blank', () => {
    expect(getTimeSlots().every((s) => s.label.length > 0)).toBe(true)
  })

  it('leaves no hour of the day without a row', () => {
    const hours = getTimeSlots().map((s) => s.hour)
    expect(hours).toEqual(Array.from({ length: 24 }, (_, i) => i))
  })
})
