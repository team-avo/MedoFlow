/**
 * The pure parts of scripts/seed-f2f3-visits.ts.
 *
 * The arithmetic matters more than it looks: Dr. Chen gets three visits on the
 * same day and the database's Appointment_provider_no_overlap exclusion
 * constraint forbids one clinician overlapping themselves, so an overlap here
 * does not seed badly -- it fails at insert, part-way through, in front of
 * whoever is trying to walk the manual guide.
 */
import { describe, it, expect } from 'vitest'
import { DateTime } from 'luxon'
import { assertLocalTarget, planVisits } from '../../scripts/seed-f2f3-visits'

const ZONE = 'America/New_York'
const NOW = new Date('2026-12-14T18:00:00.000Z')

describe('assertLocalTarget', () => {
  it('accepts the local forms a developer actually uses', () => {
    for (const host of ['localhost', '127.0.0.1', 'host.docker.internal']) {
      expect(() =>
        assertLocalTarget(`postgresql://postgres:postgres@${host}:55432/mf_manual_f2f3`)
      ).not.toThrow()
    }
  })

  it('refuses a remote host, and says why', () => {
    expect(() => assertLocalTarget('postgresql://u:p@db.example.com:5432/prod')).toThrow(
      /Refusing to seed db\.example\.com/
    )
  })

  it('refuses a missing or unparseable URL rather than guessing', () => {
    expect(() => assertLocalTarget(undefined)).toThrow(/not set/)
    expect(() => assertLocalTarget('not-a-url')).toThrow(/not a URL/)
  })
})

describe('planVisits', () => {
  const plan = planVisits(NOW, ZONE)
  const byKey = (key: string) => plan.find((v) => v.key === key)!
  const local = (d: Date) => DateTime.fromJSDate(d, { zone: ZONE })

  it('plans exactly the five visits the manual guide walks', () => {
    expect(plan.map((v) => v.key)).toEqual([
      'today-room',
      'yesterday-locked',
      'collision-chen',
      'collision-patel',
      'off-boundary',
    ])
  })

  it('never overlaps two visits for the same clinician', () => {
    const chen = plan
      .filter((v) => v.provider === 'chen')
      .sort((a, b) => a.start.getTime() - b.start.getTime())
    for (let i = 1; i < chen.length; i++) {
      expect(chen[i]!.start.getTime()).toBeGreaterThanOrEqual(chen[i - 1]!.end.getTime())
    }
  })

  it('makes the collision pair share a start but not a clinician or a patient', () => {
    const a = byKey('collision-chen')
    const b = byKey('collision-patel')
    expect(a.start.getTime()).toBe(b.start.getTime())
    expect(a.provider).not.toBe(b.provider)
    // A same-patient overlap is refused by the booking rules, so the pair must
    // also be two different people.
    expect(a.patient).not.toBe(b.patient)
  })

  it('puts the off-boundary visit off the half hour', () => {
    expect(local(byKey('off-boundary').start).minute).toBe(15)
  })

  it('puts the locked visit strictly before the clinic day began', () => {
    const midnight = local(NOW).startOf('day')
    expect(byKey('yesterday-locked').start.getTime()).toBeLessThan(midnight.toMillis())
    expect(byKey('today-room').start.getTime()).toBeGreaterThanOrEqual(midnight.toMillis())
  })

  it('reads the clinic zone, not UTC: 18:00Z is still the same clinic day', () => {
    // 18:00 UTC is 13:00 in New York, so "today" is the 14th in both -- but the
    // visits are built at local 10:00, which is 15:00Z, not 10:00Z.
    expect(byKey('today-room').start.toISOString()).toBe('2026-12-14T15:00:00.000Z')
    expect(local(byKey('today-room').start).hour).toBe(10)
  })

  it('gives every visit a half-hour slot', () => {
    for (const v of plan) {
      expect(v.end.getTime() - v.start.getTime()).toBe(30 * 60_000)
    }
  })
})
