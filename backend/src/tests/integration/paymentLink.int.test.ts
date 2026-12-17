/**
 * F11: a follow-up booked at the consultation carries a payment link, and a
 * doctor can chase an unpaid one.
 *
 * What this has to prove, in order:
 *  - a CONFIRMED, unpaid follow-up can be paid for at all. It has no hold and
 *    no payment requirement, so before this branch ensurePaymentIntent refused
 *    it outright;
 *  - paying it marks it PAID and leaves an invoice;
 *  - **the decision that holds the whole feature up**: the sweep that cancels
 *    unpaid bookings cannot touch it. "Even if they don't pay, they can come
 *    to the clinic" is true by construction, not by convention;
 *  - a part paid visit is refused rather than charged the full price again;
 *  - a PAY token opens only for its own patient, and a cancel token cannot be
 *    replayed as a pay token;
 *  - the clinic settings round trip, one audit row per changed field;
 *  - Remind patient writes the notification and the audit row, is refused once
 *    the visit is paid for, and a patient with no clinicId can still read
 *    their own notifications.
 *
 * Stripe is stubbed at src/config/stripe: these tests are about this codebase's
 * rules, not about Stripe's API, and the suite must not reach the network.
 */
import crypto from 'crypto'
import { Prisma } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// vi.mock is hoisted above the imports, so the spies have to be hoisted too.
const { stripeCreate, stripeRetrieve, stripeCustomerCreate } = vi.hoisted(() => ({
  stripeCreate: vi.fn(),
  stripeRetrieve: vi.fn(),
  stripeCustomerCreate: vi.fn(),
}))

vi.mock('../../config/stripe', () => {
  const stripe = {
    paymentIntents: { create: stripeCreate, retrieve: stripeRetrieve },
    customers: { create: stripeCustomerCreate },
  }
  return { stripe, default: stripe }
})

import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'
import { withTenantBypass } from '../../config/tenantContext'
import * as paymentService from '../../services/paymentService'
import * as paymentLinkService from '../../services/paymentLinkService'
import { createAppointmentLink, payLinkExpiry } from '../../services/followUpLinkService'
import { AppointmentLinkKind } from '@prisma/client'

let server: TestServer
let fx: ClinicFixture
let ownerToken = ''
let providerToken = ''
let frontDeskToken = ''
let patientToken = ''

const dec = (value: string | number) => new Prisma.Decimal(value)

let apptSeq = 0

/**
 * The state bookProposal leaves behind: a confirmed follow-up with no hold and
 * no payment requirement, priced above zero. Deliberately built here rather
 * than booked through the scribe, so a change in that flow cannot quietly make
 * these tests prove something else.
 */
async function confirmedUnpaidVisit(over: Record<string, unknown> = {}) {
  apptSeq += 1
  const startTime = new Date(Date.now() + (3 + apptSeq) * 86_400_000)
  startTime.setUTCHours(9, 0, 0, 0)
  return adminDb.appointment.create({
    data: {
      clinicId: fx.clinicId,
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      patientId: fx.users.patient.id,
      locationId: fx.locationId,
      startTime,
      endTime: new Date(startTime.getTime() + 30 * 60_000),
      priceAtBooking: dec(60),
      status: 'CONFIRMED',
      paymentStatus: 'NONE',
      paymentRequirementType: 'NONE',
      bookingHoldExpiresAt: null,
      ...over,
    },
  })
}

const auditsFor = (entityId: string, action: string) =>
  adminDb.auditLog.findMany({ where: { entityId, action }, orderBy: { createdAt: 'asc' } })

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('f11paylink')
  ownerToken = (await login(server.url, fx.users.admin.email)).accessToken
  providerToken = (await login(server.url, fx.users.provider.email)).accessToken
  frontDeskToken = (await login(server.url, fx.users.frontDesk.email)).accessToken
  patientToken = (await login(server.url, fx.users.patient.email)).accessToken

  // This clinic asks patients to pay before they come in.
  await adminDb.clinic.update({
    where: { id: fx.clinicId },
    data: { collectPaymentBeforeVisit: true, paymentLinkLeadHours: null },
  })
  // A phone the messaging layer will try, so `notify` has a channel to pick.
  await adminDb.user.update({
    where: { id: fx.users.patient.id },
    data: { phone: '555-0177' },
  })
})

