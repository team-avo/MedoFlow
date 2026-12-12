/**
 * F2: GET /appointments/calendar.
 *
 * Covers the role scoping, the two things this endpoint does that the existing
 * list endpoints get wrong (an overlapping visit must still be drawn; the span
 * must be capped), and the owner-doctor case that was a flat 403 before.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'
import { withTenantBypass } from '../../config/tenantContext'

let server: TestServer
let fx: ClinicFixture
let docToken = ''
let adminToken = ''
let frontDeskToken = ''

/** A window wide enough to contain the fixture appointment at +3 days. */
const windowAround = (offsetDays: number, spanDays = 7) => {
  const start = new Date()
  start.setUTCDate(start.getUTCDate() + offsetDays - 1)
  start.setUTCHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setUTCDate(end.getUTCDate() + spanDays)
  return { start: start.toISOString(), end: end.toISOString() }
}

const calendar = async (token: string, q: Record<string, string>) => {
  const query = new URLSearchParams(q).toString()
  return api(server.url, `/appointments/calendar?${query}`, { token })
}

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('cal')
  docToken = (await login(server.url, fx.users.provider.email)).accessToken
  adminToken = (await login(server.url, fx.users.admin.email)).accessToken
  frontDeskToken = (await login(server.url, fx.users.frontDesk.email)).accessToken
})

afterAll(async () => {
  await server.close()
})

describe('who sees what', () => {
  it('gives a doctor their own appointments', async () => {
    const res = await calendar(docToken, windowAround(3))
    expect(res.status).toBe(200)
    const appts = res.body.data.appointments as { id: string; providerId: string }[]
    expect(appts.length).toBeGreaterThan(0)
    expect(appts.every((a) => a.providerId === fx.providerId)).toBe(true)
    expect(appts.map((a) => a.id)).toContain(fx.appointmentId)
  })

  it('pins a doctor to themselves even when they ask for someone else', async () => {
    const other = await createClinicFixture('cal2')
    const res = await calendar(docToken, {
      ...windowAround(3),
      providerId: other.providerId,
    })
    expect(res.status).toBe(403)
    expect(res.body.message).toMatch(/your own calendar/i)
  })

  it('gives an admin the whole clinic, and one doctor on request', async () => {
    const all = await calendar(adminToken, windowAround(3))
    expect(all.status).toBe(200)
    expect((all.body.data.appointments as unknown[]).length).toBeGreaterThan(0)

    const one = await calendar(adminToken, { ...windowAround(3), providerId: fx.providerId })
    expect(one.status).toBe(200)
    const appts = one.body.data.appointments as { providerId: string }[]
    expect(appts.every((a) => a.providerId === fx.providerId)).toBe(true)
  })

  it('lets front desk read it, because they book', async () => {
    const res = await calendar(frontDeskToken, windowAround(3))
    expect(res.status).toBe(200)
  })

  it('refuses a patient', async () => {
    const patient = await login(server.url, fx.users.patient.email)
    const res = await calendar(patient.accessToken, windowAround(3))
    expect(res.status).toBe(403)
  })

  it('never leaks another clinic', async () => {
    const other = await createClinicFixture('cal3')
    const otherAdmin = await login(server.url, other.users.admin.email)
    const res = await calendar(otherAdmin.accessToken, windowAround(3))
    expect(res.status).toBe(200)
    const ids = (res.body.data.appointments as { id: string }[]).map((a) => a.id)
    expect(ids).not.toContain(fx.appointmentId)
  })

  it('serves an owner who is also a doctor (the old 403)', async () => {
    // GET /appointments/provider is authorize(PROVIDER) exactly, so an owner
    // holding a Provider row was refused their own appointments.
    await withTenantBypass('test:cal-owner-doctor', () =>
      adminDb.provider.create({
        data: {
          clinicId: fx.clinicId,
          userId: fx.users.admin.id,
          firstName: 'Owner',
          lastName: 'Doctor',
          isActive: true,
        },
      })
    )
    const res = await calendar(adminToken, windowAround(3))
    expect(res.status).toBe(200)
  })
})

describe('the window', () => {
  it('still returns a visit that starts before the window but runs into it', async () => {
    // The existing list endpoints filter startTime BETWEEN, so they drop this
    // one. A calendar has to draw it.
    const start = new Date()
    start.setUTCDate(start.getUTCDate() + 20)
    start.setUTCHours(9, 0, 0, 0)
    const overlapping = await withTenantBypass('test:cal-overlap', () =>
      adminDb.appointment.create({
        data: {
          clinicId: fx.clinicId,
          locationId: fx.locationId,
          providerId: fx.providerId,
          serviceId: fx.serviceId,
          patientId: fx.users.patient.id,
          timezone: 'UTC',
          startTime: start,
          endTime: new Date(start.getTime() + 120 * 60_000),
          status: 'CONFIRMED',
          priceAtBooking: 100,
        },
      })
    )

    // A window that begins inside the visit: 10:00 to 11:00.
    const from = new Date(start.getTime() + 60 * 60_000)
    const to = new Date(start.getTime() + 90 * 60_000)
    const res = await calendar(docToken, {
      start: from.toISOString(),
      end: to.toISOString(),
    })
    expect(res.status).toBe(200)
    const ids = (res.body.data.appointments as { id: string }[]).map((a) => a.id)
    expect(ids).toContain(overlapping.id)

    await withTenantBypass('test:cal-overlap-rm', () =>
      adminDb.appointment.delete({ where: { id: overlapping.id } })
    )
  })

  it('refuses a span wider than the cap, and a backwards or missing one', async () => {
    const start = new Date()
    const tooFar = new Date(start.getTime() + 200 * 24 * 3600_000)
    const wide = await calendar(docToken, {
      start: start.toISOString(),
      end: tooFar.toISOString(),
    })
    expect(wide.status).toBe(400)
    expect(wide.body.message).toMatch(/days or fewer/i)

    const backwards = await calendar(docToken, {
      start: tooFar.toISOString(),
      end: start.toISOString(),
    })
    expect(backwards.status).toBe(400)

    const missing = await calendar(docToken, { start: start.toISOString() })
    expect(missing.status).toBe(400)

    const rubbish = await calendar(docToken, { start: 'not-a-date', end: 'nope' })
    expect(rubbish.status).toBe(400)
  })
})

describe('the payload', () => {
  it('names the doctor, so an admin view can group and label', async () => {
    const res = await calendar(adminToken, { ...windowAround(3), providerId: fx.providerId })
    const appt = (res.body.data.appointments as Record<string, unknown>[]).find(
      (a) => a.id === fx.appointmentId
    )
    expect(appt).toBeDefined()
    expect(appt!.provider).toMatchObject({ id: fx.providerId })
    expect(appt!.service).toBeDefined()
    expect(appt!.patient).toBeDefined()
  })

  it('carries only the patient fields a calendar draws', async () => {
    const res = await calendar(docToken, windowAround(3))
    const appt = (res.body.data.appointments as Record<string, unknown>[])[0]!
    // Minimum necessary: a name to label the block, never contact details.
    expect(Object.keys(appt.patient as object).sort()).toEqual(['id', 'name'])
  })
})
