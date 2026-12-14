/**
 * F3.4: the browser mirror of the server's consultation window. Every case
 * pins the display zone, because "the end of the visit day" is a question
 * about the clinic's calendar, not the machine running the tests.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import {
  canOpenConsultation,
  canStartScribe,
  consultationClosedReason,
  scribeBlockedReason,
} from '@/lib/consultationAccess'

const visit = (startTime: string, status = 'CONFIRMED') => ({ startTime, status })
const at = (iso: string) => new Date(iso)

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('canOpenConsultation (browser mirror of the server rule)', () => {
  it('opens on the day of the visit, before, during and after the slot', () => {
    const v = visit('2026-12-14T09:00:00.000Z')
    expect(canOpenConsultation(v, at('2026-12-14T08:00:00.000Z'))).toBe(true)
    expect(canOpenConsultation(v, at('2026-12-14T09:15:00.000Z'))).toBe(true)
    // Overrunning the slot by hours is normal and must not close the room.
    expect(canOpenConsultation(v, at('2026-12-14T21:00:00.000Z'))).toBe(true)
  })

  it('refuses the day after, the bug Khush hit on screen', () => {
    expect(
      canOpenConsultation(visit('2026-12-08T09:00:00.000Z'), at('2026-12-09T09:00:00.000Z'))
    ).toBe(false)
  })

  it('opens a future visit', () => {
    expect(
      canOpenConsultation(visit('2026-12-20T09:00:00.000Z'), at('2026-12-14T09:00:00.000Z'))
    ).toBe(true)
  })

  it('refuses anything not confirmed or completed', () => {
    for (const status of ['CANCELLED', 'NO_SHOW', 'RESCHEDULED', 'PENDING_PAYMENT', 'DRAFT']) {
      expect(
        canOpenConsultation(
          visit('2026-12-14T09:00:00.000Z', status),
          at('2026-12-14T09:15:00.000Z')
        )
      ).toBe(false)
    }
  })

  it('allows a completed visit on the day', () => {
    expect(
      canOpenConsultation(
        visit('2026-12-14T09:00:00.000Z', 'COMPLETED'),
        at('2026-12-14T18:00:00.000Z')
      )
    ).toBe(true)
  })

  it('refuses a missing appointment rather than throwing', () => {
    expect(canOpenConsultation(null)).toBe(false)
    expect(canOpenConsultation(undefined)).toBe(false)
  })

  it('follows the clinic display zone, not the machine zone', () => {
    // An evening visit, and "now" two hours later. Whether the clinic day has
    // rolled over in between depends entirely on the zone.
    const evening = visit('2026-12-14T18:00:00.000Z')
    const twoHoursLater = at('2026-12-14T20:00:00.000Z')

    // In UTC both are the 14th: still the visit day, so the room is open.
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    expect(canOpenConsultation(evening, twoHoursLater)).toBe(true)

    // In Kolkata (+05:30) the visit is 23:30 on the 14th and "now" is 01:30 on
    // the 15th, the clinic day has ended, so the room has closed.
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'Asia/Kolkata')
    expect(canOpenConsultation(evening, twoHoursLater)).toBe(false)
  })
})

describe('consultationClosedReason', () => {
  it('is null while the room is open', () => {
    expect(
      consultationClosedReason(visit('2026-12-14T09:00:00.000Z'), at('2026-12-14T09:15:00.000Z'))
    ).toBeNull()
  })

  it('explains a past visit and what to do instead', () => {
    const reason = consultationClosedReason(
      visit('2026-12-08T09:00:00.000Z'),
      at('2026-12-09T09:00:00.000Z')
    )
    expect(reason).toContain('This visit has passed')
    expect(reason).toContain('book a new appointment')
  })

  it('distinguishes a bad status from a closed day', () => {
    expect(
      consultationClosedReason(
        visit('2026-12-14T09:00:00.000Z', 'CANCELLED'),
        at('2026-12-14T09:15:00.000Z')
      )
    ).toContain('confirmed or completed')
  })

  it('says nothing while the appointment is still loading', () => {
    expect(consultationClosedReason(null)).toBeNull()
  })
})

describe('canStartScribe', () => {
  const mine = 'prov-1'
  const visitFor = (startTime: string, status = 'CONFIRMED', providerId = mine) => ({
    startTime,
    status,
    provider: { id: providerId },
  })

  it('offers a scribe on the clinician own confirmed visit today', () => {
    expect(
      canStartScribe(visitFor('2026-12-14T09:00:00.000Z'), mine, at('2026-12-14T15:00:00.000Z'))
    ).toBe(true)
  })

  it('refuses a visit whose day has passed, which is the defect', () => {
    // The appointments list spans any range the user picks, so it really did
    // offer "Start scribe" on a visit from last month and then dead-end.
    expect(
      canStartScribe(visitFor('2026-12-13T09:00:00.000Z'), mine, at('2026-12-14T09:00:00.000Z'))
    ).toBe(false)
    expect(
      scribeBlockedReason(
        visitFor('2026-12-13T09:00:00.000Z'),
        mine,
        at('2026-12-14T09:00:00.000Z')
      )
    ).toMatch(/This visit has passed/)
  })

  it('refuses another clinician visit, and says so', () => {
    const other = visitFor('2026-12-14T09:00:00.000Z', 'CONFIRMED', 'prov-2')
    expect(canStartScribe(other, mine, at('2026-12-14T09:00:00.000Z'))).toBe(false)
    expect(scribeBlockedReason(other, mine, at('2026-12-14T09:00:00.000Z'))).toMatch(
      /Only the clinician on an appointment/
    )
  })

  it('refuses a COMPLETED visit even today, unlike canOpenConsultation', () => {
    // Deliberate asymmetry, pinned so it is not "fixed" into an alias: opening a
    // room is a read-ish act, but starting a scribe BEGINS A RECORDING, and a
    // second session over a finished note is a data problem.
    const done = visitFor('2026-12-14T09:00:00.000Z', 'COMPLETED')
    expect(canOpenConsultation(done, at('2026-12-14T15:00:00.000Z'))).toBe(true)
    expect(canStartScribe(done, mine, at('2026-12-14T15:00:00.000Z'))).toBe(false)
    expect(scribeBlockedReason(done, mine, at('2026-12-14T15:00:00.000Z'))).toMatch(
      /must be confirmed/
    )
  })

  it('refuses when the viewer has no provider profile at all', () => {
    expect(canStartScribe(visitFor('2026-12-14T09:00:00.000Z'), null)).toBe(false)
    // Nothing to explain to someone who is not a clinician: no button is shown.
    expect(scribeBlockedReason(visitFor('2026-12-14T09:00:00.000Z'), null)).toBeNull()
  })

  it('reads the day in the clinic zone, not the viewer one', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'Asia/Kolkata')
    // 20:00 UTC is already the next morning in Kolkata, so a visit timestamped
    // on the 15th is "today" for a clinic there while the 14th has passed.
    const now = at('2026-12-14T20:00:00.000Z')
    expect(canStartScribe(visitFor('2026-12-15T04:00:00.000Z'), mine, now)).toBe(true)
    expect(canStartScribe(visitFor('2026-12-14T04:00:00.000Z'), mine, now)).toBe(false)
  })
})