let intentSeq = 0
/** Payment.stripePaymentIntentId is unique table-wide, and the integration
 *  database outlives a run, so the ids have to be unique per run too. */
const intentRun = crypto.randomBytes(4).toString('hex')

beforeEach(() => {
  vi.clearAllMocks()
  stripeCreate.mockImplementation(async () => {
    intentSeq += 1
    const id = `pi_test_f11_${intentRun}_${intentSeq}`
    return { id, client_secret: `${id}_secret` }
  })
  stripeRetrieve.mockImplementation(async (id: string) => ({
    id,
    client_secret: `${id}_secret`,
  }))
  stripeCustomerCreate.mockResolvedValue({ id: `cus_test_f11_${intentSeq}` })
})

afterAll(async () => {
  await server.close()
})

describe('paying for a confirmed follow-up', () => {
  it('takes a payment on a CONFIRMED, unpaid visit with no hold', async () => {
    const appt = await confirmedUnpaidVisit()

    const res = await api(server.url, `/payments/${appt.id}/intent`, {
      method: 'POST',
      token: patientToken,
    })
    expect(res.status).toBe(200)
    expect(res.body.data.clientSecret).toMatch(/^pi_test_f11_\w+_secret$/)

    const payments = await adminDb.payment.findMany({ where: { appointmentId: appt.id } })
    expect(payments).toHaveLength(1)
    expect(payments[0]!.status).toBe('PENDING')
    expect(Number(payments[0]!.amount)).toBe(60)
  })

  it('reuses the intent on a second ask rather than charging twice', async () => {
    const appt = await confirmedUnpaidVisit()
    await api(server.url, `/payments/${appt.id}/intent`, { method: 'POST', token: patientToken })
    const second = await api(server.url, `/payments/${appt.id}/intent`, {
      method: 'POST',
      token: patientToken,
    })

    expect(second.status).toBe(200)
    expect(second.body.data.reused).toBe(true)
    expect(stripeCreate).toHaveBeenCalledTimes(1)
    expect(await adminDb.payment.count({ where: { appointmentId: appt.id } })).toBe(1)
  })

  it('confirming marks the visit paid and leaves it confirmed', async () => {
    const appt = await confirmedUnpaidVisit()
    await api(server.url, `/payments/${appt.id}/intent`, { method: 'POST', token: patientToken })

    const confirmed = await api(server.url, `/payments/${appt.id}/confirm`, {
      method: 'POST',
      token: patientToken,
    })
    expect(confirmed.status).toBe(200)

    const after = await adminDb.appointment.findFirstOrThrow({ where: { id: appt.id } })
    expect(after.paymentStatus).toBe('PAID')
    // Still CONFIRMED, and the hold fields stay empty: paying changed nothing
    // about whether the patient may come in.
    expect(after.status).toBe('CONFIRMED')
    expect(after.bookingHoldExpiresAt).toBeNull()

    const payments = await adminDb.payment.findMany({ where: { appointmentId: appt.id } })
    expect(payments).toHaveLength(1)
    expect(payments[0]!.status).toBe('PAID')
  })

  it('the webhook raises the invoice for a follow-up that had none', async () => {
    // confirmPayment links an invoice that already exists; it does not raise
    // one. A follow-up booked at a consultation has none, so the invoice comes
    // from the webhook. Worth pinning: on a machine with no webhook configured
    // a paid follow-up has a Payment row and no invoice, which is a real limit
    // of this feature and not a bug in it.
    const appt = await confirmedUnpaidVisit()
    await adminDb.payment.create({
      data: {
        clinicId: fx.clinicId,
        providerId: fx.providerId,
        appointmentId: appt.id,
        patientId: fx.users.patient.id,
        amount: dec(60),
        status: 'PENDING',
        stripePaymentIntentId: `pi_hook_${appt.id}`,
      },
    })

    const res = await api(server.url, '/webhooks/stripe', {
      body: {
        id: `evt_f11_${appt.id}`,
        object: 'event',
        type: 'payment_intent.succeeded',
        data: {
          object: {
            id: `pi_hook_${appt.id}`,
            object: 'payment_intent',
            amount: 6000,
            client_secret: null,
            metadata: { type: 'APPOINTMENT', appointmentId: appt.id },
          },
        },
      },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const after = await adminDb.appointment.findFirstOrThrow({ where: { id: appt.id } })
    expect(after.paymentStatus).toBe('PAID')
    expect(after.status).toBe('CONFIRMED')
    expect(await adminDb.invoice.count({ where: { appointmentId: appt.id } })).toBe(1)
  })

  it('refuses a visit that has already been paid for', async () => {
    const appt = await confirmedUnpaidVisit({ paymentStatus: 'PAID' })
    const res = await api(server.url, `/payments/${appt.id}/intent`, {
      method: 'POST',
      token: patientToken,
    })
    expect(res.status).toBe(400)
    expect(res.body.code ?? res.body.message).toBeTruthy()
    expect(stripeCreate).not.toHaveBeenCalled()
  })

  it('refuses a visit with nothing to pay, such as one covered by a package', async () => {
    const appt = await confirmedUnpaidVisit({ priceAtBooking: dec(0) })
    const res = await api(server.url, `/payments/${appt.id}/intent`, {
      method: 'POST',
      token: patientToken,
    })
    expect(res.status).toBe(400)
    expect(stripeCreate).not.toHaveBeenCalled()
  })

  it('still refuses a booking whose hold has run out, exactly as before', async () => {
    const appt = await confirmedUnpaidVisit({
      status: 'PENDING_PAYMENT',
      paymentStatus: 'PENDING',
      paymentRequirementType: 'FULL',
      bookingHoldExpiresAt: new Date(Date.now() - 60_000),
    })
    const res = await api(server.url, `/payments/${appt.id}/intent`, {
      method: 'POST',
      token: patientToken,
    })
    expect(res.status).toBe(400)
    expect(res.body.message).toContain('hold')
  })

  it('refuses a part paid visit rather than charging the full price again', async () => {
    // recordInvoiceManualPayment only flips the appointment to PAID once the
    // invoice is fully settled, so a patient who part paid at the desk still
    // reads as unpaid. This is the one way the feature could take money twice.
    const appt = await confirmedUnpaidVisit()
    const invoice = await adminDb.invoice.create({
      data: {
        clinicId: fx.clinicId,
        appointmentId: appt.id,
        patientId: fx.users.patient.id,
        providerId: fx.providerId,
        subtotal: dec(60),
        taxAmount: dec(0),
        totalAmount: dec(60),
        status: 'FINALIZED',
      },
    })
    await adminDb.payment.create({
      data: {
        clinicId: fx.clinicId,
        providerId: fx.providerId,
        appointmentId: appt.id,
        patientId: fx.users.patient.id,
        invoiceId: invoice.id,
        amount: dec(20),
        status: 'PAID',
        paymentChannel: 'CASH',
      },
    })

    const res = await api(server.url, `/payments/${appt.id}/intent`, {
      method: 'POST',
      token: patientToken,
    })
    expect(res.status).toBe(400)
    expect(res.body.message).toContain('part paid')
    expect(stripeCreate).not.toHaveBeenCalled()
  })
})

describe('the sweep that cancels unpaid bookings', () => {
  it('REGRESSION: never touches a confirmed follow-up, paid for or not', async () => {
    // This is the test that stops someone "simplifying" the follow-up into
    // PENDING_PAYMENT later. Khush's constraint was explicit: even if they
    // don't pay, they can come to the clinic.
    const appt = await confirmedUnpaidVisit()
    await api(server.url, `/payments/${appt.id}/intent`, { method: 'POST', token: patientToken })

    // The sweep is global, and this database outlives a run, so drain whatever
    // genuinely expired bookings are lying around first. What the count then
    // proves is that our confirmed visit was never a candidate; the status
    // assertions below are what carry the guarantee.
    await withTenantBypass('test-f11-sweep', () => paymentService.releaseExpiredPendingPayments())
    const released = await withTenantBypass('test-f11-sweep', () =>
      paymentService.releaseExpiredPendingPayments()
    )
    expect(released).toBe(0)

    const after = await adminDb.appointment.findFirstOrThrow({ where: { id: appt.id } })
    expect(after.status).toBe('CONFIRMED')
    expect(after.cancelledAt).toBeNull()
  })
})

describe('the PAY token', () => {
  const openLink = (token: string, asToken: string, kind?: AppointmentLinkKind) =>
    api(server.url, '/appointment-links/open', {
      token: asToken,
      body: { token, ...(kind ? { kind } : {}) },
    })

  it('opens for its own patient and says which appointment it is', async () => {
    const appt = await confirmedUnpaidVisit()
    const link = await withTenantBypass('test-f11-link', () =>
      createAppointmentLink({
        clinicId: fx.clinicId,
        appointmentId: appt.id,
        patientId: fx.users.patient.id,
        kind: AppointmentLinkKind.PAY,
        expiresAt: payLinkExpiry(appt.startTime),
      })
    )

    const res = await openLink(link.token, patientToken, AppointmentLinkKind.PAY)
    expect(res.status).toBe(200)
    expect(res.body.data.appointmentId).toBe(appt.id)
  })

  it('404s for anybody else, with nothing to tell them apart', async () => {
    const other = await createClinicFixture('f11other')
    const otherPatient = (await login(server.url, other.users.patient.email)).accessToken
    const appt = await confirmedUnpaidVisit()
    const link = await withTenantBypass('test-f11-link', () =>
      createAppointmentLink({
        clinicId: fx.clinicId,
        appointmentId: appt.id,
        patientId: fx.users.patient.id,
        kind: AppointmentLinkKind.PAY,
        expiresAt: payLinkExpiry(appt.startTime),
      })
    )

    expect((await openLink(link.token, otherPatient, AppointmentLinkKind.PAY)).status).toBe(404)
    expect((await openLink('not-a-token', patientToken, AppointmentLinkKind.PAY)).status).toBe(404)
  })

  it('refuses a cancel link replayed as a pay link, and the other way round', async () => {
    const appt = await confirmedUnpaidVisit()
    const manage = await withTenantBypass('test-f11-link', () =>
      createAppointmentLink({
        clinicId: fx.clinicId,
        appointmentId: appt.id,
        patientId: fx.users.patient.id,
        kind: AppointmentLinkKind.MANAGE,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
    )

    expect((await openLink(manage.token, patientToken, AppointmentLinkKind.PAY)).status).toBe(404)
    // The same token, asked for what it actually is, still works.
    expect((await openLink(manage.token, patientToken, AppointmentLinkKind.MANAGE)).status).toBe(
      200
    )
  })

  it('expires twelve hours after the appointment, and not before', async () => {
    const appt = await confirmedUnpaidVisit()
    const expiry = payLinkExpiry(appt.startTime)
    expect(expiry.getTime() - appt.startTime.getTime()).toBe(12 * 3_600_000)

    const link = await withTenantBypass('test-f11-link', () =>
      createAppointmentLink({
        clinicId: fx.clinicId,
        appointmentId: appt.id,
        patientId: fx.users.patient.id,
        kind: AppointmentLinkKind.PAY,
        expiresAt: new Date(Date.now() - 1000),
      })
    )
    expect((await openLink(link.token, patientToken, AppointmentLinkKind.PAY)).status).toBe(404)
  })
})

describe('the clinic payment settings', () => {
  it('round trip, with one audit row per field actually changed', async () => {
    const before = await adminDb.auditLog.count({
      where: { entityId: fx.clinicId, fieldChanged: 'paymentLinkLeadHours' },
    })

    const res = await api(server.url, '/clinics/current', {
      method: 'PUT',
      token: ownerToken,
      body: { collectPaymentBeforeVisit: true, paymentLinkLeadHours: 24 },
    })
    expect(res.status).toBe(200)

    const clinic = await adminDb.clinic.findFirstOrThrow({ where: { id: fx.clinicId } })
    expect(clinic.collectPaymentBeforeVisit).toBe(true)
    expect(clinic.paymentLinkLeadHours).toBe(24)

    // The auditFields list is the regression here: a key missing from it is
    // written to the row and logged nowhere.
    const after = await adminDb.auditLog.count({
      where: { entityId: fx.clinicId, fieldChanged: 'paymentLinkLeadHours' },
    })
    expect(after).toBe(before + 1)

    // Back to sending at booking, which is null and not zero.
    const cleared = await api(server.url, '/clinics/current', {
      method: 'PUT',
      token: ownerToken,
      body: { paymentLinkLeadHours: null },
    })
    expect(cleared.status).toBe(200)
    const reread = await adminDb.clinic.findFirstOrThrow({ where: { id: fx.clinicId } })
    expect(reread.paymentLinkLeadHours).toBeNull()
  })

  it('refuses a lead outside the range the UI offers', async () => {
    for (const paymentLinkLeadHours of [0, 337, 1.5]) {
      const res = await api(server.url, '/clinics/current', {
        method: 'PUT',
        token: ownerToken,
        body: { paymentLinkLeadHours },
      })
      expect(res.status).toBe(400)
    }
  })

  it('is the owner decision, not the front desk', async () => {
    const res = await api(server.url, '/clinics/current', {
      method: 'PUT',
      token: frontDeskToken,
      body: { collectPaymentBeforeVisit: false },
    })
    expect(res.status).toBe(403)
  })
})

describe('Remind patient', () => {
  it('sends the link, writes the notification and audits the channel, not the link', async () => {
    const appt = await confirmedUnpaidVisit()

    const res = await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: providerToken,
    })
    expect(res.status).toBe(200)
    expect(res.body.data.expiresAt).toBeTruthy()

    const notifications = await adminDb.notification.findMany({
      where: { appointmentId: appt.id, kind: paymentLinkService.PAYMENT_LINK_NOTIFICATION_KIND },
    })
    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.userId).toBe(fx.users.patient.id)
    expect(notifications[0]!.readAt).toBeNull()
    expect(notifications[0]!.link).toBe(`/account/appointments/${appt.id}/pay`)
    // The stored title must not say what the visit is for, or what it costs:
    // a clinic with a published price list makes a figure on a lock screen a
    // usable proxy for which service was booked. (The clinic name itself is
    // random hex here, so match a currency amount, not a bare number.)
    const title = notifications[0]!.title
    expect(title).not.toMatch(/consult/i)
    expect(title).not.toMatch(/[$£€]/)
    expect(title).not.toMatch(/\b\d+(\.\d{2})?\s*(usd|dollars?)\b/i)

    const audits = await auditsFor(appt.id, 'PAYMENT_LINK_SENT')
    expect(audits).toHaveLength(1)
    const value = audits[0]!.newValue as Record<string, unknown>
    expect(value.trigger).toBe('MANUAL')
    expect(JSON.stringify(value)).not.toContain('t=')
  })

  it('a second press resurfaces the one notification rather than piling them up', async () => {
    const appt = await confirmedUnpaidVisit()
    await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: providerToken,
    })
    await adminDb.notification.updateMany({
      where: { appointmentId: appt.id },
      data: { readAt: new Date() },
    })

    const again = await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: frontDeskToken,
    })
    expect(again.status).toBe(200)

    const notifications = await adminDb.notification.findMany({
      where: { appointmentId: appt.id, kind: paymentLinkService.PAYMENT_LINK_NOTIFICATION_KIND },
    })
    expect(notifications).toHaveLength(1)
    expect(notifications[0]!.readAt).toBeNull()
    expect(await auditsFor(appt.id, 'PAYMENT_LINK_SENT')).toHaveLength(2)
  })

  it('is refused once the visit has been paid for', async () => {
    const appt = await confirmedUnpaidVisit({ paymentStatus: 'PAID' })
    const res = await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: providerToken,
    })
    expect(res.status).toBe(400)
    expect(await adminDb.notification.count({ where: { appointmentId: appt.id } })).toBe(0)
  })

  it('is refused when the visit is too far past for the link to live', async () => {
    const start = new Date(Date.now() - 13 * 3_600_000)
    const appt = await confirmedUnpaidVisit({
      startTime: start,
      endTime: new Date(start.getTime() + 30 * 60_000),
    })
    const res = await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: providerToken,
    })
    expect(res.status).toBe(400)
    expect(res.body.message).toContain('desk')
  })

  it('another clinic appointment reads exactly like one that does not exist', async () => {
    const other = await createClinicFixture('f11remind')
    const res = await api(server.url, `/appointments/${other.appointmentId}/remind`, {
      method: 'POST',
      token: providerToken,
    })
    expect(res.status).toBe(404)
  })

  it('is not something a patient can press for themselves', async () => {
    const appt = await confirmedUnpaidVisit()
    const res = await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: patientToken,
    })
    expect(res.status).toBe(403)
  })
})

