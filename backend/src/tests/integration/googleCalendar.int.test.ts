/**
 * CTO-37 integration: a doctor's Google Calendar, end to end against a real
 * Postgres with RLS on and the app role, with Google replaced by a recording
 * fake (setGoogleCalendarApiForTests).
 *
 * Proves the three acceptance criteria:
 *   AC2a  a booking is pushed to the calendar carrying time only, no PHI
 *   AC2b  a busy window read back from Google stops that slot being bookable
 *   AC3   disconnect revokes the token, removes our events and reopens slots
 * plus token sealing at rest, the signed-state CSRF gate and tenant isolation.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'
import {
  setGoogleCalendarApiForTests,
  setGoogleSyncQueueForTests,
  waitForInlineGoogleSyncJobs,
} from '../../services/googleCalendarService'
import { signState } from '../../services/googleCalendar/state'
import { googleEventIdFor } from '../../services/googleCalendar/sync'
import type { BusyInterval, GoogleEventInput } from '../../services/googleCalendar/google'
import { withTenantBypass } from '../../config/tenantContext'

let server: TestServer
let fx: ClinicFixture
let providerToken = ''
let providerUserId = ''
/** /appointments/availability is front-desk (or appointments.create) only. */
let frontDeskToken = ''

/** What the fake Google recorded, so tests can assert on the real payloads. */
interface Recorded {
  inserted: { eventId: string; calendarId: string; event: GoogleEventInput }[]
  patched: string[]
  deleted: string[]
  revoked: string[]
  busy: BusyInterval[]
}
let rec: Recorded

const freshRecorder = (): Recorded => ({
  inserted: [],
  patched: [],
  deleted: [],
  revoked: [],
  busy: [],
})

const installFakeGoogle = () => {
  setGoogleCalendarApiForTests({
    isConfigured: () => true,
    authUrl: ({ state }) => `https://accounts.google.test/o/oauth2/auth?state=${state}`,
    exchangeCode: async () => ({
      accessToken: 'ya29.access-token',
      refreshToken: '1//refresh-token',
      tokenType: 'Bearer',
      scope: 'calendar.events calendar.readonly userinfo.email',
      expiryDate: new Date(Date.now() + 3600_000),
    }),
    refresh: async () => ({
      accessToken: 'ya29.refreshed',
      refreshToken: '1//refresh-token',
      tokenType: 'Bearer',
      scope: 'calendar.events',
      expiryDate: new Date(Date.now() + 3600_000),
    }),
    revoke: async ({ token }) => {
      rec.revoked.push(token)
    },
    userEmail: async () => 'doctor@example.test',
    freeBusy: async () => rec.busy,
    insertEvent: async ({ eventId, calendarId, event }) => {
      rec.inserted.push({ eventId, calendarId, event })
      return { id: eventId, alreadyExists: false }
    },
    patchEvent: async ({ eventId }) => {
      rec.patched.push(eventId)
    },
    deleteEvent: async ({ eventId }) => {
      rec.deleted.push(eventId)
    },
  })
}

/** Takes the doctor through the consent, as the frontend callback would. */
const connectCalendar = async (token: string, userId: string, clinicId: string) => {
  const state = signState({ userId, clinicId })
  const res = await api(server.url, '/integrations/google/connect', {
    token,
    body: { code: 'auth-code-from-google', state },
  })
  expect(res.status).toBe(200)
  return res.body.data.connection
}

const slotsOn = async (startTime: Date) => {
  const date = startTime.toISOString().slice(0, 10)
  const res = await api(
    server.url,
    `/appointments/availability?serviceId=${fx.serviceId}&providerId=${fx.providerId}&date=${date}`,
    { token: frontDeskToken }
  )
  expect(res.status).toBe(200)
  return (res.body.data.slots as { start: string }[]).map((s) => s.start)
}

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID = 'it-google-client'
  process.env.GOOGLE_CLIENT_SECRET = 'it-google-secret'
  rec = freshRecorder()
  installFakeGoogle()
  // Run sync jobs in-process: the integration setup removes REDIS_URL.
  setGoogleSyncQueueForTests(null)
  server = await startServer()
  fx = await createClinicFixture('gcal')
  const auth = await login(server.url, fx.users.provider.email)
  providerToken = auth.accessToken
  providerUserId = auth.userId
  frontDeskToken = (await login(server.url, fx.users.frontDesk.email)).accessToken
})

