/**
 * F19: a clinic can charge less for a follow-up than for a first visit, and a
 * clinician can read and change the prices they are responsible for without
 * going through the owner.
 *
 * What this has to prove, in order:
 *  - a follow-up booked from the consultation is charged the clinic's
 *    follow-up price, and a clinician's own follow-up rate beats it;
 *  - a first visit is not touched by any of it;
 *  - the clinic-wide price stays owner-only, and the clinician's own prices
 *    are reachable only through /providers/me, so there is no provider id in a
 *    URL for anyone to swap;
 *  - every price change leaves one audit row, and a price written a different
 *    way (100.00 against a stored 100) leaves none;
 *  - package writes are validated now, instead of the request body going to
 *    Prisma whole.
 */
import crypto from 'crypto'
import { Prisma } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'
import { withTenantBypass } from '../../config/tenantContext'
import * as followUpProposalService from '../../services/followUpProposalService'

let server: TestServer
let fx: ClinicFixture
let ownerToken = ''
let providerToken = ''
let frontDeskToken = ''
let patientToken = ''

/** A second clinician on the same clinic, to prove /me touches only one row. */
let otherProviderId = ''

const dec = (value: string | number) => new Prisma.Decimal(value)

/** The clinic's own price for the fixture service. */
const setServicePrices = (prices: { defaultPrice?: string; followUpPrice?: string | null }) =>
  adminDb.service.update({
    where: { id: fx.serviceId },
    data: {
      ...(prices.defaultPrice !== undefined && { defaultPrice: dec(prices.defaultPrice) }),
      ...(prices.followUpPrice !== undefined && {
        followUpPrice: prices.followUpPrice === null ? null : dec(prices.followUpPrice),
      }),
    },
  })

/** This clinician's own rates for the fixture service. */
const setProviderPrices = (prices: {
  priceOverride?: string | null
  followUpPriceOverride?: string | null
}) =>
  adminDb.providerService.updateMany({
    where: { providerId: fx.providerId, serviceId: fx.serviceId },
    data: {
      ...(prices.priceOverride !== undefined && {
        priceOverride: prices.priceOverride === null ? null : dec(prices.priceOverride),
      }),
      ...(prices.followUpPriceOverride !== undefined && {
        followUpPriceOverride:
          prices.followUpPriceOverride === null ? null : dec(prices.followUpPriceOverride),
      }),
    },
  })

let followUpSeq = 0

/**
 * The state the scribe leaves behind when a doctor has agreed a follow-up: a
 * finished visit, a session, and a pending proposal on a free slot. Booking it
 * is the only path that creates a follow-up, so it is the only path that asks
 * for follow-up pricing.
 */
async function bookFollowUp(): Promise<{ priceAtBooking: Prisma.Decimal; status: string }> {
  followUpSeq += 1
  // Each source visit an hour earlier than the last: the provider has one
  // no-overlap exclusion constraint, and these are real rows.
  const visitStart = new Date(Date.now() - (24 + followUpSeq) * 3_600_000)
  visitStart.setUTCMinutes(0, 0, 0)
  const visit = await adminDb.appointment.create({
    data: {
      clinicId: fx.clinicId,
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      patientId: fx.users.patient.id,
      locationId: fx.locationId,
      startTime: visitStart,
      endTime: new Date(visitStart.getTime() + 30 * 60_000),
      priceAtBooking: dec(100),
      status: 'COMPLETED',
    },
  })
  const record = await adminDb.visitRecord.create({
    data: {
      clinicId: fx.clinicId,
      appointmentId: visit.id,
      providerId: fx.providerId,
      patientId: fx.users.patient.id,
    },
  })
  const session = await adminDb.aIScribeSession.create({
    data: {
      clinicId: fx.clinicId,
      visitRecordId: record.id,
      providerId: fx.providerId,
      status: 'DRAFT_GENERATED',
    },
  })

  // A slot well clear of every other booking this suite makes.
  const start = new Date(Date.now() + (42 + followUpSeq) * 86_400_000)
  start.setUTCHours(9, 0, 0, 0)
  const proposal = await adminDb.followUpProposal.create({
    data: {
      clinicId: fx.clinicId,
      aiScribeSessionId: session.id,
      appointmentId: visit.id,
      patientId: fx.users.patient.id,
      providerId: fx.providerId,
      intervalDays: 42,
      proposedStart: start,
      proposedEnd: new Date(start.getTime() + 30 * 60_000),
    },
  })

  const booked = await withTenantBypass('test-follow-up-pricing', () =>
    followUpProposalService.bookProposal(
      proposal.id,
      fx.providerId,
      fx.clinicId,
      fx.users.provider.id
    )
  )
  if ('error' in booked) throw new Error(booked.error)
  const appointment = await adminDb.appointment.findFirstOrThrow({
    where: { id: booked.appointmentId },
  })
  return { priceAtBooking: appointment.priceAtBooking, status: appointment.status }
}

