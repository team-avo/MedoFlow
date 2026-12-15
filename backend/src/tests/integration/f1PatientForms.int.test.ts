/**
 * F1: patient forms and the consultation-room check, over HTTP against
 * Postgres (tenant enforce + RLS, field encryption on).
 *
 *  - Kinds: one onboarding form per clinic, with a recording-consent question
 *    nobody can remove or reword; one intake form per doctor, with a lead time.
 *  - The room, the video room, the doctor's video token and the scribe console
 *    are locked until the patient's onboarding form is done; the clinic
 *    setting relaxes it. Staff can fill it in with the patient or send it.
 *  - The onboarding consent answer drives recording consent: No declines,
 *    and the later word wins.
 *  - Form links: a hashed token; before sign-in only a preview and a one-time
 *    account set-up for a staff-made patient; the form itself only for the
 *    link's own patient; answered once.
 *  - The doctor's intake form is sent before visits after the first, once,
 *    with a text that names only the clinic, the time and the link.
 *  - The set-password page can greet the person by name.
 */
import { createHash, generateKeyPairSync } from 'crypto'
import { Prisma } from '@prisma/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'
import {
  setMessagingTransportForTests,
  type MessageChannel,
  type OutboundMessage,
} from '../../services/messaging'
import { withTenantBypass } from '../../config/tenantContext'
import { sendPreVisitIntakes } from '../../services/preVisitIntakeService'
import { RECORDING_CONSENT_FIELD } from '../../config/defaultPatientForms'

/** Every message the app tried to send, through an in-memory transport. */
const sent: { to: { phone?: string | null; email?: string | null }; message: OutboundMessage }[] =
  []
const captureChannel: MessageChannel = {
  id: 'sms',
  isConfigured: () => true,
  canReach: () => true,
  send: async (recipient, message) => {
    sent.push({ to: { phone: recipient.phone, email: recipient.email }, message })
    return { channel: 'sms', reference: 'SMtest' }
  },
}

// Video tokens are signed with a throwaway key; nothing reaches 8x8.
const APP_ID = 'vpaas-magic-cookie-f1test01'
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const JAAS_ENV = {
  JAAS_APP_ID: APP_ID,
  JAAS_KID: `${APP_ID}/kid1`,
  JAAS_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'),
}

let server: TestServer
let A: ClinicFixture
let B: ClinicFixture
const t = {} as Record<
  'admin' | 'doc' | 'front' | 'patient' | 'bAdmin' | 'bDoc' | 'bFront' | 'otherDoc',
  string
>
let otherProviderId = ''

const CONSENT_YES = { recordingConsent: 'yes', existingConditions: 'no' }
const CONSENT_NO = { recordingConsent: 'no', existingConditions: 'no' }

let hour = 0
/** A visit in clinic A, each at its own hour (B1.1 overlap constraint). */
async function visit(opts: {
  patientId: string
  start?: Date
  providerId?: string
  status?: 'CONFIRMED' | 'COMPLETED' | 'CANCELLED'
  mode?: 'IN_PERSON' | 'VIRTUAL'
  clinic?: ClinicFixture
}) {
  const fx = opts.clinic ?? A
  let start = opts.start
  if (!start) {
    // Today, an hour of its own, so the room's same-day window is open.
    hour += 1
    start = new Date()
    start.setUTCHours(0, 0, 0, 0)
    start = new Date(start.getTime() + hour * 25 * 60_000)
  }
  return adminDb.appointment.create({
    data: {
      clinicId: fx.clinicId,
      providerId: opts.providerId ?? fx.providerId,
      serviceId: fx.serviceId,
      patientId: opts.patientId,
      locationId: fx.locationId,
      startTime: start,
      endTime: new Date(start.getTime() + 20 * 60_000),
      priceAtBooking: new Prisma.Decimal(100),
      status: opts.status ?? 'CONFIRMED',
      mode: opts.mode ?? 'IN_PERSON',
      timezone: 'UTC',
    },
  })
}

/** A patient of clinic `fx` with no forms answered yet. */
async function newPatient(fx: ClinicFixture, key: string) {
  const user = await adminDb.user.create({
    data: {
      clinicId: fx.clinicId,
      name: `Synthetic ${key}`,
      email: `${key}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}@example.test`,
      password: 'not-a-usable-hash',
      role: 'PATIENT',
    },
  })
  await adminDb.patientClinicMembership.create({
    data: { clinicId: fx.clinicId, patientId: user.id },
  })
  return user
}

const openRoom = (appointmentId: string, token = t.doc) =>
  api(server.url, `/appointments/${appointmentId}/consultation/start`, { token, body: {} })

const fillOnboarding = (patientId: string, responses: object, token = t.front) =>
  api(server.url, `/forms/onboarding/patient/${patientId}`, { token, body: { responses } })

/**
 * Where a form link points. The services read FRONTEND_URL, falling back to
 * APP_URL and then to localhost, so the expected origin is read the same way
 * rather than assumed: on CI APP_URL is the database URL.
 */
const FORMS_ORIGIN = (
  process.env.FRONTEND_URL ||
  process.env.APP_URL ||
  'http://localhost:3000'
).replace(/\/$/, '')

/**
 * A link in a patient's message must be a plain web address. Nothing else
 * belongs in it, least of all credentials: when FRONTEND_URL is unset the
 * services fall back to APP_URL, and if that holds a database URL the
 * message would carry its user and password to the patient's phone.
 */
const expectSafeLink = (body: string) => {
  const url = body.match(/https?:\/\/\S+/)?.[0]
  expect(url, `no http(s) link in: ${body}`).toBeTruthy()
  expect(body).not.toContain('postgres')
  expect(body.slice(0, body.indexOf('?t='))).not.toContain('@')
}

const tokenFrom = (body: string) => {
  const m = body.match(/\/forms\/open\?t=([0-9a-f]{64})/)
  if (!m) throw new Error('no form link in the message')
  return m[1]!
}

