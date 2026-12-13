/**
 * The pure window checks that run before any advisory lock is taken.
 *
 * The past-start rule is the load-bearing new one: until it existed, nothing on
 * any booking path compared the start time to now unless the service set a
 * minimum notice, and the schema default for that is zero -- so a booking last
 * Tuesday was simply accepted.
 */
import { describe, it, expect } from 'vitest'
import {
  PAST_BOOKING_TOLERANCE_MINUTES,
  validateAppointmentWindow,
} from '../services/appointmentService'

const minutesFromNow = (n: number) => new Date(Date.now() + n * 60_000)
const slot = (startMinutes: number, lengthMinutes = 30) => ({
  start: minutesFromNow(startMinutes),
  end: minutesFromNow(startMinutes + lengthMinutes),
})

describe('the past-start rule', () => {
  it('accepts a booking comfortably in the future', () => {
    const { start, end } = slot(60)
    expect(() => validateAppointmentWindow(start, end)).not.toThrow()
  })

  it('accepts the walk-in case: now plus five minutes', () => {
    // The front desk rounds "now" up to the next five minutes, and an
    // integration test pins this exact booking at 201. If this ever fails, a
    // real workflow has broken, not a test.
    const { start, end } = slot(5)
    expect(() => validateAppointmentWindow(start, end)).not.toThrow()
  })

  it('tolerates the latency between the client computing a time and the write', () => {
    const { start, end } = slot(-(PAST_BOOKING_TOLERANCE_MINUTES - 1))
    expect(() => validateAppointmentWindow(start, end)).not.toThrow()
  })

  it('refuses a start time genuinely in the past', () => {
    const { start, end } = slot(-120)
    expect(() => validateAppointmentWindow(start, end)).toThrow(/cannot start in the past/)
  })

  it('refuses just beyond the tolerance, not just well beyond it', () => {
    const { start, end } = slot(-(PAST_BOOKING_TOLERANCE_MINUTES + 2))
    expect(() => validateAppointmentWindow(start, end)).toThrow(/cannot start in the past/)
  })

  it('answers 400 past_start, so one code covers the rule everywhere', () => {
    const { start, end } = slot(-120)
    try {
      validateAppointmentWindow(start, end)
      throw new Error('expected a refusal')
    } catch (err) {
      const api = err as { statusCode?: number; code?: string }
      expect(api.statusCode).toBe(400)
      expect(api.code).toBe('past_start')
    }
  })

  it('lets staff record a visit that already happened, when they ask explicitly', () => {
    const { start, end } = slot(-120)
    expect(() => validateAppointmentWindow(start, end, { allowPastStart: true })).not.toThrow()
  })
})

describe('the checks that were already there are unchanged', () => {
  it('refuses an end before the start, override or not', () => {
    const start = minutesFromNow(60)
    const end = minutesFromNow(30)
    expect(() => validateAppointmentWindow(start, end)).toThrow(/End time must be after/)
    expect(() => validateAppointmentWindow(start, end, { allowPastStart: true })).toThrow(
      /End time must be after/
    )
  })

  it('refuses an invalid date before asking anything about when it is', () => {
    expect(() => validateAppointmentWindow(new Date('nope'), minutesFromNow(90))).toThrow(
      /must be valid dates/
    )
  })

  it('refuses a slot shorter than the minimum', () => {
    const { start, end } = slot(60, 1)
    expect(() => validateAppointmentWindow(start, end)).toThrow(/at least/)
  })
})