const priceAudits = (entityId: string, field: string) =>
  adminDb.auditLog.findMany({
    where: { entityId, fieldChanged: field },
    orderBy: { createdAt: 'asc' },
  })

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('f19pricing')
  ownerToken = (await login(server.url, fx.users.admin.email)).accessToken
  providerToken = (await login(server.url, fx.users.provider.email)).accessToken
  frontDeskToken = (await login(server.url, fx.users.frontDesk.email)).accessToken
  patientToken = (await login(server.url, fx.users.patient.email)).accessToken

  const otherUser = await adminDb.user.create({
    data: {
      clinicId: fx.clinicId,
      name: 'Other clinician',
      email: `other.${crypto.randomBytes(4).toString('hex')}@example.test`,
      password: 'x',
      role: 'PROVIDER',
    },
  })
  const other = await adminDb.provider.create({
    data: {
      clinicId: fx.clinicId,
      userId: otherUser.id,
      firstName: 'Other',
      lastName: 'Clinician',
    },
  })
  otherProviderId = other.id
  await adminDb.providerService.create({
    data: {
      providerId: other.id,
      serviceId: fx.serviceId,
      priceOverride: dec(300),
      followUpPriceOverride: dec(150),
    },
  })
})

afterAll(async () => {
  await server?.close()
})