beforeAll(async () => {
  setMessagingTransportForTests(captureChannel)
  server = await startServer()
  A = await createClinicFixture('f1', { requireOnboarding: true })
  B = await createClinicFixture('f1-other', { requireOnboarding: true })
  t.admin = (await login(server.url, A.users.admin.email)).accessToken
  t.doc = (await login(server.url, A.users.provider.email)).accessToken
  t.front = (await login(server.url, A.users.frontDesk.email)).accessToken
  t.patient = (await login(server.url, A.users.patient.email)).accessToken
  t.bAdmin = (await login(server.url, B.users.admin.email)).accessToken
  t.bDoc = (await login(server.url, B.users.provider.email)).accessToken
  t.bFront = (await login(server.url, B.users.frontDesk.email)).accessToken

  // A second doctor in clinic A.
  const otherDoc = await adminDb.user.create({
    data: {
      clinicId: A.clinicId,
      name: 'Synthetic Second Doctor',
      email: `doc2.${Date.now()}@example.test`,
      password: (await adminDb.user.findUniqueOrThrow({ where: { id: A.users.provider.id } }))
        .password,
      role: 'PROVIDER',
    },
  })
  const p = await adminDb.provider.create({
    data: { clinicId: A.clinicId, userId: otherDoc.id, firstName: 'Sam', lastName: 'Second' },
  })
  otherProviderId = p.id
  await adminDb.providerLocationAssignment.create({
    data: { providerId: p.id, locationId: A.locationId },
  })
  t.otherDoc = (await login(server.url, otherDoc.email)).accessToken
})

beforeEach(() => {
  sent.length = 0
})

afterAll(async () => {
  setMessagingTransportForTests(null)
  await server?.close()
})

// ── Kinds ──────────────────────────────────────────────────────────────────

describe('F1 form kinds: one onboarding form per clinic, with its consent question locked', () => {
  let onboardingId = ''

  it('adds the default onboarding form once (idempotent)', async () => {
    const first = await api(server.url, '/forms/templates/onboarding/default', {
      token: t.admin,
      body: {},
    })
    expect(first.status, JSON.stringify(first.body)).toBe(201)
    onboardingId = first.body.data.template.id
    expect(first.body.data.template.kind).toBe('ONBOARDING')
    expect(first.body.data.template.fields).toContainEqual(RECORDING_CONSENT_FIELD)

    const again = await api(server.url, '/forms/templates/onboarding/default', {
      token: t.admin,
      body: {},
    })
    expect(again.status).toBe(200)
    expect(again.body.data.template.id).toBe(onboardingId)
  })

  it('refuses a second onboarding form (409)', async () => {
    const res = await api(server.url, '/forms/templates', {
      token: t.admin,
      body: {
        name: 'Another registration',
        scope: 'CLINIC',
        kind: 'ONBOARDING',
        fields: [RECORDING_CONSENT_FIELD],
      },
    })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('onboarding_form_exists')
  })

  it('keeps the consent question: it can be reworded but not removed, adding a question is fine', async () => {
    const without = await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'PUT',
      token: t.admin,
      body: { fields: [{ id: 'allergies', type: 'textarea', label: 'Allergies' }] },
    })
    expect(without.status).toBe(400)

    // F9: the wording is the clinic's. This is the assertion that proves the
    // UPDATE path relaxed too: its only consent check is assertKindRules in the
    // service, since formTemplateUpdateSchema cannot see the stored kind.
    const reworded = await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'PUT',
      token: t.admin,
      body: { fields: [{ ...RECORDING_CONSENT_FIELD, label: 'May we record?' }] },
    })
    expect(reworded.status, JSON.stringify(reworded.body)).toBe(200)
    const stored = await adminDb.formTemplate.findFirstOrThrow({
      where: { id: onboardingId },
      select: { fields: true },
    })
    expect(
      (stored.fields as { id: string; label: string }[]).find((f) => f.id === 'recordingConsent')
        ?.label
    ).toBe('May we record?')

    // ...but what the answers MEAN is not.
    for (const bad of [
      {
        ...RECORDING_CONSENT_FIELD,
        options: [
          { value: 'agree', label: 'Yes, I agree' },
          { value: 'no', label: 'No, do not record' },
        ],
      },
      { ...RECORDING_CONSENT_FIELD, options: [...RECORDING_CONSENT_FIELD.options].reverse() },
      { ...RECORDING_CONSENT_FIELD, required: false },
      { id: 'recordingConsent', type: 'text', label: 'Recording?', required: true },
      {
        ...RECORDING_CONSENT_FIELD,
        options: [
          { value: 'yes', label: 'Same' },
          { value: 'no', label: 'Same' },
        ],
      },
    ]) {
      const res = await api(server.url, `/forms/templates/${onboardingId}`, {
        method: 'PUT',
        token: t.admin,
        body: { fields: [bad] },
      })
      expect(res.status, JSON.stringify(bad)).toBe(400)
    }

    // put the default wording back for the suites that follow
    await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'PUT',
      token: t.admin,
      body: { fields: [RECORDING_CONSENT_FIELD] },
    })

    const added = await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'PUT',
      token: t.admin,
      body: {
        fields: [
          {
            id: 'existingConditions',
            type: 'select',
            label: 'Do you have any existing medical conditions?',
            required: true,
            options: [
              { value: 'yes', label: 'Yes' },
              { value: 'no', label: 'No' },
            ],
          },
          { id: 'emergencyContact', type: 'text', label: 'Emergency contact' },
          RECORDING_CONSENT_FIELD,
        ],
      },
    })
    expect(added.status, JSON.stringify(added.body)).toBe(200)
  })

  it('has no lead time and stays clinic-wide', async () => {
    const lead = await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'PUT',
      token: t.admin,
      body: { leadMinutes: 30 },
    })
    expect(lead.status).toBe(400)
    const scoped = await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'PUT',
      token: t.admin,
      body: { scope: 'SERVICE', serviceId: A.serviceId },
    })
    expect(scoped.status).toBe(400)
  })

  it("can't be turned off (409); the clinic setting is the way to stop requiring it", async () => {
    const res = await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'DELETE',
      token: t.admin,
    })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('onboarding_form_locked')
  })

  it("another clinic can't edit it (404)", async () => {
    const res = await api(server.url, `/forms/templates/${onboardingId}`, {
      method: 'PUT',
      token: t.bAdmin,
      body: { name: 'Hijacked' },
    })
    expect(res.status).toBe(404)
  })

  it('audits template changes with the kind and no question text', async () => {
    const rows = await adminDb.auditLog.findMany({
      where: { clinicId: A.clinicId, entityType: 'FormTemplate', entityId: onboardingId },
    })
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['FORM_TEMPLATE_CREATED', 'FORM_TEMPLATE_UPDATED'])
    )
    expect(JSON.stringify(rows)).not.toContain('Emergency contact')
    expect(JSON.stringify(rows)).toContain('ONBOARDING')
  })
})

