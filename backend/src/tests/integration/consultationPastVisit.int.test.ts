/**
 * F3.4 / F3.2: a past visit does not open its consultation room, and an
 * access refusal says whose appointment it is.
 *
 * Khush opened a Dec 8 visit on Dec 9 and the room let him in, minting a
 * fresh 24-hour join token for a consultation that was over. The rule is now
 * one helper (services/consultationAccess.ts) enforced in four places, each
 * of which had its own hole:
 *
 *  - `createOrGetSession` had no date check at all, and allowed COMPLETED;
 *  - `createVideoRoom` reset a stale session to READY, un-ending it;
 *  - `getVideoToken`'s closed-call check only ever applied to patients;
 *  - `getVideoTokenByJoinToken` kept honouring a link after the call.
 *
 * The lock is deliberately lenient: it closes at the end of the visit's own
 * local day, so a visit that overruns its slot still works.
 */
import { Prisma } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'

let server: TestServer
let fx: ClinicFixture
let docToken = ''
let otherDocToken = ''

/**
 * An appointment `offsetDays` from today in the fixture clinic.
 *
 * Each one gets its own hour: the provider has a B1.1 overlap exclusion
 * constraint, so two visits at 09:00 on the same day is a database error, not
 * a test failure worth debugging twice.
 */
let hour = 6
async function visitAt(offsetDays: number, status = 'CONFIRMED') {
  hour = hour >= 20 ? 6 : hour + 1
  const start = new Date()
  start.setUTCDate(start.getUTCDate() + offsetDays)
  start.setUTCHours(hour, 0, 0, 0)
  return adminDb.appointment.create({
    data: {
      clinicId: fx.clinicId,
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      patientId: fx.users.patient.id,
      locationId: fx.locationId,
      startTime: start,
      endTime: new Date(start.getTime() + 30 * 60_000),
      priceAtBooking: new Prisma.Decimal(100),
      status: status as 'CONFIRMED',
      timezone: 'UTC',
    },
  })
}

const open = (appointmentId: string, token = docToken) =>
  api(server.url, `/appointments/${appointmentId}/consultation/start`, { token, body: {} })

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('pastvisit')
  docToken = (await login(server.url, fx.users.provider.email)).accessToken
  const other = await createClinicFixture('pastvisit-other')
  otherDocToken = (await login(server.url, other.users.provider.email)).accessToken
})

afterAll(async () => {
  await server?.close()
})

describe('the consultation room and the visit date', () => {
  it("opens today's visit", async () => {
    const appt = await visitAt(0)
    const res = await open(appt.id)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
  })

  it('opens a visit later today that has already overrun its slot', async () => {
    // Earlier today, finished an hour ago: the room must still open, because
    // the note and the call often continue past the booked end.
    const start = new Date()
    start.setUTCHours(0, 1, 0, 0)
    const appt = await adminDb.appointment.create({
      data: {
        clinicId: fx.clinicId,
        providerId: fx.providerId,
        serviceId: fx.serviceId,
        patientId: fx.users.patient.id,
        locationId: fx.locationId,
        startTime: start,
        endTime: new Date(start.getTime() + 30 * 60_000),
        priceAtBooking: new Prisma.Decimal(100),
        status: 'CONFIRMED',
        timezone: 'UTC',
      },
    })
    const res = await open(appt.id)
    expect(res.status, JSON.stringify(res.body)).toBe(201)
  })

  it("refuses yesterday's visit, and says why", async () => {
    const appt = await visitAt(-1)
    const res = await open(appt.id)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('consultation_window_closed')
    expect(res.body.message).toMatch(/visit was on/i)
    // Nothing was created: a refused room must not leave a session behind.
    const sessions = await adminDb.consultationSession.findMany({
      where: { appointmentId: appt.id },
    })
    expect(sessions).toHaveLength(0)
  })

  it('refuses a COMPLETED visit from last month', async () => {
    const appt = await visitAt(-30, 'COMPLETED')
    const res = await open(appt.id)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('consultation_window_closed')
  })

  it('refuses a cancelled visit as a state problem, not a date one', async () => {
    const appt = await visitAt(0, 'CANCELLED')
    const res = await open(appt.id)
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('invalid_state')
  })

  it('does not re-open a room for a past visit that already has a session', async () => {
    // The hole in createVideoRoom: it reset a stale session to READY, which
    // un-ended a finished consultation and granted a fresh recording slot.
    const appt = await visitAt(0)
    const started = await open(appt.id)
    expect(started.status, JSON.stringify(started.body)).toBe(201)
    const sessionId = started.body.data.session.id as string

    // Move the visit into the past, as the passage of time would.
    const lastWeek = new Date()
    lastWeek.setUTCDate(lastWeek.getUTCDate() - 7)
    lastWeek.setUTCHours(9, 0, 0, 0)
    await adminDb.appointment.update({
      where: { id: appt.id },
      data: { startTime: lastWeek, endTime: new Date(lastWeek.getTime() + 30 * 60_000) },
    })

    const again = await open(appt.id)
    expect(again.status).toBe(403)
    expect(again.body.code).toBe('consultation_window_closed')

    const room = await api(server.url, `/consultations/${sessionId}/video-room`, {
      token: docToken,
      body: {},
    })
    // 403 for the closed window, or 503 when JaaS is not configured here:
    // either way, never a fresh READY session.
    expect([403, 503]).toContain(room.status)
    if (room.status === 403) expect(room.body.code).toBe('consultation_window_closed')
  })
})

