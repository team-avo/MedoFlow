/**
 * F2: the follow-up a consultation agreed, from the scribe's words through a
 * held slot to a booked appointment and a message to the patient.
 *
 * The things this has to prove, in order:
 *  - a drafted note carries a proposal with a slot really held on the
 *    doctor's calendar (the slot stops being offered);
 *  - the hold lasts to the end of the clinic day, not the three minutes a
 *    patient gets mid-booking;
 *  - approving with the confirmation books it, and the slot is then gone;
 *  - approving WITHOUT the confirmation books nothing;
 *  - removing the line gives the slot back;
 *  - the booked appointment is labelled FOLLOW_UP and points at the visit it
 *    came out of (F18/F10);
 *  - a booking that fails leaves the note approved and the proposal retryable;
 *  - the message to the patient carries clinic, time and link only.
 */
import crypto from 'crypto'
import { Prisma } from '@prisma/client'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'
import {
  runScribeJob,
  setAiScribeQueueForTests,
  type AiScribeJobData,
} from '../../queues/aiScribeQueue'
import { withTenantBypass } from '../../config/tenantContext'
import { mockScribeControl } from '../../services/ai/mock'
import {
  clearRecordedMessages,
  setMessagingTransportForTests,
  type MessageChannel,
  type OutboundMessage,
} from '../../services/messaging'

let server: TestServer
let fx: ClinicFixture
let docToken = ''
const sessionsCreated: string[] = []

/** Every message the app tried to send, through an in-memory transport. */
const sent: OutboundMessage[] = []
const captureChannel: MessageChannel = {
  id: 'sms',
  isConfigured: () => true,
  canReach: () => true,
  send: async (_recipient, message) => {
    sent.push(message)
    return { channel: 'sms', reference: 'SMtest' }
  },
}

let hours = 0
/** A finished visit with an open visit record, each later than the last. */
async function newVisit() {
  hours += 1
  const start = new Date(Date.now() - (30 * 24 - hours * 2) * 3_600_000)
  start.setUTCMinutes(0, 0, 0)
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
      status: 'COMPLETED',
      aiScribeConsentGrantedAt: new Date(),
    },
  })
  const visit = await adminDb.visitRecord.create({
    data: {
      clinicId: fx.clinicId,
      appointmentId: appt.id,
      providerId: fx.providerId,
      patientId: fx.users.patient.id,
    },
  })
  return { appointmentId: appt.id, visitRecordId: visit.id, visitStart: start }
}

/** Record, transcribe and draft a session, as the worker would. */
async function draftedSession() {
  const visit = await newVisit()
  const started = await api(server.url, '/ai-scribe/session/start', {
    token: docToken,
    body: { visitRecordId: visit.visitRecordId },
  })
  expect(started.status, JSON.stringify(started.body)).toBe(201)
  const sessionId = started.body.data.session.id as string
  sessionsCreated.push(sessionId)

  // Consent, then audio, then one worker pass.
  await adminDb.aIScribeSession.update({
    where: { id: sessionId },
    data: { transcript: 'Provider: Let us recheck in six weeks.' },
  })
  await withTenantBypass('test-worker', () =>
    runScribeJob({
      data: { sessionId, clinicId: fx.clinicId } as AiScribeJobData,
      attemptsMade: 0,
      opts: { attempts: 3 },
      updateProgress: () => Promise.resolve(),
    })
  )
  return { ...visit, sessionId }
}

const proposalFor = (sessionId: string) =>
  adminDb.followUpProposal.findFirstOrThrow({ where: { aiScribeSessionId: sessionId } })

const slotOffered = async (startTime: Date) => {
  const qs = `serviceId=${fx.serviceId}&providerId=${fx.providerId}&locationId=${fx.locationId}&date=${startTime.toISOString().slice(0, 10)}`
  const res = await api(server.url, `/appointments/availability?${qs}`, { token: docToken })
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return (res.body.data.slots as { start: string }[]).some(
    (s) => new Date(s.start).getTime() === startTime.getTime()
  )
}

const approve = (sessionId: string, body: Record<string, unknown>) =>
  api(server.url, `/ai-scribe/session/${sessionId}/approve`, { token: docToken, body })