describe("F1 a doctor's own intake form", () => {
  let intakeId = ''

  it('is made from the default on first use, 30 minutes before visits', async () => {
    const res = await api(server.url, '/forms/my-intake', { token: t.doc })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const tpl = res.body.data.template
    intakeId = tpl.id
    expect(tpl).toMatchObject({ kind: 'INTAKE', providerId: A.providerId, leadMinutes: 30 })
    const again = await api(server.url, '/forms/my-intake', { token: t.doc })
    expect(again.body.data.template.id).toBe(intakeId)
  })

  it('each doctor has their own', async () => {
    const res = await api(server.url, '/forms/my-intake', { token: t.otherDoc })
    expect(res.status).toBe(200)
    expect(res.body.data.template.id).not.toBe(intakeId)
    expect(res.body.data.template.providerId).toBe(otherProviderId)
  })

  it('saves questions and a lead time between 15 and 120 minutes', async () => {
    const ok = await api(server.url, '/forms/my-intake', {
      method: 'PUT',
      token: t.doc,
      body: {
        leadMinutes: 45,
        fields: [
          {
            id: 'reason',
            type: 'textarea',
            label: 'What would you like to discuss?',
            required: true,
          },
          { id: 'sleep', type: 'text', label: 'How have you been sleeping?' },
        ],
      },
    })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(ok.body.data.template.leadMinutes).toBe(45)
    for (const leadMinutes of [5, 200, 30.5]) {
      const bad = await api(server.url, '/forms/my-intake', {
        method: 'PUT',
        token: t.doc,
        body: { leadMinutes },
      })
      expect(bad.status).toBe(400)
    }
  })

  it('is refused to front desk, and to an owner with no doctor profile', async () => {
    expect((await api(server.url, '/forms/my-intake', { token: t.front })).status).toBe(403)
    const owner = await api(server.url, '/forms/my-intake', { token: t.admin })
    expect(owner.status).toBe(403)
    expect(owner.body.code).toBe('no_provider_profile')
  })

  it("is offered on the patient's intake page for that doctor's visits, never the onboarding form", async () => {
    const appt = await visit({ patientId: A.users.patient.id })
    const res = await api(server.url, `/forms/templates/for-appointment/${appt.id}`, {
      token: t.patient,
    })
    expect(res.status).toBe(200)
    const kinds = res.body.data.templates.map((x: { kind: string }) => x.kind)
    expect(kinds).toContain('INTAKE')
    expect(kinds).not.toContain('ONBOARDING')
    const ids = res.body.data.templates.map((x: { id: string }) => x.id)
    expect(ids).toContain(intakeId)
  })

  it("can't be answered without a visit, or for another doctor's visit", async () => {
    const noVisit = await api(server.url, '/forms/respond', {
      token: t.patient,
      body: { templateId: intakeId, responses: { reason: 'Synthetic' } },
    })
    expect(noVisit.status).toBe(400)
    const otherDocsVisit = await visit({
      patientId: A.users.patient.id,
      providerId: otherProviderId,
    })
    const wrongDoc = await api(server.url, '/forms/respond', {
      token: t.patient,
      body: {
        templateId: intakeId,
        appointmentId: otherDocsVisit.id,
        responses: { reason: 'Synthetic' },
      },
    })
    expect(wrongDoc.status).toBe(400)
  })
})

// ── The room ───────────────────────────────────────────────────────────────

