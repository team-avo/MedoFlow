/**
 * F16: a doctor sets their own hours.
 *
 * Nothing covered these routes before. What that let through:
 *
 *  - A doctor could not reach their own hours at all. All four write routes
 *    were SUPER_ADMIN/FRONT_DESK, so setting a clinician's availability meant
 *    asking an admin, which is the complaint Khush raised as I3.
 *  - None of the four had a validateRequest. The controllers checked that
 *    weekday, startTime and endTime were present and then passed
 *    Number(weekday) and String(startTime) to Prisma, so a weekday of 11 or a
 *    startTime of "25:99" was stored and quietly produced no slots ever.
 *  - Hours could be created and narrowed but never removed, and time off
 *    could be created but never listed or undone.
 *  - The impact preview read appointments with the SERVER's clock. On a UTC
 *    box a 9am New York visit is 14:00 UTC and, for five weekdays out of
 *    seven, a different weekday from the one being edited, so the preview
 *    missed the bookings it exists to find.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'

let server: TestServer
let fx: ClinicFixture
let other: ClinicFixture
let doctor = ''
let admin = ''
let frontDesk = ''
let otherDoctor = ''

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('availself')
  other = await createClinicFixture('availself-other')
  doctor = (await login(server.url, fx.users.provider.email)).accessToken
  admin = (await login(server.url, fx.users.admin.email)).accessToken
  frontDesk = (await login(server.url, fx.users.frontDesk.email)).accessToken
  otherDoctor = (await login(server.url, other.users.provider.email)).accessToken
})
afterAll(() => server.close())

const call = (token: string, path: string, opts: { method?: string; body?: unknown } = {}) =>
  api(server.url, path, { token, ...opts })

describe('a doctor reading and writing their own hours', () => {
  it('reads them without naming a provider id', async () => {
    const res = await call(doctor, '/providers/me/availability')
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    // The fixture opens 00:00-23:59 on all seven weekdays.
    expect(res.body.data.availability).toHaveLength(7)
    expect(res.body.data.availability[0]).toMatchObject({
      weekday: 0,
      startTime: '00:00',
      endTime: '23:59',
    })
  })

  it('adds a window, narrows it, and removes it again', async () => {
    const created = await call(doctor, '/providers/me/availability', {
      body: { weekday: 3, startTime: '18:00', endTime: '20:00' },
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const id = created.body.data.availability.id as string

    const narrowed = await call(doctor, `/providers/me/availability/${id}`, {
      method: 'PUT',
      body: { startTime: '18:30' },
    })
    expect(narrowed.status, JSON.stringify(narrowed.body)).toBe(200)
    expect(narrowed.body.data.availability.startTime).toBe('18:30')

    const removed = await call(doctor, `/providers/me/availability/${id}`, { method: 'DELETE' })
    expect(removed.status, JSON.stringify(removed.body)).toBe(200)
    expect(removed.body.data.deleted).toBe(true)

    const after = await adminDb.providerAvailability.findUnique({ where: { id } })
    expect(after).toBeNull()
  })

  it('keeps the hours on the provider who asked, never on another one', async () => {
    const created = await call(doctor, '/providers/me/availability', {
      body: { weekday: 4, startTime: '07:00', endTime: '08:00' },
    })
    expect(created.status).toBe(201)
    expect(created.body.data.availability.providerId).toBe(fx.providerId)

    // The other clinic's doctor asking the same route gets their own row, not
    // this one: there is no id in the path to point somewhere else.
    const theirs = await call(otherDoctor, '/providers/me/availability')
    expect(theirs.status).toBe(200)
    const ids = (theirs.body.data.availability as Array<{ id: string }>).map((a) => a.id)
    expect(ids).not.toContain(created.body.data.availability.id)
  })

  it('leaves the location alone when only the time changes', async () => {
    // A new owner-doctor is seeded with locationId null, meaning every
    // location they work at. updateAvailability used to overwrite that with
    // an invented "Online" location on every edit, narrowing their hours to
    // one site and changing the zone the day is computed in.
    const row = await adminDb.providerAvailability.create({
      data: {
        providerId: fx.providerId,
        locationId: null,
        weekday: 5,
        startTime: '09:00',
        endTime: '17:00',
      },
    })
    const res = await call(doctor, `/providers/me/availability/${row.id}`, {
      method: 'PUT',
      body: { endTime: '16:00' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const after = await adminDb.providerAvailability.findUnique({ where: { id: row.id } })
    expect(after?.endTime).toBe('16:00')
    expect(after?.locationId).toBeNull()
  })
})

describe('what the routes refuse', () => {
  it('refuses a weekday outside 0-6 and a time that is not a time', async () => {
    for (const body of [
      { weekday: 11, startTime: '09:00', endTime: '17:00' },
      { weekday: -1, startTime: '09:00', endTime: '17:00' },
      { weekday: 2.5, startTime: '09:00', endTime: '17:00' },
      { weekday: 2, startTime: '25:99', endTime: '17:00' },
      { weekday: 2, startTime: '9:00', endTime: '17:00' },
      { weekday: 2, startTime: '09:00', endTime: 'noon' },
    ]) {
      const res = await call(doctor, '/providers/me/availability', { body })
      expect(res.status, JSON.stringify({ body, got: res.body })).toBe(400)
    }
  })

  it('refuses half a time-off window, which would silently become a whole evening', async () => {
    // unavailabilityToInterval reads a missing endTime as 23:59, so
    // "13:00 to nothing" is not the afternoon the doctor meant.
    const res = await call(doctor, '/providers/me/unavailability', {
      body: { date: '2027-03-04', startTime: '13:00' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)

    const backwards = await call(doctor, '/providers/me/unavailability', {
      body: { date: '2027-03-04', startTime: '15:00', endTime: '13:00' },
    })
    expect(backwards.status, JSON.stringify(backwards.body)).toBe(400)
  })

  it('refuses a date that is not a date', async () => {
    const res = await call(doctor, '/providers/me/unavailability', {
      body: { date: 'not-a-date' },
    })
    expect(res.status).toBe(400)
  })

  it('refuses a patient outright, and an owner with no provider record', async () => {
    const patient = (await login(server.url, fx.users.patient.email)).accessToken
    expect((await call(patient, '/providers/me/availability')).status).toBe(403)

    // The fixture's admin is a SUPER_ADMIN with no provider row. The route is
    // open to that role because an owner who sees patients is one, but there
    // are no hours to set, which is a 404 and not a silent empty list.
    const ownerRes = await call(admin, '/providers/me/availability')
    expect(ownerRes.status, JSON.stringify(ownerRes.body)).toBe(404)
  })

  it('still refuses a doctor the admin route that names a provider id', async () => {
    const res = await call(doctor, `/providers/${fx.providerId}/availability`, {
      body: { weekday: 1, startTime: '09:00', endTime: '10:00' },
    })
    expect(res.status).toBe(403)
  })

  it('never reaches another clinic, even with a real availability id', async () => {
    const theirs = await adminDb.providerAvailability.findFirst({
      where: { providerId: other.providerId },
      select: { id: true },
    })
    const res = await call(doctor, `/providers/me/availability/${theirs!.id}`, {
      method: 'PUT',
      body: { endTime: '12:00' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(404)
  })
})

describe('time off', () => {
  it('is created, listed and removed', async () => {
    const date = '2027-04-15'
    const created = await call(doctor, '/providers/me/unavailability', {
      body: { date, startTime: '13:00', endTime: '17:00', reason: 'Clinic training' },
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const id = created.body.data.unavailability.id as string

    const listed = await call(doctor, '/providers/me/unavailability')
    expect(listed.status).toBe(200)
    expect(
      (listed.body.data.unavailability as Array<{ id: string }>).some((u) => u.id === id)
    ).toBe(true)

    const removed = await call(doctor, `/providers/me/unavailability/${id}`, { method: 'DELETE' })
    expect(removed.status, JSON.stringify(removed.body)).toBe(200)
    expect(await adminDb.providerUnavailability.findUnique({ where: { id } })).toBeNull()
  })

  it('does not list the time off of another clinician', async () => {
    const mine = await call(doctor, '/providers/me/unavailability', {
      body: { date: '2027-04-20' },
    })
    expect(mine.status).toBe(201)
    const listed = await call(otherDoctor, '/providers/me/unavailability')
    const ids = (listed.body.data.unavailability as Array<{ id: string }>).map((u) => u.id)
    expect(ids).not.toContain(mine.body.data.unavailability.id)
  })

  it('is readable by the front desk through the admin route', async () => {
    const res = await call(frontDesk, `/providers/${fx.providerId}/unavailability`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
  })
})

describe('the impact preview, in the clinic time zone', () => {
  it('counts a booking on the weekday it falls on in the clinic zone, not the server one', async () => {
    // A 09:00 New York visit is 14:00 UTC the same day, but a 21:00 New York
    // visit is 02:00 UTC the NEXT day: a different weekday on the server's
    // clock. Pin the late one, because that is the case the old code got
    // wrong five days a week.
    const zoned = await createClinicFixture('availself-tz')
    await adminDb.location.update({
      where: { id: zoned.locationId },
      data: { timezone: 'America/New_York' },
    })
    const zonedDoctor = (await login(server.url, zoned.users.provider.email)).accessToken

    // Thursday 2027-01-07 21:00 New York = Friday 2027-01-08 02:00 UTC.
    const start = new Date('2027-01-08T02:00:00.000Z')
    await adminDb.appointment.create({
      data: {
        clinicId: zoned.clinicId,
        locationId: zoned.locationId,
        providerId: zoned.providerId,
        serviceId: zoned.serviceId,
        patientId: zoned.users.patient.id,
        timezone: 'America/New_York',
        startTime: start,
        endTime: new Date(start.getTime() + 30 * 60_000),
        status: 'CONFIRMED',
        priceAtBooking: 100,
      },
    })

    // Thursday is weekday 4. Narrowing Thursday to a morning strands it.
    const res = await call(zonedDoctor, `/providers/${zoned.providerId}/availability/preview`, {
      body: { weekday: 4, startTime: '09:00', endTime: '12:00' },
    })
    // The doctor cannot call the admin preview route; the admin can.
    expect(res.status).toBe(403)

    const zonedAdmin = (await login(server.url, zoned.users.admin.email)).accessToken
    const preview = await call(zonedAdmin, `/providers/${zoned.providerId}/availability/preview`, {
      body: { weekday: 4, startTime: '09:00', endTime: '12:00' },
    })
    expect(preview.status, JSON.stringify(preview.body)).toBe(200)
    expect(preview.body.data.affectedCount).toBe(1)

    // The server's clock would have filed that visit under Friday.
    const asFriday = await call(zonedAdmin, `/providers/${zoned.providerId}/availability/preview`, {
      body: { weekday: 5, startTime: '09:00', endTime: '12:00' },
    })
    expect(asFriday.body.data.affectedCount).toBe(0)
  })

  it('reports what removing a weekday would strand, and removes it on a second ask', async () => {
    const fresh = await createClinicFixture('availself-del')
    const freshDoctor = (await login(server.url, fresh.users.provider.email)).accessToken
    // The fixture books one CONFIRMED appointment at +3 days 09:00 UTC.
    const booked = await adminDb.appointment.findUnique({
      where: { id: fresh.appointmentId },
      select: { startTime: true },
    })
    const weekday = booked!.startTime.getUTCDay()
    const row = await adminDb.providerAvailability.findFirst({
      where: { providerId: fresh.providerId, weekday },
      select: { id: true },
    })

    const first = await call(freshDoctor, `/providers/me/availability/${row!.id}`, {
      method: 'DELETE',
    })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data.requiresConfirmation).toBe(true)
    expect(first.body.data.affectedCount).toBeGreaterThan(0)
    expect(first.body.data.affectedAppointmentIds).toContain(fresh.appointmentId)
    // Nothing was removed by the question.
    expect(await adminDb.providerAvailability.findUnique({ where: { id: row!.id } })).not.toBeNull()

    const forced = await call(freshDoctor, `/providers/me/availability/${row!.id}`, {
      method: 'DELETE',
      body: { force: true },
    })
    expect(forced.status, JSON.stringify(forced.body)).toBe(200)
    expect(forced.body.data.deleted).toBe(true)
    expect(await adminDb.providerAvailability.findUnique({ where: { id: row!.id } })).toBeNull()

    // The booking it stranded is still standing, and the audit says so.
    const audit = await adminDb.auditLog.findFirst({
      where: {
        clinicId: fresh.clinicId,
        entityType: 'ProviderAvailability',
        action: 'AVAILABILITY_REMOVED_WITH_IMPACT',
      },
    })
    expect(audit).not.toBeNull()
  })
})
