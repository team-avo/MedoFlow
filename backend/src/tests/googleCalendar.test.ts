/**
 * CTO-37 unit tests: the OAuth state, the retired token scheme, the boot
 * gates, and above all the privacy contract on what we send to Google.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  APPOINTMENT_ID_PROPERTY,
  EVENT_SUMMARY,
  assertNoPhi,
  buildEventPayload,
  googleEventIdFor,
} from '../services/googleCalendar/sync'
import { signState, verifyState } from '../services/googleCalendar/state'
import { isLegacyToken, openLegacyToken } from '../services/googleCalendar/legacyToken'
import { googleCalendarConfigProblems } from '../services/googleCalendar/config'
import crypto from 'crypto'

const APPOINTMENT = {
  id: 'appt-1',
  startTime: new Date('2026-12-01T09:00:00.000Z'),
  endTime: new Date('2026-12-01T09:30:00.000Z'),
  timezone: 'America/Los_Angeles',
}

describe('the outbound payload carries time and nothing else', () => {
  it('sends only the fixed summary, the window and our own id', () => {
    const event = buildEventPayload(APPOINTMENT)
    expect(event.summary).toBe(EVENT_SUMMARY)
    expect(event.start.dateTime).toBe('2026-12-01T09:00:00.000Z')
    expect(event.end.dateTime).toBe('2026-12-01T09:30:00.000Z')
    expect(event.start.timeZone).toBe('America/Los_Angeles')
    expect(event.visibility).toBe('private')
    expect(event.transparency).toBe('opaque')
    expect(event.reminders).toEqual({ useDefault: false, overrides: [] })
    expect(event.extendedProperties?.private[APPOINTMENT_ID_PROPERTY]).toBe('appt-1')
  })

  it('has no field that could describe the patient or the visit', () => {
    const event = buildEventPayload(APPOINTMENT) as unknown as Record<string, unknown>
    // A field added later would show up here before it could leak.
    expect(Object.keys(event).sort()).toEqual([
      'end',
      'extendedProperties',
      'reminders',
      'start',
      'summary',
      'transparency',
      'visibility',
    ])
    for (const forbidden of ['description', 'attendees', 'location', 'conferenceData']) {
      expect(event[forbidden]).toBeUndefined()
    }
  })

  it('refuses a payload that would leak a patient name, email or service', () => {
    const event = buildEventPayload(APPOINTMENT)
    // The real payload is clean against a realistic deny-list.
    expect(() =>
      assertNoPhi(event, ['Dana Fixture', 'dana@example.test', 'Dermatology consult'])
    ).not.toThrow()

    // A payload that started copying the service name is stopped.
    const leaky = { ...event, summary: 'Dermatology consult' }
    expect(() => assertNoPhi(leaky, ['Dermatology consult'])).toThrow(/would have leaked/)
  })

  it('ignores very short deny-list values so initials cannot trip it', () => {
    const event = buildEventPayload(APPOINTMENT)
    // "MedoFlow appointment" contains "me" and "nt": a 2-char name must not
    // make every push fail.
    expect(() => assertNoPhi(event, ['Me', 'nt', ''])).not.toThrow()
  })
})

describe('the Google event id is derived from the appointment', () => {
  it('is stable, so a retried push cannot create a second event', () => {
    expect(googleEventIdFor('appt-1')).toBe(googleEventIdFor('appt-1'))
    expect(googleEventIdFor('appt-1')).not.toBe(googleEventIdFor('appt-2'))
  })

  it('fits Google’s id rules (base32hex, at least 5 characters)', () => {
    const id = googleEventIdFor('appt-1')
    expect(id.length).toBeGreaterThanOrEqual(5)
    expect(id).toMatch(/^[a-v0-9]+$/)
  })
})

describe('the OAuth state is signed and expiring', () => {
  const ORIGINAL = process.env.JWT_SECRET
  beforeEach(() => {
    process.env.JWT_SECRET = 'unit-test-secret-for-state-signing'
  })
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = ORIGINAL
  })

  it('round-trips the clinic and user', () => {
    const state = signState({ clinicId: 'clinic-1', userId: 'user-1' })
    expect(verifyState(state)).toMatchObject({ clinicId: 'clinic-1', userId: 'user-1' })
  })

  it('refuses a tampered payload', () => {
    const state = signState({ clinicId: 'clinic-1', userId: 'user-1' })
    const [body, mac] = state.split('.')
    const forged = Buffer.from(
      JSON.stringify({ clinicId: 'clinic-2', userId: 'user-2', nonce: 'x', exp: Date.now() + 1000 })
    ).toString('base64url')
    expect(verifyState(`${forged}.${mac}`)).toBeNull()
    expect(verifyState(`${body}.${'a'.repeat(43)}`)).toBeNull()
  })

  it('refuses an expired state', () => {
    const state = signState({ clinicId: 'clinic-1', userId: 'user-1' }, Date.now() - 20 * 60 * 1000)
    expect(verifyState(state)).toBeNull()
  })

  it('refuses rubbish without throwing', () => {
    for (const bad of [null, undefined, 42, '', 'nodot', 'a.b.c', 'x'.repeat(3000)]) {
      expect(verifyState(bad as unknown)).toBeNull()
    }
  })
})

describe('tokens from the retired enc:v1: scheme', () => {
  const KEY = crypto.randomBytes(32).toString('hex')
  const sealLegacy = (value: string) => {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), iv)
    const enc = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}`
  }

  afterEach(() => {
    delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY
  })

  it('decrypts a legacy value with its old key', () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = KEY
    expect(openLegacyToken(sealLegacy('ya29.a-real-token'))).toBe('ya29.a-real-token')
  })

  it('passes a plaintext value straight through', () => {
    expect(openLegacyToken('ya29.already-open')).toBe('ya29.already-open')
    expect(isLegacyToken('ya29.already-open')).toBe(false)
  })

  it('returns null rather than ciphertext when the old key is gone', () => {
    // Without this, a ciphertext would be handed to Google as a token.
    const sealed = sealLegacy('ya29.a-real-token')
    expect(isLegacyToken(sealed)).toBe(true)
    expect(openLegacyToken(sealed)).toBeNull()
  })

  it('returns null on a malformed or wrong-key legacy value', () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex')
    expect(openLegacyToken(sealLegacy('ya29.a-real-token'))).toBeNull()
    expect(openLegacyToken('enc:v1:only:two')).toBeNull()
  })

  it('treats empty values as absent', () => {
    expect(openLegacyToken(null)).toBeNull()
    expect(openLegacyToken(undefined)).toBeNull()
    expect(openLegacyToken('')).toBeNull()
  })
})

describe('boot gates', () => {
  const base = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }

  it('is quiet when the feature is simply not set up', () => {
    expect(googleCalendarConfigProblems({} as NodeJS.ProcessEnv)).toEqual([])
  })

  it('refuses a production boot without the no-PHI policy', () => {
    const problems = googleCalendarConfigProblems({
      ...base,
      NODE_ENV: 'production',
    } as NodeJS.ProcessEnv)
    expect(problems.some((p) => p.fatal && /GOOGLE_CALENDAR_PHI_POLICY/.test(p.message))).toBe(true)
  })

  it('accepts a production boot once the policy is declared', () => {
    const problems = googleCalendarConfigProblems({
      ...base,
      NODE_ENV: 'production',
      GOOGLE_CALENDAR_PHI_POLICY: 'minimal-no-phi',
    } as NodeJS.ProcessEnv)
    expect(problems.filter((p) => p.fatal)).toEqual([])
  })

  it('refuses a production boot that still carries the retired token key', () => {
    const problems = googleCalendarConfigProblems({
      ...base,
      NODE_ENV: 'production',
      GOOGLE_CALENDAR_PHI_POLICY: 'minimal-no-phi',
      GOOGLE_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
    } as NodeJS.ProcessEnv)
    expect(problems.some((p) => p.fatal && /GOOGLE_TOKEN_ENCRYPTION_KEY/.test(p.message))).toBe(
      true
    )
  })

  it('only warns about the same problems outside production', () => {
    const problems = googleCalendarConfigProblems({
      ...base,
      GOOGLE_TOKEN_ENCRYPTION_KEY: 'a'.repeat(64),
    } as NodeJS.ProcessEnv)
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.every((p) => !p.fatal)).toBe(true)
  })

  it('warns about an out-of-range busy horizon', () => {
    const problems = googleCalendarConfigProblems({
      ...base,
      GOOGLE_CALENDAR_PHI_POLICY: 'minimal-no-phi',
      GOOGLE_BUSY_HORIZON_DAYS: '9999',
    } as NodeJS.ProcessEnv)
    expect(problems.some((p) => /GOOGLE_BUSY_HORIZON_DAYS/.test(p.message))).toBe(true)
  })
})