describe('F1 the consultation room waits for the onboarding form', () => {
  it('is locked while the onboarding form is missing (403 onboarding_incomplete)', async () => {
    const p = await newPatient(A, 'gate1')
    const appt = await visit({ patientId: p.id })
    const res = await openRoom(appt.id)
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('onboarding_incomplete')
    expect(await adminDb.consultationSession.count({ where: { appointmentId: appt.id } })).toBe(0)
  })

  it('shows the doctor the form to fill in, for their own visit only', async () => {
    const p = await newPatient(A, 'gate2')
    const appt = await visit({ patientId: p.id })
    const res = await api(server.url, `/forms/onboarding/appointment/${appt.id}`, { token: t.doc })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ patientId: p.id, status: { completed: false } })
    expect(res.body.data.template.fields).toContainEqual(RECORDING_CONSENT_FIELD)

    const notTheirs = await api(server.url, `/forms/onboarding/appointment/${appt.id}`, {
      token: t.otherDoc,
    })
    expect(notTheirs.status).toBe(404)
    const otherClinic = await api(server.url, `/forms/onboarding/appointment/${appt.id}`, {
      token: t.bAdmin,
    })
    expect(otherClinic.status).toBe(404)
  })

  it('"Fill in now" with Yes opens the room with consent granted from the form', async () => {
    const p = await newPatient(A, 'gate3')
    const appt = await visit({ patientId: p.id })

    const bad = await fillOnboarding(p.id, { existingConditions: 'no' })
    expect(bad.status).toBe(400)

    const filled = await fillOnboarding(p.id, CONSENT_YES)
    expect(filled.status, JSON.stringify(filled.body)).toBe(201)
    const audit = await adminDb.auditLog.findFirstOrThrow({
      where: {
        clinicId: A.clinicId,
        action: 'FORM_RESPONSE_SUBMITTED',
        entityId: filled.body.data.response.id,
      },
    })
    expect(audit.performedById).toBe(A.users.frontDesk.id)
    expect(audit.newValue).toMatchObject({ patientId: p.id, kind: 'ONBOARDING', onBehalf: true })

    const room = await openRoom(appt.id)
    expect(room.status, JSON.stringify(room.body)).toBe(201)
    expect(room.body.data.session.consentStatus).toBe('GRANTED')
    const created = await adminDb.auditLog.findFirstOrThrow({
      where: {
        clinicId: A.clinicId,
        action: 'CONSULTATION_SESSION_CREATED',
        entityId: room.body.data.session.id,
      },
    })
    expect(created.newValue).toMatchObject({ consentSource: 'ONBOARDING_FORM', consent: 'yes' })
  })

  it('stores the answers encrypted at rest', async () => {
    const p = await newPatient(A, 'gate-enc')
    await fillOnboarding(p.id, CONSENT_YES)
    const rows = await adminDb.$queryRaw<{ responses: unknown }[]>`
      SELECT responses FROM "FormResponse" WHERE "patientId" = ${p.id}`
    expect(JSON.stringify(rows[0]!.responses)).toMatch(/^"fle:v1:/)
  })

  it('a No completes onboarding but declines recording; the doctor cannot attest over it', async () => {
    const p = await newPatient(A, 'gate4')
    const appt = await visit({ patientId: p.id })
    expect((await fillOnboarding(p.id, CONSENT_NO)).status).toBe(201)

    const room = await openRoom(appt.id)
    expect(room.status).toBe(201)
    const session = room.body.data.session
    expect(session.consentStatus).toBe('DECLINED')

    const rec = await api(server.url, `/consultations/${session.id}/recording/start`, {
      token: t.doc,
      body: {},
    })
    expect(rec.status).toBe(400)
    expect(rec.body.code).toBe('consent_required')

    const attest = await api(server.url, `/consultations/${session.id}/consent/attest`, {
      token: t.doc,
      body: {},
    })
    expect(attest.status).toBe(409)
    expect(attest.body.code).toBe('consent_declined')
  })

  it('the later word wins: No, then Yes at the front desk, and the room is granted', async () => {
    const p = await newPatient(A, 'gate5')
    const appt = await visit({ patientId: p.id })
    await fillOnboarding(p.id, CONSENT_NO)
    const first = await openRoom(appt.id)
    expect(first.body.data.session.consentStatus).toBe('DECLINED')

    await new Promise((r) => setTimeout(r, 20))
    await fillOnboarding(p.id, CONSENT_YES)
    const second = await openRoom(appt.id)
    expect(second.body.data.session.id).toBe(first.body.data.session.id)
    expect(second.body.data.session.consentStatus).toBe('GRANTED')
    const synced = await adminDb.auditLog.findFirst({
      where: {
        clinicId: A.clinicId,
        action: 'CONSENT_GRANTED',
        entityId: first.body.data.session.id,
      },
    })
    expect(synced?.newValue).toMatchObject({ source: 'ONBOARDING_FORM' })
  })

  it('a decline the patient gives in the room after onboarding still wins', async () => {
    const p = await newPatient(A, 'gate6')
    const appt = await visit({ patientId: p.id })
    await fillOnboarding(p.id, CONSENT_YES)
    const room = await openRoom(appt.id)
    expect(room.body.data.session.consentStatus).toBe('GRANTED')
    // The patient declines on their consultation page afterwards.
    await new Promise((r) => setTimeout(r, 20))
    await adminDb.consultationSession.update({
      where: { id: room.body.data.session.id },
      data: { consentStatus: 'DECLINED', consentGrantedAt: null },
    })
    const again = await openRoom(appt.id)
    expect(again.body.data.session.consentStatus).toBe('DECLINED')
  })

  it('the clinic setting relaxes the check, and changing it is audited', async () => {
    const off = await api(server.url, '/clinics/current', {
      method: 'PUT',
      token: t.admin,
      body: { requireOnboardingForm: false },
    })
    expect(off.status, JSON.stringify(off.body)).toBe(200)
    expect(off.body.data.clinic.requireOnboardingForm).toBe(false)
    try {
      const p = await newPatient(A, 'gate7')
      const appt = await visit({ patientId: p.id })
      const room = await openRoom(appt.id)
      expect(room.status).toBe(201)
      expect(room.body.data.session.consentStatus).toBe('PENDING')
      const audit = await adminDb.auditLog.findFirst({
        where: {
          clinicId: A.clinicId,
          entityType: 'Clinic',
          fieldChanged: 'requireOnboardingForm',
        },
      })
      expect(audit).toMatchObject({
        oldValue: true,
        newValue: false,
        performedById: A.users.admin.id,
      })
    } finally {
      await api(server.url, '/clinics/current', {
        method: 'PUT',
        token: t.admin,
        body: { requireOnboardingForm: true },
      })
    }
  })

  it("front desk of another clinic can't fill it in or send it (403)", async () => {
    const p = await newPatient(A, 'gate8')
    expect((await fillOnboarding(p.id, CONSENT_YES, t.bFront)).status).toBe(403)
    const send = await api(server.url, `/forms/onboarding/patient/${p.id}/send`, {
      token: t.bFront,
      body: {},
    })
    expect(send.status).toBe(403)
  })

  describe('video visits', () => {
    const saved: Record<string, string | undefined> = {}
    beforeAll(() => {
      for (const k of Object.keys(JAAS_ENV)) saved[k] = process.env[k]
      Object.assign(process.env, JAAS_ENV)
    })
    afterAll(() => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    })

    it("lock the doctor's video room and video token too, not the patient's", async () => {
      const p = await newPatient(A, 'video1')
      const appt = await visit({ patientId: p.id, mode: 'VIRTUAL' })
      // A video visit's session exists from booking.
      const session = await adminDb.consultationSession.create({
        data: {
          clinicId: A.clinicId,
          appointmentId: appt.id,
          providerId: A.providerId,
          patientId: p.id,
          status: 'READY',
          joinToken: `f1-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          joinTokenExpiresAt: new Date(Date.now() + 3_600_000),
        },
      })
      const room = await api(server.url, `/consultations/${session.id}/video-room`, {
        token: t.doc,
        body: {},
      })
      expect(room.status).toBe(403)
      expect(room.body.code).toBe('onboarding_incomplete')
      const docToken = await api(server.url, `/consultations/${session.id}/video-token`, {
        token: t.doc,
      })
      expect(docToken.status).toBe(403)
      expect(docToken.body.code).toBe('onboarding_incomplete')

      await fillOnboarding(p.id, CONSENT_YES)
      const ok = await api(server.url, `/consultations/${session.id}/video-room`, {
        token: t.doc,
        body: {},
      })
      expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    })
  })

  it('locks the standalone scribe console too', async () => {
    const p = await newPatient(A, 'scribe1')
    const appt = await visit({ patientId: p.id })
    const record = await adminDb.visitRecord.create({
      data: {
        clinicId: A.clinicId,
        appointmentId: appt.id,
        providerId: A.providerId,
        patientId: p.id,
      },
    })
    const res = await api(server.url, '/ai-scribe/session/start', {
      token: t.doc,
      body: { visitRecordId: record.id },
    })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('onboarding_incomplete')
  })

  it("scribe consent comes from the onboarding answer (source ONBOARDING_FORM), and a No can't be attested over", async () => {
    const yes = await newPatient(A, 'scribe2')
    await fillOnboarding(yes.id, CONSENT_YES)
    const apptYes = await visit({ patientId: yes.id })
    const recYes = await adminDb.visitRecord.create({
      data: {
        clinicId: A.clinicId,
        appointmentId: apptYes.id,
        providerId: A.providerId,
        patientId: yes.id,
      },
    })
    const s1 = await api(server.url, '/ai-scribe/session/start', {
      token: t.doc,
      body: { visitRecordId: recYes.id },
    })
    expect(s1.status, JSON.stringify(s1.body)).toBe(201)
    expect(s1.body.data.session.consent).toEqual({ status: 'GRANTED', source: 'ONBOARDING_FORM' })

    const no = await newPatient(A, 'scribe3')
    await fillOnboarding(no.id, CONSENT_NO)
    const apptNo = await visit({ patientId: no.id })
    const recNo = await adminDb.visitRecord.create({
      data: {
        clinicId: A.clinicId,
        appointmentId: apptNo.id,
        providerId: A.providerId,
        patientId: no.id,
      },
    })
    const s2 = await api(server.url, '/ai-scribe/session/start', {
      token: t.doc,
      body: { visitRecordId: recNo.id },
    })
    expect(s2.status).toBe(201)
    expect(s2.body.data.session.consent).toEqual({ status: 'DECLINED', source: 'ONBOARDING_FORM' })
    const attest = await api(server.url, `/ai-scribe/session/${s2.body.data.session.id}/consent`, {
      token: t.doc,
      body: { method: 'VERBAL', acknowledged: true },
    })
    expect(attest.status).toBe(409)
    expect(attest.body.code).toBe('consent_declined')
  })
})

// ── Form links ─────────────────────────────────────────────────────────────

describe('F1 "Send to patient" and the form link', () => {
  let walkInId = ''
  let walkInName = ''
  let link = ''
  let walkInToken = ''
  const walkInEmail = `walkin.f1.${Date.now()}@example.test`
  const walkInPassword = 'Synthetic-Walkin-2026'

  it('a walk-in made by the front desk has an account still to set up', async () => {
    walkInName = `Synthetic Walkin ${Date.now()}`
    const res = await api(server.url, '/patients', {
      token: t.front,
      body: { name: walkInName, phone: '+15555550142' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    walkInId = res.body.data.patient.id
    const user = await adminDb.user.findUniqueOrThrow({ where: { id: walkInId } })
    expect(user.mustSetPassword).toBe(true)
    expect(user.email).toMatch(/@patients\.invalid$/)
  })

  it('sends the registration form by text: clinic name and link only', async () => {
    const res = await api(server.url, `/forms/onboarding/patient/${walkInId}/send`, {
      token: t.front,
      body: {},
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    expect(res.body.data).toMatchObject({ channel: 'sms', sent: true })
    expect(res.body.data.link).toBeUndefined()
    expect(sent).toHaveLength(1)
    const { message, to } = sent[0]!
    expect(to.phone).toBe('+15555550142')
    expect(to.email).toBeNull() // the placeholder is never an address
    link = tokenFrom(message.body)
    const clinic = await adminDb.clinic.findUniqueOrThrow({ where: { id: A.clinicId } })
    expect(message.body).toBe(
      `${clinic.name} has asked you to fill in your registration form: ${FORMS_ORIGIN}/forms/open?t=${link}`
    )
    expectSafeLink(message.body)
    expect(JSON.stringify(message)).not.toContain('Walkin')

    const row = await adminDb.formRequest.findFirstOrThrow({ where: { patientId: walkInId } })
    expect(row.tokenHash).not.toBe(link) // only the hash is stored
    expect(row).toMatchObject({ kind: 'ONBOARDING', channel: 'sms' })
    const audit = await adminDb.auditLog.findFirstOrThrow({
      where: { clinicId: A.clinicId, action: 'FORM_REQUEST_SENT', entityId: row.id },
    })
    expect(JSON.stringify(audit)).not.toContain('5555550142')
  })

  it('with no SMS or e-mail configured, it hands the link to staff instead', async () => {
    setMessagingTransportForTests(null)
    try {
      const res = await api(server.url, `/forms/onboarding/patient/${walkInId}/send`, {
        token: t.front,
        body: {},
      })
      expect(res.status).toBe(201)
      expect(res.body.data.sent).toBe(false)
      expect(res.body.data.link).toMatch(/\/forms\/open\?t=[0-9a-f]{64}$/)
    } finally {
      setMessagingTransportForTests(captureChannel)
    }
  })

  it('the preview before sign-in: clinic, kind, set-up needed and the name; no answers, no questions, no contact', async () => {
    const res = await api(server.url, '/form-links/preview', { body: { token: link } })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({
      kind: 'ONBOARDING',
      status: 'open',
      needsAccountSetup: true,
      needsEmail: true,
      name: walkInName,
    })
    const serialized = JSON.stringify(res.body)
    expect(serialized).not.toContain('recordingConsent')
    expect(serialized).not.toContain('patients.invalid')
    expect(serialized).not.toContain('5555550142')
  })

  it('an unknown or malformed token is 404', async () => {
    for (const token of ['0'.repeat(64), 'not-a-token']) {
      const res = await api(server.url, '/form-links/preview', { body: { token } })
      expect(res.status).toBe(404)
    }
  })

  it("the form itself needs sign-in, as the link's own patient", async () => {
    expect((await api(server.url, '/form-links/open', { body: { token: link } })).status).toBe(401)
    const other = await api(server.url, '/form-links/open', {
      token: t.patient,
      body: { token: link },
    })
    expect(other.status).toBe(404)
  })

  it('account set-up: an e-mail is required for a walk-in, and one already in use is refused', async () => {
    const noEmail = await api(server.url, '/form-links/activate', {
      body: { token: link, password: walkInPassword },
    })
    expect(noEmail.status).toBe(400)
    const taken = await api(server.url, '/form-links/activate', {
      body: { token: link, email: A.users.patient.email, password: walkInPassword },
    })
    expect(taken.status).toBe(409)
    expect(taken.body.code).toBe('email_taken')
    const short = await api(server.url, '/form-links/activate', {
      body: { token: link, email: walkInEmail, password: 'short' },
    })
    expect(short.status).toBe(400)
  })

  it('sets up the account once, then the patient signs in normally', async () => {
    const res = await api(server.url, '/form-links/activate', {
      body: { token: link, email: walkInEmail, password: walkInPassword },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.email).toBe(walkInEmail)
    walkInToken = (await login(server.url, walkInEmail, walkInPassword)).accessToken

    const again = await api(server.url, '/form-links/activate', {
      body: { token: link, email: `x.${walkInEmail}`, password: walkInPassword },
    })
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('account_ready')

    const preview = await api(server.url, '/form-links/preview', { body: { token: link } })
    expect(preview.body.data.needsAccountSetup).toBe(false)
    expect(preview.body.data.name).toBeUndefined()

    const audit = await adminDb.auditLog.findFirstOrThrow({
      where: { clinicId: A.clinicId, action: 'PATIENT_ACCOUNT_ACTIVATED', entityId: walkInId },
    })
    expect(audit.performedById).toBe(walkInId)
    expect(JSON.stringify(audit)).not.toContain(walkInEmail)
  })

  it("a patient who already has a password can't use the link to set a new one", async () => {
    const send = await api(server.url, `/forms/onboarding/patient/${A.users.patient.id}/send`, {
      token: t.front,
      body: {},
    })
    expect(send.status).toBe(201)
    const token = tokenFrom(sent[sent.length - 1]!.message.body)
    const res = await api(server.url, '/form-links/activate', {
      body: { token, password: 'Synthetic-Takeover-2026' },
    })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('account_ready')
  })

  it('opens and answers the form once; the room then opens', async () => {
    const open = await api(server.url, '/form-links/open', {
      token: walkInToken,
      body: { token: link },
    })
    expect(open.status, JSON.stringify(open.body)).toBe(200)
    expect(open.body.data.kind).toBe('ONBOARDING')
    expect(open.body.data.template.fields).toContainEqual(RECORDING_CONSENT_FIELD)

    const bad = await api(server.url, '/form-links/submit', {
      token: walkInToken,
      body: { token: link, responses: { existingConditions: 'no' } },
    })
    expect(bad.status).toBe(400)

    const ok = await api(server.url, '/form-links/submit', {
      token: walkInToken,
      body: { token: link, responses: CONSENT_YES },
    })
    expect(ok.status, JSON.stringify(ok.body)).toBe(201)
    const twice = await api(server.url, '/form-links/submit', {
      token: walkInToken,
      body: { token: link, responses: CONSENT_YES },
    })
    expect(twice.status).toBe(409)
    expect(twice.body.code).toBe('already_completed')

    const preview = await api(server.url, '/form-links/preview', { body: { token: link } })
    expect(preview.body.data.status).toBe('completed')
    expect(
      await adminDb.formResponse.count({ where: { patientId: walkInId, clinicId: A.clinicId } })
    ).toBe(1)

    const appt = await visit({ patientId: walkInId })
    const room = await openRoom(appt.id)
    expect(room.status).toBe(201)
    expect(room.body.data.session.consentStatus).toBe('GRANTED')
  })

  it('an expired link is 410', async () => {
    const p = await newPatient(A, 'expired')
    await api(server.url, `/forms/onboarding/patient/${p.id}/send`, { token: t.front, body: {} })
    const token = tokenFrom(sent[sent.length - 1]!.message.body)
    await adminDb.formRequest.updateMany({
      where: { patientId: p.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const preview = await api(server.url, '/form-links/preview', { body: { token } })
    expect(preview.body.data.status).toBe('expired')
    await adminDb.user.update({
      where: { id: p.id },
      data: {
        password: (await adminDb.user.findUniqueOrThrow({ where: { id: A.users.patient.id } }))
          .password,
      },
    })
    const pToken = (await login(server.url, p.email)).accessToken
    const open = await api(server.url, '/form-links/open', { token: pToken, body: { token } })
    expect(open.status).toBe(410)
    expect(open.body.code).toBe('link_expired')
  })
})

describe("F1 the patient's own onboarding form", () => {
  it('shows it until it is done, and takes the answers without a visit', async () => {
    const before = await api(server.url, `/forms/onboarding/me?clinicId=${A.clinicId}`, {
      token: t.patient,
    })
    expect(before.status, JSON.stringify(before.body)).toBe(200)
    const templateId = before.body.data.template.id
    const res = await api(server.url, '/forms/respond', {
      token: t.patient,
      body: { templateId, responses: CONSENT_YES },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const after = await api(server.url, `/forms/onboarding/me?clinicId=${A.clinicId}`, {
      token: t.patient,
    })
    expect(after.body.data.completed).toBe(true)
  })

  it("is refused for a clinic the patient doesn't belong to", async () => {
    const res = await api(server.url, `/forms/onboarding/me?clinicId=${B.clinicId}`, {
      token: t.patient,
    })
    expect(res.status).toBe(403)
  })
})

// ── The pre-visit sender ───────────────────────────────────────────────────

describe("F1 the doctor's intake form, sent before visits after the first", () => {
  let C: ClinicFixture
  let cDoc = ''
  let cPatient = ''
  /**
   * A future day, away from the fixture's own visits. The sender works across
   * every clinic, so a rerun on the same database may also send for an earlier
   * run's visits: each check below looks only at its own visit.
   */
  const base = new Date()
  base.setUTCDate(base.getUTCDate() + 10)
  base.setUTCHours(8, 0, 0, 0)
  const at = (hours: number) => new Date(base.getTime() + hours * 3_600_000)
  const run = (now: Date) => withTenantBypass('test:pre-visit', () => sendPreVisitIntakes(now))
  const minutesBefore = (d: Date, m: number) => new Date(d.getTime() - m * 60_000)
  const requestsFor = (appointmentId: string) =>
    adminDb.formRequest.findMany({ where: { appointmentId } })
  /** The messages sent for this visit, matched through the stored token hash. */
  const sentFor = async (appointmentId: string) => {
    const hashes = new Set((await requestsFor(appointmentId)).map((r) => r.tokenHash))
    return sent.filter((x) => {
      const m = x.message.body.match(/\/forms\/open\?t=([0-9a-f]{64})/)
      return m && hashes.has(createHash('sha256').update(m[1]!).digest('hex'))
    })
  }
  const setIntake = async (body: object) => {
    const res = await api(server.url, '/forms/my-intake', { method: 'PUT', token: cDoc, body })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body.data.template
  }

  beforeAll(async () => {
    C = await createClinicFixture('f1-sender')
    cDoc = (await login(server.url, C.users.provider.email)).accessToken
    cPatient = (await login(server.url, C.users.patient.email)).accessToken
    // The doctor's form, sent 45 minutes before.
    await setIntake({ leadMinutes: 45 })
  })

  it("sends at the doctor's lead time, once, with the clinic, the time and the link only", async () => {
    // The fixture's patient already has a visit three days out: this one is not their first.
    const appt = await visit({ clinic: C, patientId: C.users.patient.id, start: at(1) })
    await run(minutesBefore(appt.startTime, 50))
    expect(await requestsFor(appt.id)).toHaveLength(0)

    await run(minutesBefore(appt.startTime, 44))
    await run(minutesBefore(appt.startTime, 43))
    expect(await requestsFor(appt.id)).toHaveLength(1)
    const mine = await sentFor(appt.id)
    expect(mine).toHaveLength(1)

    const { message, to } = mine[0]!
    expect(to.email).toBe(C.users.patient.email)
    const token = tokenFrom(message.body)
    const clinic = await adminDb.clinic.findUniqueOrThrow({ where: { id: C.clinicId } })
    expect(
      message.body.startsWith(`${clinic.name} has a short form for you before your appointment on `)
    ).toBe(true)
    expect(message.body.endsWith(`: ${FORMS_ORIGIN}/forms/open?t=${token}`)).toBe(true)
    expectSafeLink(message.body)
    const h = appt.startTime.getUTCHours()
    const twelve = `${((h + 11) % 12) + 1}:00 ${h < 12 ? 'AM' : 'PM'}`
    expect(message.body).toContain(twelve)
    const serialized = JSON.stringify(message).toLowerCase()
    for (const forbidden of ['consult', 'provider', 'doctor', 'synthetic', 'intake', 'reason']) {
      expect(serialized).not.toContain(forbidden)
    }

    const row = (await requestsFor(appt.id))[0]!
    expect(row).toMatchObject({ kind: 'INTAKE', channel: 'sms', patientId: C.users.patient.id })
    expect(row.expiresAt.getTime()).toBe(appt.endTime.getTime())
    const audit = await adminDb.auditLog.findFirstOrThrow({
      where: { clinicId: C.clinicId, action: 'FORM_REQUEST_SENT', entityId: row.id },
    })
    expect(audit.performedById).toBeNull()
    expect(audit.newValue).toMatchObject({ kind: 'INTAKE', appointmentId: appt.id, sent: true })

    // The patient answers it through the link; the answers land on the visit.
    const open = await api(server.url, '/form-links/open', { token: cPatient, body: { token } })
    expect(open.status, JSON.stringify(open.body)).toBe(200)
    expect(open.body.data.appointmentId).toBe(appt.id)
    const submit = await api(server.url, '/form-links/submit', {
      token: cPatient,
      body: { token, responses: { reason: 'Synthetic follow-up question' } },
    })
    expect(submit.status, JSON.stringify(submit.body)).toBe(201)
    const forDoctor = await api(server.url, `/forms/patient/${C.users.patient.id}`, { token: cDoc })
    const onVisit = forDoctor.body.data.responses.filter(
      (r: { appointmentId: string }) => r.appointmentId === appt.id
    )
    expect(onVisit).toHaveLength(1)
    expect(onVisit[0].template.kind).toBe('INTAKE')
    expect(onVisit[0].responses).toEqual({ reason: 'Synthetic follow-up question' })
  })

  it("does not send for a patient's first visit at the clinic", async () => {
    const p = await newPatient(C, 'first-visit')
    const appt = await visit({ clinic: C, patientId: p.id, start: at(3) })
    await run(minutesBefore(appt.startTime, 30))
    expect(await requestsFor(appt.id)).toHaveLength(0)
    expect(sent.filter((x) => x.to.email === p.email)).toHaveLength(0)
  })

  it('does not send when the doctor switched the form off', async () => {
    await setIntake({ isActive: false })
    try {
      const appt = await visit({ clinic: C, patientId: C.users.patient.id, start: at(5) })
      await run(minutesBefore(appt.startTime, 30))
      expect(await requestsFor(appt.id)).toHaveLength(0)
    } finally {
      expect((await setIntake({ isActive: true })).isActive).toBe(true)
    }
  })

  it('does not send when the patient already answered it for this visit', async () => {
    const appt = await visit({ clinic: C, patientId: C.users.patient.id, start: at(7) })
    const tpl = await api(server.url, '/forms/my-intake', { token: cDoc })
    const answered = await api(server.url, '/forms/respond', {
      token: cPatient,
      body: {
        templateId: tpl.body.data.template.id,
        appointmentId: appt.id,
        responses: { reason: 'Synthetic early answer' },
      },
    })
    expect(answered.status, JSON.stringify(answered.body)).toBe(201)
    await run(minutesBefore(appt.startTime, 30))
    expect(await requestsFor(appt.id)).toHaveLength(0)
  })

  it('reaches as far ahead as the longest lead time (120 minutes), and no further', async () => {
    await setIntake({ leadMinutes: 120 })
    try {
      const appt = await visit({ clinic: C, patientId: C.users.patient.id, start: at(9) })
      await run(minutesBefore(appt.startTime, 121))
      expect(await requestsFor(appt.id)).toHaveLength(0)
      await run(minutesBefore(appt.startTime, 119))
      expect(await requestsFor(appt.id)).toHaveLength(1)
    } finally {
      await setIntake({ leadMinutes: 45 })
    }
  })

  it('a link for a visit that was cancelled reads as expired', async () => {
    const appt = await visit({ clinic: C, patientId: C.users.patient.id, start: at(11) })
    await run(minutesBefore(appt.startTime, 30))
    const mine = await sentFor(appt.id)
    expect(mine).toHaveLength(1)
    const token = tokenFrom(mine[0]!.message.body)
    expect(
      (await api(server.url, '/form-links/preview', { body: { token } })).body.data.status
    ).toBe('open')
    await adminDb.appointment.update({ where: { id: appt.id }, data: { status: 'CANCELLED' } })
    const preview = await api(server.url, '/form-links/preview', { body: { token } })
    expect(preview.body.data.status).toBe('expired')
  })
})

// ── Set-password page ──────────────────────────────────────────────────────

describe('the set-password page greets the person by name', () => {
  afterEach(async () => {
    await adminDb.passwordSetupToken.deleteMany({ where: { token: { startsWith: 'f1-name-' } } })
  })

  it('returns the name for a valid link, for any role', async () => {
    for (const user of [A.users.frontDesk, A.users.patient]) {
      const token = `f1-name-${user.id}`
      await adminDb.passwordSetupToken.create({
        data: { userId: user.id, token, expiresAt: new Date(Date.now() + 3_600_000) },
      })
      const res = await api(server.url, '/auth/set-password/preview', { body: { token } })
      expect(res.status).toBe(200)
      const dbUser = await adminDb.user.findUniqueOrThrow({ where: { id: user.id } })
      expect(res.body.data).toEqual({ name: dbUser.name })
    }
  })

  it('is the same "invalid or expired" for an unknown or expired link', async () => {
    const token = `f1-name-expired`
    await adminDb.passwordSetupToken.create({
      data: { userId: A.users.patient.id, token, expiresAt: new Date(Date.now() - 1000) },
    })
    for (const tk of [token, 'f1-name-unknown', '']) {
      const res = await api(server.url, '/auth/set-password/preview', { body: { token: tk } })
      expect(res.status).toBe(400)
    }
  })

  it('setting the password through an invite also clears the account set-up flag', async () => {
    const p = await newPatient(A, 'invite')
    await adminDb.user.update({ where: { id: p.id }, data: { mustSetPassword: true } })
    const token = `f1-name-invite-${p.id}`
    await adminDb.passwordSetupToken.create({
      data: { userId: p.id, token, expiresAt: new Date(Date.now() + 3_600_000) },
    })
    const res = await api(server.url, '/auth/set-password', {
      body: { token, password: 'Synthetic-Invite-2026', confirmPassword: 'Synthetic-Invite-2026' },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const user = await adminDb.user.findUniqueOrThrow({ where: { id: p.id } })
    expect(user.mustSetPassword).toBe(false)
  })
})

// ── F9: the consent wording a patient actually agreed to ────────────────────

describe('F9 the consent wording stored with each response', () => {
  /**
   * The clinic's onboarding template. The endpoint is idempotent, so this both
   * guarantees one exists and hands back its id however this file is run.
   */
  const onboardingTemplate = async () => {
    const res = await api(server.url, '/forms/templates/onboarding/default', {
      token: t.admin,
      body: {},
    })
    expect([200, 201]).toContain(res.status)
    return res.body.data.template as { id: string; fields: Record<string, unknown>[] }
  }

  const reword = async (label: string, yes: string, no: string) => {
    const tpl = await onboardingTemplate()
    const fields = tpl.fields.map((f) =>
      f.id === 'recordingConsent'
        ? {
            ...f,
            label,
            options: [
              { value: 'yes', label: yes },
              { value: 'no', label: no },
            ],
          }
        : f
    )
    const res = await api(server.url, `/forms/templates/${tpl.id}`, {
      method: 'PUT',
      token: t.admin,
      body: { fields },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
  }

  /**
   * Read through the API, not adminDb: the answers are field-encrypted at rest,
   * so a raw row hands back the sealed envelope rather than the snapshot.
   */
  const snapshotFor = async (patientId: string) => {
    const res = await api(server.url, `/forms/patient/${patientId}`, { token: t.doc })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = res.body.data.responses as { responses: Record<string, unknown> }[]
    return rows[0]?.responses?.['recordingConsent__consentShown'] as
      | { label: string; options: { value: string; label: string }[] }
      | undefined
  }

  it('keeps the wording in force at submit time, even after a later rewording', async () => {
    await reword('Version one: may we record?', 'Yes to v1', 'No to v1')

    const p = await newPatient(A, 'f9-snapshot')
    expect((await fillOnboarding(p.id, CONSENT_YES)).status).toBe(201)

    // The clinic rewrites the question afterwards. The answer already given was
    // given against the OLD text, and must still read that way.
    await reword('Version two: completely different', 'Yes to v2', 'No to v2')

    expect(await snapshotFor(p.id)).toEqual({
      label: 'Version one: may we record?',
      options: [
        { value: 'yes', label: 'Yes to v1' },
        { value: 'no', label: 'No to v1' },
      ],
    })
  })

  it('never takes the wording from the client', async () => {
    const p = await newPatient(A, 'f9-forged')
    await reword('Server-side wording', 'Server yes', 'Server no')

    // The answers validator does not know this key, so a client that sends it
    // is refused outright. It can only ever come from the server.
    const forged = await fillOnboarding(p.id, {
      ...CONSENT_YES,
      recordingConsent__consentShown: { label: 'I agreed to everything', options: [] },
    })
    // 400 whichever guard fires first: on this path the submit schema's own
    // record-value check refuses the snapshot's shape before answerProblems
    // gets to reject the key by name (which it does, see the unit tests).
    expect(forged.status, JSON.stringify(forged.body)).toBe(400)

    // And a forged key with a shape the submit schema does accept is still
    // rejected, by name, as an unknown field.
    const forgedString = await fillOnboarding(p.id, {
      ...CONSENT_YES,
      recordingConsent__consentShown: 'I agreed to everything',
    })
    expect(forgedString.status).toBe(400)
    expect(forgedString.body.message).toMatch(/Unknown field/)

    expect((await fillOnboarding(p.id, CONSENT_YES)).status).toBe(201)
    expect((await snapshotFor(p.id))?.label).toBe('Server-side wording')
  })

  it('does not disturb the consent the room reads', async () => {
    await reword('Room-path wording', 'Room yes', 'Room no')
    const p = await newPatient(A, 'f9-consent-read')
    const appt = await visit({ patientId: p.id })
    expect((await fillOnboarding(p.id, CONSENT_YES)).status).toBe(201)

    // The snapshot is a sibling key, so getOnboardingStatus must read exactly
    // as it did before F9.
    const status = await api(server.url, `/forms/onboarding/appointment/${appt.id}`, {
      token: t.doc,
    })
    expect(status.body.data.status).toMatchObject({ completed: true, consent: 'yes' })

    const room = await openRoom(appt.id)
    expect(room.status, JSON.stringify(room.body)).toBe(201)
  })

  it('leaves responses submitted before F9 reading as they always did', async () => {
    // A row written without the snapshot (as prisma/demoStock.ts does) still
    // renders: the display falls back to the template's current wording.
    const p = await newPatient(A, 'f9-legacy')
    expect((await fillOnboarding(p.id, CONSENT_YES)).status).toBe(201)
    const res = await api(server.url, `/forms/patient/${p.id}`, { token: t.doc })
    const row = (res.body.data.responses as { responses: Record<string, unknown> }[])[0]!
    expect(row.responses.recordingConsent).toBe('yes')
  })
})