afterAll(async () => {
  setGoogleCalendarApiForTests(null)
  setGoogleSyncQueueForTests(undefined)
  delete process.env.GOOGLE_CLIENT_ID
  delete process.env.GOOGLE_CLIENT_SECRET
  await server.close()
})

afterEach(async () => {
  rec = freshRecorder()
  await withTenantBypass('test:gcal-cleanup', async () => {
    await adminDb.googleCalendarEvent.deleteMany({ where: { clinicId: fx.clinicId } })
    await adminDb.googleCalendarConnection.deleteMany({ where: { clinicId: fx.clinicId } })
  })
})

describe('connecting', () => {
  it('stores the tokens sealed at rest and never returns them', async () => {
    const connection = await connectCalendar(providerToken, providerUserId, fx.clinicId)

    expect(connection).toMatchObject({ connected: true, email: 'doctor@example.test' })
    // The API shape must not carry a token in any field.
    expect(JSON.stringify(connection)).not.toContain('ya29.')
    expect(JSON.stringify(connection)).not.toContain('1//refresh-token')

    // At rest the columns are field-encryption envelopes, not the raw token.
    const raw = await adminDb.$queryRawUnsafe<{ accessToken: string; refreshToken: string }[]>(
      `select "accessToken", "refreshToken" from "GoogleCalendarConnection" where "clinicId" = $1`,
      fx.clinicId
    )
    expect(raw[0]!.accessToken.startsWith('fle:v1:')).toBe(true)
    expect(raw[0]!.refreshToken.startsWith('fle:v1:')).toBe(true)
    expect(raw[0]!.accessToken).not.toContain('ya29.')
  })

  it('writes an audit row for the connection', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)
    const rows = await withTenantBypass('test:gcal-audit', () =>
      adminDb.auditLog.findMany({
        where: { clinicId: fx.clinicId, action: 'GOOGLE_CALENDAR_CONNECTED' },
      })
    )
    expect(rows.length).toBeGreaterThanOrEqual(1)
  })

  it('refuses a state minted for another user or clinic, and a forged one', async () => {
    for (const state of [
      signState({ userId: 'someone-else', clinicId: fx.clinicId }),
      signState({ userId: providerUserId, clinicId: 'another-clinic' }),
      'not-a-signed-state',
      Buffer.from(JSON.stringify({ userId: providerUserId, clinicId: fx.clinicId })).toString(
        'base64'
      ),
    ]) {
      const res = await api(server.url, '/integrations/google/connect', {
        token: providerToken,
        body: { code: 'auth-code', state },
      })
      expect(res.status).toBe(400)
      expect(res.body.message).not.toContain('ya29.')
    }
    const count = await withTenantBypass('test:gcal-count', () =>
      adminDb.googleCalendarConnection.count({ where: { clinicId: fx.clinicId } })
    )
    expect(count).toBe(0)
  })

  it('reports status without a connection', async () => {
    const res = await api(server.url, '/integrations/google/status', { token: providerToken })
    expect(res.status).toBe(200)
    expect(res.body.data.status).toMatchObject({ connected: false })
  })

  it("flips the owner's Quick setup step once any doctor connects (AC1)", async () => {
    const owner = await login(server.url, fx.users.admin.email)
    const before = await api(server.url, '/onboarding/status', { token: owner.accessToken })
    expect(before.status).toBe(200)
    expect(before.body.data.checklist.calendar).toBe(false)

    // The doctor connects, not the owner: the step is clinic-level.
    await connectCalendar(providerToken, providerUserId, fx.clinicId)

    const after = await api(server.url, '/onboarding/status', { token: owner.accessToken })
    expect(after.body.data.checklist.calendar).toBe(true)
  })
})