describe('the patient notification list', () => {
  it('a patient with no clinicId on their row still reads their own', async () => {
    // A patient's clinic is their memberships, not a column on their user row.
    // Before F11 this route required one and 403'd without it.
    const appt = await confirmedUnpaidVisit()
    await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: providerToken,
    })

    await adminDb.patientClinicMembership.upsert({
      where: {
        clinicId_patientId: { clinicId: fx.clinicId, patientId: fx.users.patient.id },
      },
      create: { patientId: fx.users.patient.id, clinicId: fx.clinicId },
      update: {},
    })
    await adminDb.user.update({
      where: { id: fx.users.patient.id },
      data: { clinicId: null },
    })
    const token = (await login(server.url, fx.users.patient.email)).accessToken

    try {
      const res = await api(server.url, '/notifications', { token })
      expect(res.status).toBe(200)
      const kinds = (res.body.data.notifications as { kind: string }[]).map((n) => n.kind)
      expect(kinds).toContain(paymentLinkService.PAYMENT_LINK_NOTIFICATION_KIND)
    } finally {
      await adminDb.user.update({
        where: { id: fx.users.patient.id },
        data: { clinicId: fx.clinicId },
      })
    }
  })

  it('never shows one patient another patient notifications', async () => {
    const appt = await confirmedUnpaidVisit()
    await api(server.url, `/appointments/${appt.id}/remind`, {
      method: 'POST',
      token: providerToken,
    })

    const other = await createClinicFixture('f11reader')
    const otherToken = (await login(server.url, other.users.patient.email)).accessToken
    const res = await api(server.url, '/notifications', { token: otherToken })
    expect(res.status).toBe(200)
    const ids = (res.body.data.notifications as { appointmentId: string | null }[]).map(
      (n) => n.appointmentId
    )
    expect(ids).not.toContain(appt.id)
  })
})

