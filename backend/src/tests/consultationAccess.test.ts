import { describe, it, expect } from 'vitest'
import {
  canOpenConsultation,
  consultationClosesAt,
  consultationClosedReason,
} from '../services/consultationAccess'

/** A visit on 14 Dec 2026, 09:00–09:30 in the given zone. */
const visit = (over: Partial<Parameters<typeof canOpenConsultation>[0]> = {}) => ({
  startTime: new Date('2026-12-14T09:00:00.000Z'),
  endTime: new Date('2026-12-14T09:30:00.000Z'),
  status: 'CONFIRMED',
  timezone: 'UTC',
  ...over,
})

const at = (iso: string) => new Date(iso)

describe('canOpenConsultation', () => {
  it('opens during the visit', () => {
    expect(canOpenConsultation(visit(), at('2026-12-14T09:15:00.000Z'))).toBe(true)
  })

  it('opens before the visit on the same day', () => {
    // Doctors routinely open the room a few minutes early.
    expect(canOpenConsultation(visit(), at('2026-12-14T08:45:00.000Z'))).toBe(true)
  })

  it('still opens when the consultation overruns its slot', () => {
    // 3 hours past the booked end, same day: a long consult must not be cut off.
    expect(canOpenConsultation(visit(), at('2026-12-14T12:30:00.000Z'))).toBe(true)
  })

  it('opens at the last moment of the visit day', () => {
    expect(canOpenConsultation(visit(), at('2026-12-14T23:59:59.000Z'))).toBe(true)
  })

  it('refuses the next day — the bug this fixes', () => {
    // A visit on the 14th opened fine on the 15th before this rule existed.
    expect(canOpenConsultation(visit(), at('2026-12-15T00:00:01.000Z'))).toBe(false)
    expect(canOpenConsultation(visit(), at('2026-12-15T09:00:00.000Z'))).toBe(false)
  })

  it('refuses a cancelled or no-show visit even on the day', () => {
    for (const status of ['CANCELLED', 'NO_SHOW', 'RESCHEDULED', 'PENDING_PAYMENT', 'DRAFT']) {
      expect(canOpenConsultation(visit({ status }), at('2026-12-14T09:15:00.000Z'))).toBe(false)
    }
  })

  it('allows a completed visit on the day, so a doctor can finish writing it up', () => {
    expect(
      canOpenConsultation(visit({ status: 'COMPLETED' }), at('2026-12-14T18:00:00.000Z'))
    ).toBe(true)
  })

  it('closes at the end of the CLINIC day, not the server day', () => {
    const tokyo = visit({ timezone: 'Asia/Tokyo' })
    // 2026-12-14T23:00Z is already the 15th in Tokyo, so the window has closed
    // even though it is still the 14th in UTC.
    expect(canOpenConsultation(tokyo, at('2026-12-14T23:00:00.000Z'))).toBe(false)
    // 14:00Z is 23:00 on the 14th in Tokyo: still open.
    expect(canOpenConsultation(tokyo, at('2026-12-14T14:00:00.000Z'))).toBe(true)
  })

  it('falls back to UTC for a missing or nonsense zone rather than throwing', () => {
    for (const timezone of [null, undefined, '', '   ', 'Not/AZone']) {
      expect(canOpenConsultation(visit({ timezone }), at('2026-12-14T23:00:00.000Z'))).toBe(true)
      expect(canOpenConsultation(visit({ timezone }), at('2026-12-15T09:00:00.000Z'))).toBe(false)
    }
  })
})

describe('consultationClosesAt', () => {
  it('is the last instant of the visit day in the clinic zone', () => {
    expect(consultationClosesAt(visit()).toISOString()).toBe('2026-12-14T23:59:59.999Z')
  })

  it('shifts with the zone', () => {
    // End of 14 Dec in Tokyo (UTC+9) is 14:59:59.999Z.
    expect(consultationClosesAt(visit({ timezone: 'Asia/Tokyo' })).toISOString()).toBe(
      '2026-12-14T14:59:59.999Z'
    )
  })
})

describe('consultationClosedReason', () => {
  it('is null while the room is open', () => {
    expect(consultationClosedReason(visit(), at('2026-12-14T09:15:00.000Z'))).toBeNull()
  })

  it('names the visit date so nobody has to guess', () => {
    const reason = consultationClosedReason(visit(), at('2026-12-20T09:00:00.000Z'))
    expect(reason).toContain('14 December 2026')
    expect(reason).toContain('book a new appointment')
  })

  it('explains a bad status differently from a closed day', () => {
    const reason = consultationClosedReason(
      visit({ status: 'CANCELLED' }),
      at('2026-12-14T09:15:00.000Z')
    )
    expect(reason).toContain('confirmed or completed')
  })
})

describe('an unreadable visit date', () => {
  it('fails closed rather than skipping the check', () => {
    // A caller that forgets to load startTime must be refused, not waved
    // through: opening a room mints a 24-hour join token over PHI.
    const broken = { status: 'CONFIRMED' } as unknown as Parameters<typeof canOpenConsultation>[0]
    expect(canOpenConsultation(broken, at('2026-12-14T09:15:00.000Z'))).toBe(false)
  })

  it('says so in plain words instead of leaking "Invalid DateTime"', () => {
    const broken = { status: 'CONFIRMED' } as unknown as Parameters<typeof canOpenConsultation>[0]
    const reason = consultationClosedReason(broken, at('2026-12-14T09:15:00.000Z'))
    expect(reason).toContain('no readable date')
    expect(reason).not.toContain('Invalid DateTime')
  })

  it('accepts an ISO string start time (a JSON round trip)', () => {
    const asJson = {
      startTime: '2026-12-14T09:00:00.000Z',
      status: 'CONFIRMED',
      timezone: 'UTC',
    }
    expect(canOpenConsultation(asJson, at('2026-12-14T20:00:00.000Z'))).toBe(true)
    expect(canOpenConsultation(asJson, at('2026-12-15T09:00:00.000Z'))).toBe(false)
  })
})