describe('whose appointment it is', () => {
  it("names the clinician instead of saying 'another provider'", async () => {
    const appt = await visitAt(0)
    // A doctor from another clinic cannot see it at all: 404-shaped, by scope.
    const foreign = await open(appt.id, otherDocToken)
    expect([403, 404]).toContain(foreign.status)

    // A second doctor in the SAME clinic is the case Khush hit.
    const password = (
      await adminDb.user.findFirstOrThrow({
        where: { id: fx.users.provider.id },
        select: { password: true },
      })
    ).password
    const colleagueEmail = `colleague.${Date.now()}@example.test`
    const colleagueUser = await adminDb.user.create({
      data: {
        clinicId: fx.clinicId,
        name: 'Ada Okafor',
        email: colleagueEmail,
        password,
        role: 'PROVIDER',
      },
    })
    await adminDb.provider.create({
      data: {
        clinicId: fx.clinicId,
        userId: colleagueUser.id,
        firstName: 'Ada',
        lastName: 'Okafor',
      },
    })
    const colleagueToken = (await login(server.url, colleagueEmail)).accessToken

    const owner = await adminDb.provider.findFirstOrThrow({ where: { id: fx.providerId } })
    const expected = `Dr. ${owner.lastName}`

    const res = await open(appt.id, colleagueToken)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('forbidden')
    // The old message was "appointment belongs to another provider": opaque,
    // and it named nobody.
    expect(res.body.message).not.toMatch(/another provider/i)
    expect(res.body.message).toContain(expected)
    expect(res.body.message).toMatch(/only the clinician on an appointment/i)
    expect(res.body.providerName).toBe(expected)
  })
})

describe('an account with no provider profile of its own', () => {
  it('explains itself instead of dead-ending on a developer string', async () => {
    // The clinic owner is SUPER_ADMIN with no Provider row, and `authorize` lets
    // SUPER_ADMIN past any role check, so they reach providerScope and used to
    // get a bare 403 reading "Provider not found for this clinic" with no code
    // at all. The room page discriminates on the code, so that landed in its red
    // generic Error branch: a dead end.
    const appt = await visitAt(0)
    const ownerToken = (await login(server.url, fx.users.admin.email)).accessToken

    const res = await open(appt.id, ownerToken)
    expect(res.status, JSON.stringify(res.body)).toBe(403)
    expect(res.body.code).toBe('no_provider_profile')
    expect(res.body.message).not.toMatch(/Provider not found/i)
    expect(res.body.message).toMatch(/not set up as a clinician/i)
    expect(res.body.message).toMatch(/provider profile/i)
    // A different refusal from the colleague case above, which names a doctor:
    // there is nobody to name here, the problem is the account.
    expect(res.body.providerName).toBeUndefined()
    expect(res.body.message).not.toMatch(/another provider/i)
  })
})