describe('AC2a: a booking reaches the calendar carrying time only', () => {
  it('pushes one minimal event and records it as outbound', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)

    const start = new Date(Date.now() + 3 * 24 * 3600_000)
    start.setUTCHours(10, 0, 0, 0)
    const end = new Date(start.getTime() + 30 * 60_000)
    const appointment = await withTenantBypass('test:gcal-appt', () =>
      adminDb.appointment.create({
        data: {
          clinicId: fx.clinicId,
          locationId: fx.locationId,
          providerId: fx.providerId,
          serviceId: fx.serviceId,
          patientId: fx.users.patient.id,
          timezone: 'UTC',
          startTime: start,
          endTime: end,
          status: 'CONFIRMED',
          priceAtBooking: 100,
        },
      })
    )

    const res = await api(server.url, '/integrations/google/busy/refresh', {
      token: providerToken,
      method: 'POST',
    })
    expect(res.status).toBe(200)

    // Push it the way a lifecycle hook would.
    const { enqueueCalendarSync } = await import('../../services/googleCalendar/sync')
    enqueueCalendarSync({
      kind: 'upsert',
      appointmentId: appointment.id,
      clinicId: fx.clinicId,
      userId: providerUserId,
    })
    await waitForInlineGoogleSyncJobs()

    expect(rec.inserted).toHaveLength(1)
    const pushed = rec.inserted[0]!
    expect(pushed.calendarId).toBe('primary')
    expect(pushed.eventId).toBe(googleEventIdFor(appointment.id))

    // THE PRIVACY ASSERTION: the whole serialized body, against real values.
    const patient = await withTenantBypass('test:gcal-patient', () =>
      adminDb.user.findUnique({ where: { id: fx.users.patient.id } })
    )
    const service = await withTenantBypass('test:gcal-service', () =>
      adminDb.service.findUnique({ where: { id: fx.serviceId } })
    )
    const body = JSON.stringify(pushed.event).toLowerCase()
    for (const secret of [patient!.name, patient!.email, service!.name]) {
      expect(body).not.toContain(secret.toLowerCase())
    }
    expect(pushed.event.summary).toBe('MedoFlow appointment')
    expect(body).not.toContain('description')
    expect(body).not.toContain('attendee')

    const stored = await withTenantBypass('test:gcal-stored', () =>
      adminDb.googleCalendarEvent.findMany({ where: { clinicId: fx.clinicId } })
    )
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({
      source: 'OUTBOUND_APPOINTMENT',
      appointmentId: appointment.id,
    })

    await withTenantBypass('test:gcal-rm', () =>
      adminDb.appointment.delete({ where: { id: appointment.id } })
    )
  })

  it('a repeated push stays one event and one row', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)
    const { enqueueCalendarSync } = await import('../../services/googleCalendar/sync')

    for (let i = 0; i < 3; i++) {
      enqueueCalendarSync({
        kind: 'upsert',
        appointmentId: fx.appointmentId,
        clinicId: fx.clinicId,
        userId: providerUserId,
      })
    }
    await waitForInlineGoogleSyncJobs()

    const ids = new Set(rec.inserted.map((i) => i.eventId))
    expect(ids.size).toBe(1)
    const stored = await withTenantBypass('test:gcal-idem', () =>
      adminDb.googleCalendarEvent.findMany({
        where: { clinicId: fx.clinicId, source: 'OUTBOUND_APPOINTMENT' },
      })
    )
    expect(stored).toHaveLength(1)
  })
})

describe('AC2b: busy time elsewhere stops a slot being bookable', () => {
  it('removes exactly the busy window from availability, then restores it', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)

    // A weekday inside the provider's fixture schedule.
    const day = new Date(Date.now() + 7 * 24 * 3600_000)
    day.setUTCHours(0, 0, 0, 0)
    while (day.getUTCDay() === 0 || day.getUTCDay() === 6) {
      day.setUTCDate(day.getUTCDate() + 1)
    }

    const before = await slotsOn(day)
    expect(before.length).toBeGreaterThan(0)

    // Make Google report the first open slot as busy.
    const target = new Date(before[0]!)
    rec.busy = [{ start: target, end: new Date(target.getTime() + 30 * 60_000) }]

    const refresh = await api(server.url, '/integrations/google/busy/refresh', {
      token: providerToken,
      method: 'POST',
    })
    expect(refresh.status).toBe(200)
    expect(refresh.body.data.busyWindows).toBe(1)

    const after = await slotsOn(day)
    expect(after).not.toContain(target.toISOString())
    expect(after.length).toBe(before.length - 1)
    // Only that window went: nothing else was disturbed.
    expect(before.filter((s) => s !== target.toISOString())).toEqual(after)

    // Google says free again: the slot comes back on the next sweep.
    rec.busy = []
    await api(server.url, '/integrations/google/busy/refresh', {
      token: providerToken,
      method: 'POST',
    })
    expect(await slotsOn(day)).toEqual(before)
  })

  it('stores no event title for a busy window', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)
    const start = new Date(Date.now() + 2 * 24 * 3600_000)
    rec.busy = [{ start, end: new Date(start.getTime() + 3600_000) }]
    await api(server.url, '/integrations/google/busy/refresh', {
      token: providerToken,
      method: 'POST',
    })
    const rows = await withTenantBypass('test:gcal-busy', () =>
      adminDb.googleCalendarEvent.findMany({
        where: { clinicId: fx.clinicId, source: 'INBOUND_BUSY' },
      })
    )
    expect(rows).toHaveLength(1)
    // freebusy returns no titles, so a personal event name cannot land here.
    expect(rows[0]!.summary).toBeNull()
  })

  it('does not block a slot twice for our own pushed appointment', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)
    const appointment = await withTenantBypass('test:gcal-own', () =>
      adminDb.appointment.findUnique({ where: { id: fx.appointmentId } })
    )
    // Google reports our own event back as busy; it must be dropped.
    rec.busy = [{ start: appointment!.startTime, end: appointment!.endTime }]
    const res = await api(server.url, '/integrations/google/busy/refresh', {
      token: providerToken,
      method: 'POST',
    })
    expect(res.body.data.busyWindows).toBe(0)
  })
})