beforeAll(async () => {
  setAiScribeQueueForTests({ add: (() => Promise.resolve({ id: 'job' })) as never })
  setMessagingTransportForTests(captureChannel)
  server = await startServer()
  fx = await createClinicFixture('followup')
  docToken = (await login(server.url, fx.users.provider.email)).accessToken
})

afterEach(() => {
  mockScribeControl.reset()
  sent.length = 0
  clearRecordedMessages()
})

afterAll(async () => {
  setAiScribeQueueForTests(null)
  setMessagingTransportForTests(null)
  await server?.close()
})

describe('the proposal the scribe produces', () => {
  it('holds a real slot, and that slot stops being offered', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)

    expect(proposal.status).toBe('PENDING')
    expect(proposal.intervalDays).toBe(42)
    expect(proposal.slotHoldId).not.toBeNull()
    expect(proposal.lastError).toBeNull()

    // What was said is transcript text, so it is sealed at rest and only the
    // app's own client can read it back.
    expect(proposal.rawText).toMatch(/^fle:v1:/)
    const read = await api(server.url, `/follow-ups/sessions/${sessionId}/proposal`, {
      token: docToken,
    })
    expect(read.status, JSON.stringify(read.body)).toBe(200)
    expect(read.body.data.proposal.rawText).toBe('Let us recheck in six weeks.')

    expect(await slotOffered(proposal.proposedStart)).toBe(false)
  })

  it('holds it until the end of the clinic day, not for three minutes', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)
    const hold = await adminDb.slotHold.findFirstOrThrow({
      where: { id: proposal.slotHoldId! },
    })
    // Three minutes would be ~180_000 ms. Measured from now, not from the
    // visit: a note written the next morning must still get a usable hold.
    expect(hold.expiresAt.getTime() - Date.now()).toBeGreaterThan(60 * 60 * 1000)
    expect(hold.status).toBe('ACTIVE')
    // A clinician agreeing a follow-up inside a consultation. Every
    // authenticated hold used to be filed as PUBLIC, because the insert left the
    // column out and took the schema default.
    expect(hold.bookingSource).toBe('PROVIDER')
  })

  it('proposes a date about the agreed interval after the visit', async () => {
    const { sessionId, visitStart } = await draftedSession()
    const proposal = await proposalFor(sessionId)
    const days = (proposal.proposedStart.getTime() - visitStart.getTime()) / 86_400_000
    // 42 days out, and never earlier; the search may slide a few days forward.
    expect(days).toBeGreaterThanOrEqual(42)
    expect(days).toBeLessThan(42 + 7)
  })

  it('is rebuilt, not duplicated, when the draft is regenerated', async () => {
    const { sessionId } = await draftedSession()
    const first = await proposalFor(sessionId)
    await withTenantBypass('test-worker', () =>
      runScribeJob({
        data: { sessionId, clinicId: fx.clinicId } as AiScribeJobData,
        attemptsMade: 0,
        opts: { attempts: 3 },
        updateProgress: () => Promise.resolve(),
      })
    )
    const all = await adminDb.followUpProposal.findMany({
      where: { aiScribeSessionId: sessionId },
    })
    expect(all).toHaveLength(1)
    expect(all[0]!.id).toBe(first.id)
  })
})