describe('what a follow-up is charged', () => {
  it('takes the clinic follow-up price, even over the clinician standard rate', async () => {
    await setServicePrices({ defaultPrice: '100', followUpPrice: '60' })
    await setProviderPrices({ priceOverride: '200', followUpPriceOverride: null })

    const booked = await bookFollowUp()

    expect(booked.priceAtBooking.toString()).toBe('60')
    // The visit is confirmed with nothing owed at the door. F11 hangs a
    // payment link off it; it never gates the appointment.
    expect(booked.status).toBe('CONFIRMED')
  })

  it("takes the clinician's own follow-up rate when they have one", async () => {
    await setServicePrices({ defaultPrice: '100', followUpPrice: '60' })
    await setProviderPrices({ priceOverride: '200', followUpPriceOverride: '45' })

    expect((await bookFollowUp()).priceAtBooking.toString()).toBe('45')
  })

  it('falls back to the standard rate when no follow-up price is set', async () => {
    await setServicePrices({ defaultPrice: '100', followUpPrice: null })
    await setProviderPrices({ priceOverride: '200', followUpPriceOverride: null })

    expect((await bookFollowUp()).priceAtBooking.toString()).toBe('200')
  })

  it('charges a deliberate zero rather than falling through to a price', async () => {
    await setServicePrices({ defaultPrice: '100', followUpPrice: '0' })
    await setProviderPrices({ priceOverride: '200', followUpPriceOverride: null })

    expect((await bookFollowUp()).priceAtBooking.toString()).toBe('0')
  })

  it('leaves a first visit on the standard price', async () => {
    await setServicePrices({ defaultPrice: '100', followUpPrice: '60' })
    await setProviderPrices({ priceOverride: null, followUpPriceOverride: null })

    const start = new Date(Date.now() + 3 * 86_400_000)
    start.setUTCHours(14, 0, 0, 0)
    const res = await api(server.url, '/appointments', {
      token: ownerToken,
      body: {
        providerId: fx.providerId,
        serviceId: fx.serviceId,
        patientId: fx.users.patient.id,
        locationId: fx.locationId,
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + 30 * 60_000).toISOString(),
      },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(String(res.body.data.appointment.priceAtBooking)).toBe('100')
  })

  it('refuses a patient who labels their own first visit a follow-up', async () => {
    // Since F18 landed, the price hangs off data.visitType, which arrives in a
    // request body. The controller drops visitType from a patient caller
    // (`staffBooking && visitType`), and this asserts the money consequence of
    // that guard rather than only the label: a patient must not be able to
    // price their own first visit as a follow-up.
    await setServicePrices({ defaultPrice: '100', followUpPrice: '60' })
    await setProviderPrices({ priceOverride: null, followUpPriceOverride: null })

    const start = new Date(Date.now() + 4 * 86_400_000)
    start.setUTCHours(15, 0, 0, 0)
    const res = await api(server.url, '/appointments', {
      token: patientToken,
      body: {
        providerId: fx.providerId,
        serviceId: fx.serviceId,
        locationId: fx.locationId,
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + 30 * 60_000).toISOString(),
        visitType: 'FOLLOW_UP',
      },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(res.body.data.appointment.visitType).toBe('CONSULTATION')
    expect(String(res.body.data.appointment.priceAtBooking)).toBe('100')
  })
})

describe('who may change a price', () => {
  it('keeps the clinic-wide price owner-only', async () => {
    const asProvider = await api(server.url, `/services/${fx.serviceId}`, {
      method: 'PUT',
      token: providerToken,
      body: { followUpPrice: 10 },
    })
    expect(asProvider.status).toBe(403)

    const asFrontDesk = await api(server.url, `/services/${fx.serviceId}`, {
      method: 'PUT',
      token: frontDeskToken,
      body: { followUpPrice: 10 },
    })
    expect(asFrontDesk.status).toBe(403)
  })

  it('lets the owner set a follow-up price, and audits it once', async () => {
    await setServicePrices({ defaultPrice: '100', followUpPrice: null })
    const before = (await priceAudits(fx.serviceId, 'followUpPrice')).length

    const res = await api(server.url, `/services/${fx.serviceId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { followUpPrice: 70 },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(String(res.body.data.service.followUpPrice)).toBe('70')

    const after = await priceAudits(fx.serviceId, 'followUpPrice')
    expect(after.length).toBe(before + 1)
    const latest = after[after.length - 1]!
    expect(latest.oldValue).toBe(null)
    expect(latest.newValue).toBe('70')
  })

  it('writes no price audit when the same price is sent a different way', async () => {
    await setServicePrices({ defaultPrice: '120', followUpPrice: '70' })
    const before = await priceAudits(fx.serviceId, 'defaultPrice')

    const res = await api(server.url, `/services/${fx.serviceId}`, {
      method: 'PUT',
      token: ownerToken,
      // The stored value is Decimal(120). Compared as strings this looked
      // like a price change, and logged one.
      body: { defaultPrice: '120.00' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((await priceAudits(fx.serviceId, 'defaultPrice')).length).toBe(before.length)
  })

  it('clears a follow-up price back to the main price', async () => {
    await setServicePrices({ followUpPrice: '70' })
    const res = await api(server.url, `/services/${fx.serviceId}`, {
      method: 'PUT',
      token: ownerToken,
      body: { followUpPrice: null },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.service.followUpPrice).toBe(null)
  })

  it('shows a clinician their own services and prices', async () => {
    await setServicePrices({ defaultPrice: '120', followUpPrice: '70' })
    await setProviderPrices({ priceOverride: '200', followUpPriceOverride: '45' })

    const res = await api(server.url, '/providers/me/services', { token: providerToken })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = res.body.data.providerServices as Array<{
      serviceId: string
      priceOverride: string | null
      followUpPriceOverride: string | null
      service: { defaultPrice: string; followUpPrice: string | null }
    }>
    const row = rows.find((r) => r.serviceId === fx.serviceId)!
    expect(rows).toHaveLength(1)
    expect(String(row.priceOverride)).toBe('200')
    expect(String(row.followUpPriceOverride)).toBe('45')
    expect(String(row.service.defaultPrice)).toBe('120')
    expect(String(row.service.followUpPrice)).toBe('70')
  })

  it('lets a clinician set their own follow-up rate, and nobody else', async () => {
    await setProviderPrices({ priceOverride: '200', followUpPriceOverride: null })
    const assignment = await adminDb.providerService.findFirstOrThrow({
      where: { providerId: fx.providerId, serviceId: fx.serviceId },
    })

    const res = await api(server.url, `/providers/me/services/${fx.serviceId}`, {
      method: 'PUT',
      token: providerToken,
      body: { followUpPriceOverride: 55 },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const mine = await adminDb.providerService.findFirstOrThrow({ where: { id: assignment.id } })
    expect(mine.followUpPriceOverride?.toString()).toBe('55')
    // The price they did not name is left alone, so the owner's provider page
    // and this one cannot wipe each other.
    expect(mine.priceOverride?.toString()).toBe('200')

    // The other clinician on the same service is untouched. There is no
    // provider id in the URL to point somewhere else.
    const theirs = await adminDb.providerService.findFirstOrThrow({
      where: { providerId: otherProviderId, serviceId: fx.serviceId },
    })
    expect(theirs.priceOverride?.toString()).toBe('300')
    expect(theirs.followUpPriceOverride?.toString()).toBe('150')

    const audits = await priceAudits(assignment.id, 'followUpPriceOverride')
    const latest = audits[audits.length - 1]!
    expect(latest.newValue).toBe('55')
    expect(latest.performedById).toBe(fx.users.provider.id)
  })

  it('clears a clinician rate, and that is not the same as zero', async () => {
    await setProviderPrices({ followUpPriceOverride: '55' })
    const res = await api(server.url, `/providers/me/services/${fx.serviceId}`, {
      method: 'PUT',
      token: providerToken,
      body: { followUpPriceOverride: null },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const mine = await adminDb.providerService.findFirstOrThrow({
      where: { providerId: fx.providerId, serviceId: fx.serviceId },
    })
    expect(mine.followUpPriceOverride).toBe(null)
  })

  it('refuses a negative or absurd price', async () => {
    for (const bad of [-1, 1_000_001]) {
      const res = await api(server.url, `/providers/me/services/${fx.serviceId}`, {
        method: 'PUT',
        token: providerToken,
        body: { followUpPriceOverride: bad },
      })
      expect(res.status, `price ${bad}`).toBe(400)
    }
  })

  it('keeps the front desk out of the clinician price screen', async () => {
    const read = await api(server.url, '/providers/me/services', { token: frontDeskToken })
    expect(read.status).toBe(403)

    const write = await api(server.url, `/providers/me/services/${fx.serviceId}`, {
      method: 'PUT',
      token: frontDeskToken,
      body: { followUpPriceOverride: 10 },
    })
    expect(write.status).toBe(403)
  })

  it('tells an owner who is not a clinician that they have no provider record', async () => {
    // The owner is allowed through the role check, because an owner who sees
    // patients is a SUPER_ADMIN with a provider row. This one has none.
    const res = await api(server.url, '/providers/me/services', { token: ownerToken })
    expect(res.status).toBe(404)
    expect(String(res.body.message)).toMatch(/provider record/i)
  })
})

describe('package prices', () => {
  it('creates and audits a package through the validated route', async () => {
    const res = await api(server.url, '/packages', {
      token: ownerToken,
      body: { name: 'Six visits', price: '540', totalSessions: 6, taxApplicable: true },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const id = res.body.data.package.id as string
    expect(String(res.body.data.package.price)).toBe('540')

    const created = await adminDb.auditLog.findMany({
      where: { entityId: id, action: 'PACKAGE_CREATED' },
    })
    expect(created).toHaveLength(1)

    const update = await api(server.url, `/packages/${id}`, {
      method: 'PUT',
      token: ownerToken,
      body: { price: 500 },
    })
    expect(update.status, JSON.stringify(update.body)).toBe(200)
    const priceRows = await priceAudits(id, 'price')
    expect(priceRows).toHaveLength(1)
    expect(priceRows[0]!.oldValue).toBe('540')
    expect(priceRows[0]!.newValue).toBe('500')

    // Sending the same price a different way logs nothing.
    await api(server.url, `/packages/${id}`, {
      method: 'PUT',
      token: ownerToken,
      body: { price: '500.00' },
    })
    expect(await priceAudits(id, 'price')).toHaveLength(1)

    const removed = await api(server.url, `/packages/${id}`, {
      method: 'DELETE',
      token: ownerToken,
    })
    expect(removed.status, JSON.stringify(removed.body)).toBe(200)
    const deactivated = await adminDb.auditLog.findMany({
      where: { entityId: id, action: 'PACKAGE_DEACTIVATED' },
    })
    expect(deactivated).toHaveLength(1)
  })

  it('refuses a bad price and an unexpected key', async () => {
    const badPrice = await api(server.url, '/packages', {
      token: ownerToken,
      body: { name: 'Bad', price: -5 },
    })
    expect(badPrice.status).toBe(400)

    // A body naming another clinic. Postgres refuses this anyway, through the
    // WITH CHECK on Package; now the app refuses it before it gets there.
    const reparent = await api(server.url, '/packages', {
      token: ownerToken,
      body: { name: 'Reparented', price: 10, clinicId: 'some-other-clinic' },
    })
    expect(reparent.status).toBe(400)
  })
})