describe('AC3: disconnect', () => {
  it('revokes at Google, takes back our events and reopens the slots', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)
    const { enqueueCalendarSync } = await import('../../services/googleCalendar/sync')
    enqueueCalendarSync({
      kind: 'upsert',
      appointmentId: fx.appointmentId,
      clinicId: fx.clinicId,
      userId: providerUserId,
    })
    await waitForInlineGoogleSyncJobs()
    const start = new Date(Date.now() + 2 * 24 * 3600_000)
    rec.busy = [{ start, end: new Date(start.getTime() + 3600_000) }]
    await api(server.url, '/integrations/google/busy/refresh', {
      token: providerToken,
      method: 'POST',
    })

    const res = await api(server.url, '/integrations/google/disconnect', {
      token: providerToken,
      method: 'DELETE',
    })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ disconnected: true, revoked: true })

    // Revoked with the refresh token, not just the access token.
    expect(rec.revoked).toContain('1//refresh-token')
    // The event we wrote to the doctor's own calendar was removed.
    expect(rec.deleted).toContain(googleEventIdFor(fx.appointmentId))

    const row = await withTenantBypass('test:gcal-disc', () =>
      adminDb.googleCalendarConnection.findFirst({ where: { clinicId: fx.clinicId } })
    )
    // Soft: the row survives for the audit trail, with no tokens left.
    expect(row).toMatchObject({ status: 'DISCONNECTED', accessToken: null, refreshToken: null })
    expect(row!.disconnectedAt).not.toBeNull()

    const events = await withTenantBypass('test:gcal-disc-events', () =>
      adminDb.googleCalendarEvent.findMany({ where: { clinicId: fx.clinicId } })
    )
    expect(events).toHaveLength(0)

    const audit = await withTenantBypass('test:gcal-disc-audit', () =>
      adminDb.auditLog.findMany({
        where: { clinicId: fx.clinicId, action: 'GOOGLE_CALENDAR_DISCONNECTED' },
      })
    )
    expect(audit.length).toBeGreaterThanOrEqual(1)
  })

  it('is a no-op when nothing is connected', async () => {
    const res = await api(server.url, '/integrations/google/disconnect', {
      token: providerToken,
      method: 'DELETE',
    })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ disconnected: false })
  })
})

describe('tenant isolation', () => {
  it('another clinic cannot see or refresh this clinic’s connection', async () => {
    await connectCalendar(providerToken, providerUserId, fx.clinicId)
    const other = await createClinicFixture('gcalB')
    const otherAuth = await login(server.url, other.users.provider.email)

    const status = await api(server.url, '/integrations/google/status', {
      token: otherAuth.accessToken,
    })
    expect(status.status).toBe(200)
    expect(status.body.data.status).toMatchObject({ connected: false })

    const refresh = await api(server.url, '/integrations/google/busy/refresh', {
      token: otherAuth.accessToken,
      method: 'POST',
    })
    expect(refresh.status).toBe(404)
  })

  it('a patient cannot reach the calendar endpoints', async () => {
    const patient = await login(server.url, fx.users.patient.email)
    for (const [path, method] of [
      ['/integrations/google/auth-url', 'GET'],
      ['/integrations/google/status', 'GET'],
      ['/integrations/google/disconnect', 'DELETE'],
    ] as const) {
      const res = await api(server.url, path, { token: patient.accessToken, method })
      expect(res.status).toBe(403)
    }
  })
})
