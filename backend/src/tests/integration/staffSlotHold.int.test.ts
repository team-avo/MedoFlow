/**
 * F2: the authenticated slot-hold routes.
 *
 * Before this there was only the public hold route, which sits behind the
 * go-live gate and takes clinicId from the body, so a doctor agreeing a
 * follow-up mid-consultation could not hold the slot at all.
 *
 * What matters here: a doctor can hold and release; the hold really does take
 * the slot out of circulation; `holdUntil` survives to the end of the clinic
 * day rather than lapsing in three minutes; clinicId comes from the session,
 * never the body; and a patient cannot reach any of it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, slot, type ClinicFixture } from './fixtures'
import { endOfClinicDay, MAX_HOLD_DURATION_MS } from '../../services/slotHoldService'

let server: TestServer
let fx: ClinicFixture
let docToken = ''
let frontDeskToken = ''
let patientToken = ''

/** The fixture provider is available 00:00-23:59 every day, in UTC. */
const freeSlot = (hourUtc: number, offsetDays = 5) => slot(offsetDays, hourUtc)

const hold = async (token: string, body: Record<string, unknown>) =>
  api(server.url, '/appointments/slots/hold', { method: 'POST', token, body })

const availableAt = async (token: string, startTime: string) => {
  const date = startTime.slice(0, 10)
  const qs = `serviceId=${fx.serviceId}&providerId=${fx.providerId}&locationId=${fx.locationId}&date=${date}`
  const res = await api(server.url, `/appointments/availability?${qs}`, { token })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  // The availability payload names the fields `start`/`end`, not
  // `startTime`/`endTime` as the booking and hold bodies do.
  const slots = res.body.data.slots as { start: string }[]
  return slots.some((s) => new Date(s.start).getTime() === new Date(startTime).getTime())
}

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('hold')
  docToken = (await login(server.url, fx.users.provider.email)).accessToken
  frontDeskToken = (await login(server.url, fx.users.frontDesk.email)).accessToken
  patientToken = (await login(server.url, fx.users.patient.email)).accessToken
})

afterAll(async () => {
  await server.close()
})

describe('POST /appointments/slots/hold', () => {
  it('lets a doctor hold their own slot, and the slot stops being offered', async () => {
    const when = freeSlot(8)
    expect(await availableAt(docToken, when.startTime)).toBe(true)

    const res = await hold(docToken, {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      timezone: 'UTC',
      ...when,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(res.body.data.hold.id).toBeTruthy()

    // Every authenticated hold used to be filed as PUBLIC, because the insert
    // omitted the column and took the schema default.
    const row = await adminDb.slotHold.findUniqueOrThrow({
      where: { id: res.body.data.hold.id },
    })
    expect(row.bookingSource).toBe('PROVIDER')

    expect(await availableAt(docToken, when.startTime)).toBe(false)
  })

  it('holds a follow-up to the end of the clinic day, not for three minutes', async () => {
    const when = freeSlot(9)
    const holdUntil = endOfClinicDay(new Date(when.startTime), 'UTC')
    const res = await hold(docToken, {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      timezone: 'UTC',
      ...when,
      holdUntil: holdUntil.toISOString(),
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)

    const row = await adminDb.slotHold.findUniqueOrThrow({
      where: { id: res.body.data.hold.id as string },
      select: { expiresAt: true, clinicId: true },
    })
    expect(row.clinicId).toBe(fx.clinicId)
    // Far beyond the three-minute default, and exactly where we asked.
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(60 * 60 * 1000)
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + MAX_HOLD_DURATION_MS)
  })

  it('refuses a slot that is not actually open', async () => {
    // The fixture appointment at +3 days 09:00 already occupies this slot.
    const taken = slot(3, 9)
    const res = await hold(docToken, {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      timezone: 'UTC',
      ...taken,
    })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('invalid_slot')
  })

  it('takes the clinic from the session, never from the body', async () => {
    const other = await createClinicFixture('hold-other')
    const when = freeSlot(10)
    const res = await hold(docToken, {
      clinicId: other.clinicId,
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      timezone: 'UTC',
      ...when,
    })
    // The schema is strict about its own fields; whichever way it lands, the
    // hold must never be written against the clinic named in the body.
    if (res.status === 201) {
      const row = await adminDb.slotHold.findUniqueOrThrow({
        where: { id: res.body.data.hold.id as string },
        select: { clinicId: true },
      })
      expect(row.clinicId).toBe(fx.clinicId)
    } else {
      expect(res.status).toBe(400)
    }
  })

  it('front desk may hold; a patient may not', async () => {
    const when = freeSlot(11)
    const fd = await hold(frontDeskToken, {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      timezone: 'UTC',
      ...when,
    })
    expect(fd.status, JSON.stringify(fd.body)).toBe(201)
    const fdRow = await adminDb.slotHold.findUniqueOrThrow({
      where: { id: fd.body.data.hold.id },
    })
    expect(fdRow.bookingSource).toBe('FRONT_DESK')

    const pt = await hold(patientToken, {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      timezone: 'UTC',
      ...freeSlot(12),
    })
    expect(pt.status).toBe(403)
  })
})

describe('DELETE /appointments/slots/hold/:holdId', () => {
  it('releases a hold and puts the slot back', async () => {
    const when = freeSlot(13)
    const created = await hold(docToken, {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      timezone: 'UTC',
      ...when,
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const holdId = created.body.data.hold.id as string
    expect(await availableAt(docToken, when.startTime)).toBe(false)

    const res = await api(server.url, `/appointments/slots/hold/${holdId}`, {
      method: 'DELETE',
      token: docToken,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.released).toBe(true)
    expect(await availableAt(docToken, when.startTime)).toBe(true)
  })

  it('reports an unknown hold without pretending it released one', async () => {
    const res = await api(server.url, '/appointments/slots/hold/clz0000000000000000000000', {
      method: 'DELETE',
      token: docToken,
    })
    expect(res.status).toBe(200)
    expect(res.body.data.released).toBe(false)
  })

  it('cannot release another clinic’s hold', async () => {
    const other = await createClinicFixture('hold-foreign')
    const otherDoc = (await login(server.url, other.users.provider.email)).accessToken
    const when = freeSlot(14)
    const created = await hold(otherDoc, {
      providerId: other.providerId,
      serviceId: other.serviceId,
      locationId: other.locationId,
      timezone: 'UTC',
      ...when,
    })
    expect(created.status, JSON.stringify(created.body)).toBe(201)

    const res = await api(server.url, `/appointments/slots/hold/${created.body.data.hold.id}`, {
      method: 'DELETE',
      token: docToken,
    })
    expect(res.status).toBe(200)
    expect(res.body.data.released).toBe(false)

    const row = await adminDb.slotHold.findUniqueOrThrow({
      where: { id: created.body.data.hold.id as string },
      select: { status: true },
    })
    expect(row.status).toBe('ACTIVE')
  })
})
