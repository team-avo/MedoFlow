/**
 * F18 + F10: what kind of visit an appointment is, and which visit a
 * follow-up came out of.
 *
 * These are one suite because they are one column apiece on the same row and
 * FOLLOW_UP is the member both features needed.
 *
 * What has to hold:
 *  - an unlabelled booking is a CONSULTATION, which is what every existing
 *    row has effectively always been;
 *  - staff may label a visit, and the label comes back on every read;
 *  - a patient booking online cannot label their own visit, the same way they
 *    cannot grant themselves the past-start or out-of-hours overrides;
 *  - the calendar endpoint returns both fields. It is the only read site with
 *    an explicit `select` rather than an `include`, so it is the one that
 *    would silently drop them and leave the badge missing on the one surface
 *    the clinic looks at most;
 *  - the origin link is never taken from a request body.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, slot, type ClinicFixture } from './fixtures'

let server: TestServer
let fx: ClinicFixture
let owner = ''
let patient = ''

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('visittype')
  owner = (await login(server.url, fx.users.admin.email)).accessToken
  patient = (await login(server.url, fx.users.patient.email)).accessToken
})
afterAll(async () => {
  await server?.close()
})

const book = (token: string, body: Record<string, unknown>) =>
  api(server.url, '/appointments', {
    token,
    body: {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      patientId: fx.users.patient.id,
      ...body,
    },
  })

describe('the visit type', () => {
  it('is a consultation when nobody says otherwise', async () => {
    const res = await book(owner, { ...slot(40, 9), bookingSource: 'PHONE' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(res.body.data.appointment.visitType).toBe('CONSULTATION')
    expect(res.body.data.appointment.followUpForId).toBeNull()
  })

  it('is whatever staff booked it as', async () => {
    const res = await book(owner, {
      ...slot(40, 11),
      bookingSource: 'PHONE',
      visitType: 'PROCEDURE',
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(res.body.data.appointment.visitType).toBe('PROCEDURE')

    const row = await adminDb.appointment.findFirstOrThrow({
      where: { id: res.body.data.appointment.id },
    })
    expect(row.visitType).toBe('PROCEDURE')
  })

  it('refuses a type that is not one of the three', async () => {
    const res = await book(owner, {
      ...slot(40, 13),
      bookingSource: 'PHONE',
      visitType: 'CHECKUP',
    })
    expect(res.status).toBe(400)
  })

  it('ignores a patient labelling their own visit', async () => {
    const res = await book(patient, { ...slot(41, 9), visitType: 'PROCEDURE' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    // Ignored rather than refused: the booking still goes through, it is just
    // a consultation, as every patient booking is.
    expect(res.body.data.appointment.visitType).toBe('CONSULTATION')
  })

  it('will not take the origin link from a request body', async () => {
    const origin = await book(owner, { ...slot(42, 9), bookingSource: 'PHONE' })
    expect(origin.status).toBe(201)
    const res = await book(owner, {
      ...slot(42, 11),
      bookingSource: 'PHONE',
      visitType: 'FOLLOW_UP',
      followUpForId: origin.body.data.appointment.id,
    })
    // The schema is strict about unknown keys or it is not; either way the
    // column must not be set from the body. Only bookProposal sets it, after
    // checking the originating visit is in this clinic.
    if (res.status === 201) {
      expect(res.body.data.appointment.followUpForId).toBeNull()
    } else {
      expect(res.status).toBe(400)
    }
  })
})

describe('what the reads return', () => {
  it('comes back on the calendar, which selects its columns by name', async () => {
    const booked = await book(owner, {
      ...slot(43, 9),
      bookingSource: 'PHONE',
      visitType: 'PROCEDURE',
    })
    expect(booked.status, JSON.stringify(booked.body)).toBe(201)
    const id = booked.body.data.appointment.id as string
    const start = new Date(booked.body.data.appointment.startTime as string)
    const from = new Date(start.getTime() - 3_600_000).toISOString()
    const to = new Date(start.getTime() + 3_600_000).toISOString()

    const res = await api(server.url, `/appointments/calendar?start=${from}&end=${to}`, {
      token: owner,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const found = (res.body.data.appointments as { id: string }[]).find((a) => a.id === id) as
      | { visitType?: string; followUpForId?: string | null }
      | undefined
    expect(found).toBeDefined()
    expect(found!.visitType).toBe('PROCEDURE')
    expect(found).toHaveProperty('followUpForId')
  })

  it('comes back on the clinic list, the provider list and one appointment', async () => {
    const booked = await book(owner, {
      ...slot(44, 9),
      bookingSource: 'PHONE',
      visitType: 'FOLLOW_UP',
    })
    expect(booked.status, JSON.stringify(booked.body)).toBe(201)
    const id = booked.body.data.appointment.id as string

    const one = await api(server.url, `/appointments/${id}`, { token: owner })
    expect(one.status, JSON.stringify(one.body)).toBe(200)
    expect(one.body.data.appointment.visitType).toBe('FOLLOW_UP')

    const clinicList = await api(server.url, '/appointments/clinic', { token: owner })
    expect(clinicList.status, JSON.stringify(clinicList.body)).toBe(200)
    const inClinic = (
      clinicList.body.data.appointments as { id: string; visitType?: string }[]
    ).find((a) => a.id === id)
    expect(inClinic?.visitType).toBe('FOLLOW_UP')

    const mine = await api(server.url, '/appointments/my', { token: patient })
    expect(mine.status, JSON.stringify(mine.body)).toBe(200)
    const inMine = (mine.body.data.appointments as { id: string; visitType?: string }[]).find(
      (a) => a.id === id
    )
    expect(inMine?.visitType).toBe('FOLLOW_UP')
  })
})