describe('approving the note', () => {
  it('books the follow-up, tells the patient, and the slot is gone', async () => {
    const { sessionId, appointmentId: originId } = await draftedSession()
    const proposal = await proposalFor(sessionId)

    const res = await approve(sessionId, {
      sendToPatient: true,
      followUpConfirmation: { proposalId: proposal.id, acknowledged: true },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const after = await proposalFor(sessionId)
    expect(after.status).toBe('CONFIRMED')
    expect(after.bookedAppointmentId).not.toBeNull()
    expect(after.lastError).toBeNull()

    const booked = await adminDb.appointment.findFirstOrThrow({
      where: { id: after.bookedAppointmentId! },
    })
    expect(booked.status).toBe('CONFIRMED')
    expect(booked.startTime.getTime()).toBe(proposal.proposedStart.getTime())
    expect(booked.patientId).toBe(fx.users.patient.id)
    expect(booked.providerId).toBe(fx.providerId)

    // F18/F10: it says what it is, and which visit it came out of. Before
    // this the only trace was bookingSource: 'PROVIDER', which every staff
    // booking carries, so nothing downstream could tell a follow-up apart
    // from any other appointment a doctor made.
    expect(booked.visitType).toBe('FOLLOW_UP')
    expect(booked.followUpForId).toBe(originId)

    // The slot is taken by the appointment now, not by a hold.
    expect(await slotOffered(proposal.proposedStart)).toBe(false)
  })

  it('tells the patient the clinic, the time and the link, and nothing clinical', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)
    const res = await approve(sessionId, {
      sendToPatient: true,
      followUpConfirmation: { proposalId: proposal.id, acknowledged: true },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    expect(sent).toHaveLength(1)
    const body = JSON.stringify(sent[0]).toLowerCase()
    expect(body).toContain('appointment')
    expect(body).toContain('/appointments/manage?t=')
    // The service name the visit was booked under must not travel.
    const service = await adminDb.service.findFirstOrThrow({ where: { id: fx.serviceId } })
    expect(body).not.toContain(service.name.toLowerCase())
    // Nor the patient's name, nor any clinical word from the draft.
    const patient = await adminDb.user.findFirstOrThrow({ where: { id: fx.users.patient.id } })
    expect(body).not.toContain(patient.name.toLowerCase())
    for (const word of ['fatigue', 'magnesium', 'vitamin', 'diagnosis', 'assessment']) {
      expect(body).not.toContain(word)
    }
  })

  it('books nothing when the doctor does not confirm it', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)

    const res = await approve(sessionId, { sendToPatient: true })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const after = await proposalFor(sessionId)
    expect(after.status).toBe('PENDING')
    expect(after.bookedAppointmentId).toBeNull()
    expect(sent).toHaveLength(0)
    // The hold is untouched, so the doctor can still book it by hand.
    expect(await slotOffered(proposal.proposedStart)).toBe(false)
  })

  it('refuses a proposal id from another session before anything is written', async () => {
    const a = await draftedSession()
    const b = await draftedSession()
    const otherProposal = await proposalFor(b.sessionId)

    const res = await approve(a.sessionId, {
      followUpConfirmation: { proposalId: otherProposal.id, acknowledged: true },
    })
    expect(res.status).toBe(404)
    // The note is NOT approved: the mismatch is caught before the transaction.
    const session = await adminDb.aIScribeSession.findFirstOrThrow({ where: { id: a.sessionId } })
    expect(session.status).not.toBe('APPROVED')
  })

  it('leaves the note approved and the proposal retryable when booking fails', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)

    // Someone books the slot in the meantime, and the hold is released, so
    // the follow-up has nowhere to go.
    await adminDb.slotHold.update({
      where: { id: proposal.slotHoldId! },
      data: { status: 'RELEASED', releasedAt: new Date() },
    })
    await adminDb.appointment.create({
      data: {
        clinicId: fx.clinicId,
        providerId: fx.providerId,
        serviceId: fx.serviceId,
        patientId: fx.users.patient.id,
        locationId: fx.locationId,
        startTime: proposal.proposedStart,
        endTime: proposal.proposedEnd,
        priceAtBooking: new Prisma.Decimal(100),
        status: 'CONFIRMED',
      },
    })

    const res = await approve(sessionId, {
      sendToPatient: true,
      followUpConfirmation: { proposalId: proposal.id, acknowledged: true },
    })
    // The note is the clinical record: it is approved regardless.
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const session = await adminDb.aIScribeSession.findFirstOrThrow({ where: { id: sessionId } })
    expect(session.status).toBe('APPROVED')

    const after = await proposalFor(sessionId)
    expect(after.status).toBe('PENDING')
    expect(after.bookedAppointmentId).toBeNull()
    expect(after.lastError).toMatch(/taken|could not be booked/i)
    expect(sent).toHaveLength(0)
  })
})

