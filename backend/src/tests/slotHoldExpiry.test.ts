/**
 * F2: how long a slot hold lives.
 *
 * A patient finishing a booking gets three minutes. A follow-up agreed
 * mid-consultation needs the rest of the clinic day, because the doctor still
 * has to finish the visit and approve the note before the hold is turned into
 * a confirmed appointment.
 */
import { describe, it, expect } from 'vitest'
import { DateTime } from 'luxon'
import {
  endOfClinicDay,
  resolveHoldExpiry,
  MAX_HOLD_DURATION_MS,
} from '../services/slotHoldService'
import { followUpHoldExpiry, MIN_FOLLOW_UP_HOLD_MS } from '../services/followUpProposalService'

const THREE_MINUTES_MS = 3 * 60 * 1000

describe('resolveHoldExpiry', () => {
  const now = Date.parse('2026-12-11T10:00:00.000Z')

  it('keeps the three-minute default when no expiry is asked for', () => {
    expect(resolveHoldExpiry(undefined, now).getTime()).toBe(now + THREE_MINUTES_MS)
  })

  it('honours an explicit expiry inside the ceiling', () => {
    const until = new Date(now + 8 * 60 * 60 * 1000)
    expect(resolveHoldExpiry(until, now).getTime()).toBe(until.getTime())
  })

  it('clamps an absurd expiry to the ceiling instead of holding a slot for ever', () => {
    const until = new Date(now + 400 * 24 * 60 * 60 * 1000)
    expect(resolveHoldExpiry(until, now).getTime()).toBe(now + MAX_HOLD_DURATION_MS)
  })

  it('falls back to the default for an expiry already in the past', () => {
    // A hold that is swept on the next pass blocks nothing, which is a
    // silent failure; the caller almost certainly meant "the usual".
    const until = new Date(now - 60 * 1000)
    expect(resolveHoldExpiry(until, now).getTime()).toBe(now + THREE_MINUTES_MS)
  })

  it('falls back to the default for an unreadable date', () => {
    expect(resolveHoldExpiry(new Date('nonsense'), now).getTime()).toBe(now + THREE_MINUTES_MS)
  })

  it('end of the clinic day is always within the ceiling', () => {
    for (const zone of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      const start = new Date('2026-12-11T23:30:00.000Z')
      const until = endOfClinicDay(start, zone)
      expect(resolveHoldExpiry(until, start.getTime()).getTime()).toBe(until.getTime())
    }
  })
})

describe('endOfClinicDay', () => {
  it('ends the day in the clinic zone, not in UTC', () => {
    // 18:30 UTC is already Dec 12 in Kolkata (+05:30), so the hold must run
    // to the end of Dec 12 there, not the end of Dec 11.
    const start = new Date('2026-12-11T18:30:00.000Z')
    const end = endOfClinicDay(start, 'Asia/Kolkata')
    const asLocal = DateTime.fromJSDate(end, { zone: 'Asia/Kolkata' })
    expect(asLocal.toISODate()).toBe('2026-12-12')
    expect(asLocal.hour).toBe(23)
    expect(asLocal.minute).toBe(59)
  })

  it('a morning visit is held for the rest of that same day', () => {
    const start = new Date('2026-12-11T04:00:00.000Z')
    const end = endOfClinicDay(start, 'Asia/Kolkata')
    expect(end.getTime()).toBeGreaterThan(start.getTime())
    expect(DateTime.fromJSDate(end, { zone: 'Asia/Kolkata' }).toISODate()).toBe('2026-12-11')
  })

  it('falls back to UTC for a missing or unreadable zone rather than throwing', () => {
    const start = new Date('2026-12-11T10:00:00.000Z')
    const utcEnd = endOfClinicDay(start, 'UTC').getTime()
    expect(endOfClinicDay(start, undefined).getTime()).toBe(utcEnd)
    expect(endOfClinicDay(start, null).getTime()).toBe(utcEnd)
    expect(endOfClinicDay(start, '   ').getTime()).toBe(utcEnd)
    expect(endOfClinicDay(start, 'Mars/Olympus_Mons').getTime()).toBe(utcEnd)
  })
})

describe('followUpHoldExpiry', () => {
  it('runs to the end of today in the clinic zone', () => {
    const now = new Date('2026-12-11T04:00:00.000Z') // 09:30 in Kolkata
    const until = followUpHoldExpiry('Asia/Kolkata', now)
    const local = DateTime.fromJSDate(until, { zone: 'Asia/Kolkata' })
    expect(local.toISODate()).toBe('2026-12-11')
    expect(local.hour).toBe(23)
  })

  it('is measured from now, not from the visit being followed up', () => {
    // The bug this pins: a note written up the next morning (or days later)
    // measured the expiry from the visit's own day, which is in the past, so
    // the hold fell back to the three-minute patient default and was swept
    // before the doctor ever saw it.
    const now = new Date('2026-12-11T10:00:00.000Z')
    expect(followUpHoldExpiry('UTC', now).getTime()).toBeGreaterThan(now.getTime())
  })

  it('keeps a floor, so a late-night note still gets a usable hold', () => {
    const lateNight = new Date('2026-12-11T23:50:00.000Z')
    const until = followUpHoldExpiry('UTC', lateNight)
    expect(until.getTime() - lateNight.getTime()).toBe(MIN_FOLLOW_UP_HOLD_MS)
  })

  it('never asks for more than the hold ceiling allows', () => {
    for (const zone of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      const now = new Date('2026-12-11T00:05:00.000Z')
      const until = followUpHoldExpiry(zone, now)
      expect(resolveHoldExpiry(until, now.getTime()).getTime()).toBe(until.getTime())
    }
  })
})