describe('the sweep that sends links before the visit', () => {
  it('sends one link per due visit, and never a second', async () => {
    const clinic = await adminDb.clinic.update({
      where: { id: fx.clinicId },
      data: { collectPaymentBeforeVisit: true, paymentLinkLeadHours: 24 },
    })
    expect(clinic.paymentLinkLeadHours).toBe(24)

    // Due: inside the 24 hour lead. Not due: three days out.
    const dueStart = new Date(Date.now() + 6 * 3_600_000)
    const due = await confirmedUnpaidVisit({
      startTime: dueStart,
      endTime: new Date(dueStart.getTime() + 30 * 60_000),
    })
    const notDue = await confirmedUnpaidVisit()

    const sent = await withTenantBypass('test-f11-cron', () =>
      paymentLinkService.sendDuePaymentLinks()
    )
    expect(sent).toBeGreaterThanOrEqual(1)

    expect(
      await adminDb.appointmentLinkToken.count({
        where: { appointmentId: due.id, kind: AppointmentLinkKind.PAY },
      })
    ).toBe(1)
    expect(await adminDb.appointmentLinkToken.count({ where: { appointmentId: notDue.id } })).toBe(
      0
    )

    // A second tick finds nothing left to do for it.
    await withTenantBypass('test-f11-cron', () => paymentLinkService.sendDuePaymentLinks())
    expect(
      await adminDb.appointmentLinkToken.count({
        where: { appointmentId: due.id, kind: AppointmentLinkKind.PAY },
      })
    ).toBe(1)

    await adminDb.clinic.update({
      where: { id: fx.clinicId },
      data: { paymentLinkLeadHours: null },
    })
  })

  it('leaves a clinic that takes payment at the desk alone', async () => {
    await adminDb.clinic.update({
      where: { id: fx.clinicId },
      data: { collectPaymentBeforeVisit: false, paymentLinkLeadHours: 24 },
    })
    const start = new Date(Date.now() + 5 * 3_600_000)
    const appt = await confirmedUnpaidVisit({
      startTime: start,
      endTime: new Date(start.getTime() + 30 * 60_000),
    })

    await withTenantBypass('test-f11-cron', () => paymentLinkService.sendDuePaymentLinks())
    expect(await adminDb.appointmentLinkToken.count({ where: { appointmentId: appt.id } })).toBe(0)

    await adminDb.clinic.update({
      where: { id: fx.clinicId },
      data: { collectPaymentBeforeVisit: true, paymentLinkLeadHours: null },
    })
  })
})