describe('the doctor changes their mind', () => {
  it('removing the line gives the slot back', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)
    expect(await slotOffered(proposal.proposedStart)).toBe(false)

    const res = await api(server.url, `/follow-ups/proposals/${proposal.id}`, {
      method: 'DELETE',
      token: docToken,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const after = await proposalFor(sessionId)
    expect(after.status).toBe('DISMISSED')
    expect(after.slotHoldId).toBeNull()
    expect(await slotOffered(proposal.proposedStart)).toBe(true)
  })

  it('moving the time releases the old hold and takes the new slot', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)
    const date = proposal.proposedStart.toISOString().slice(0, 10)

    const list = await api(server.url, `/follow-ups/proposals/${proposal.id}/slots?date=${date}`, {
      token: docToken,
    })
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    const slots = list.body.data.slots as { start: string; end: string }[]
    // The held slot is included, so the doctor can see where they are.
    expect(
      slots.some((s) => new Date(s.start).getTime() === proposal.proposedStart.getTime())
    ).toBe(true)
    const other = slots.find(
      (s) => new Date(s.start).getTime() !== proposal.proposedStart.getTime()
    )
    expect(other, 'the fixture provider works all day; another slot must exist').toBeTruthy()

    const moved = await api(server.url, `/follow-ups/proposals/${proposal.id}/slot`, {
      method: 'PUT',
      token: docToken,
      body: { startTime: other!.start, endTime: other!.end },
    })
    expect(moved.status, JSON.stringify(moved.body)).toBe(200)

    const after = await proposalFor(sessionId)
    expect(after.proposedStart.getTime()).toBe(new Date(other!.start).getTime())
    expect(after.slotHoldId).not.toBe(proposal.slotHoldId)
    // The old slot is free again; the new one is not.
    expect(await slotOffered(proposal.proposedStart)).toBe(true)
    expect(await slotOffered(new Date(other!.start))).toBe(false)
  })

  it('refuses to move another clinician’s proposal', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)
    const other = await createClinicFixture('followup-other')
    const otherDoc = (await login(server.url, other.users.provider.email)).accessToken

    const res = await api(server.url, `/follow-ups/proposals/${proposal.id}/slot`, {
      method: 'PUT',
      token: otherDoc,
      body: {
        startTime: proposal.proposedStart.toISOString(),
        endTime: proposal.proposedEnd.toISOString(),
      },
    })
    expect(res.status).toBe(404)
  })
})

describe("the patient's cancel link", () => {
  it('opens for the owning patient and nobody else', async () => {
    const { sessionId } = await draftedSession()
    const proposal = await proposalFor(sessionId)
    const approved = await approve(sessionId, {
      sendToPatient: true,
      followUpConfirmation: { proposalId: proposal.id, acknowledged: true },
    })
    expect(approved.status, JSON.stringify(approved.body)).toBe(200)

    const token = /manage\?t=([0-9a-f]{64})/.exec(sent[0]!.body)?.[1]
    expect(token, 'the message must carry a link').toBeTruthy()

    const patientToken = (await login(server.url, fx.users.patient.email)).accessToken
    const opened = await api(server.url, '/appointment-links/open', {
      method: 'POST',
      token: patientToken,
      body: { token },
    })
    expect(opened.status, JSON.stringify(opened.body)).toBe(200)
    const after = await proposalFor(sessionId)
    expect(opened.body.data.appointmentId).toBe(after.bookedAppointmentId)

    // Another clinic's patient gets "not valid", never "wrong person".
    const other = await createClinicFixture('followup-link')
    const stranger = (await login(server.url, other.users.patient.email)).accessToken
    const refused = await api(server.url, '/appointment-links/open', {
      method: 'POST',
      token: stranger,
      body: { token },
    })
    expect(refused.status).toBe(404)
    expect(refused.body.message).toMatch(/not valid/i)

    // The doctor is not a patient: the route is patient-only.
    const asDoctor = await api(server.url, '/appointment-links/open', {
      method: 'POST',
      token: docToken,
      body: { token },
    })
    expect(asDoctor.status).toBe(403)
  })

  it('refuses a token that is not a token', async () => {
    const patientToken = (await login(server.url, fx.users.patient.email)).accessToken
    for (const token of ['nope', crypto.randomBytes(32).toString('hex')]) {
      const res = await api(server.url, '/appointment-links/open', {
        method: 'POST',
        token: patientToken,
        body: { token },
      })
      expect(res.status).toBe(404)
    }
  })
})
