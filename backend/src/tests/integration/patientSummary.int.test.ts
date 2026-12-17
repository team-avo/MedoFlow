/**
 * F12: one AI summary of a patient's whole history with the clinic, and the
 * appointments it covers.
 *
 * The claims that matter, in order:
 *  - the summary is built from exactly the approved visits it names, and says
 *    which ones those are. It is a clinical artefact: a rolling summary that
 *    quietly drops something has to be checkable against its sources;
 *  - approving a note queues a rebuild (asserted in aiScribe.int.test.ts,
 *    which has the whole approval flow);
 *  - a patient with no approved visits gets an honest empty state, not an
 *    empty box that reads as "no history";
 *  - with no AI provider configured (the state on the hosted app today) the
 *    appointment list still comes back and the summary says so;
 *  - a front-desk user is refused, and another clinic's patient is not found.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Prisma } from '@prisma/client'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import { createClinicFixture, type ClinicFixture } from './fixtures'
import { withTenantBypass } from '../../config/tenantContext'
import { mockScribeControl } from '../../services/ai/mock'
import * as patientSummaryService from '../../services/patientSummaryService'

let server: TestServer
let fx: ClinicFixture
let doctor = ''
let frontDesk = ''

let hours = 0
/** A finished visit with an approved note, each later than the last. */
async function approvedVisit(assessment: string, plan: string) {
  hours += 1
  const start = new Date(Date.now() - (60 * 24 - hours * 2) * 3_600_000)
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
    },
  })
  const visit = await adminDb.visitRecord.create({
    data: {
      clinicId: fx.clinicId,
      appointmentId: appt.id,
      providerId: fx.providerId,
      patientId: fx.users.patient.id,
      assessment,
      plan,
      isFinalized: true,
      status: 'FINAL',
    },
  })
  return { appointmentId: appt.id, visitRecordId: visit.id, start }
}

const rebuild = () =>
  withTenantBypass('test-worker', () =>
    patientSummaryService.regenerateSummary({
      patientId: fx.users.patient.id,
      clinicId: fx.clinicId,
    })
  )

const readSummary = (token: string, patientId = fx.users.patient.id) =>
  api(server.url, `/patients/${patientId}/collective-summary`, { token })

beforeAll(async () => {
  server = await startServer()
  fx = await createClinicFixture('summary')
  doctor = (await login(server.url, fx.users.provider.email)).accessToken
  frontDesk = (await login(server.url, fx.users.frontDesk.email)).accessToken
})

afterEach(() => {
  mockScribeControl.reset()
})

afterAll(async () => {
  await server?.close()
})

describe('what the summary is built from', () => {
  it('covers exactly the approved visits it names, and says so', async () => {
    const first = await approvedVisit('Rosacea, mild', 'Topical metronidazole')
    const second = await approvedVisit('Rosacea, improving', 'Continue; review in 8 weeks')
    // A draft note is not a fact about the patient yet.
    const draftAppt = await approvedVisit('Should not appear', 'Should not appear')
    await adminDb.visitRecord.update({
      where: { id: draftAppt.visitRecordId },
      data: { isFinalized: false, status: 'DRAFT' },
    })

    mockScribeControl.llmResponder = () => 'Rosacea under treatment, improving.'
    const result = await rebuild()

    expect(result.status).toBe('READY')
    expect(result.summary).toBe('Rosacea under treatment, improving.')
    expect(result.visitCount).toBe(2)
    expect(new Set(result.coveredVisitIds)).toEqual(
      new Set([first.visitRecordId, second.visitRecordId])
    )
    expect(result.coveredVisitIds).not.toContain(draftAppt.visitRecordId)
    expect(result.coveredFrom?.getTime()).toBe(first.start.getTime())
    expect(result.coveredTo?.getTime()).toBe(second.start.getTime())
    expect(result.aiProvider).toContain('mock')
  })

  it('sends the notes and no identifiers to the model', async () => {
    await approvedVisit('Eczema on both hands', 'Emollient twice daily')
    mockScribeControl.llmResponder = () => 'Eczema, managed with emollient.'
    await rebuild()

    const call = mockScribeControl.calls.find((c) => c.kind === 'llm')
    expect(call).toBeDefined()
    const sent = call!.request!.user
    expect(sent).toContain('Eczema on both hands')
    // Minimum necessary: dates and clinical fields, no names, no ids.
    expect(sent).not.toContain(fx.users.patient.id)
    expect(sent).not.toContain(fx.users.patient.email)
  })

  it('is sealed at rest', async () => {
    await approvedVisit('Acne vulgaris', 'Adapalene nightly')
    mockScribeControl.llmResponder = () => 'Acne, on adapalene.'
    await rebuild()

    const row = await adminDb.$queryRaw<{ summary: string | null }[]>`
      SELECT "summary" FROM "PatientCollectiveSummary" WHERE "patientId" = ${fx.users.patient.id}
    `
    expect(row[0]?.summary).toMatch(/^fle:v1:/)
  })

  it('records a stored summary as a rebuild, not a pile of summaries', async () => {
    await approvedVisit('Psoriasis', 'Calcipotriol')
    mockScribeControl.llmResponder = () => 'First pass.'
    await rebuild()
    mockScribeControl.llmResponder = () => 'Second pass.'
    const second = await rebuild()

    expect(second.summary).toBe('Second pass.')
    const all = await adminDb.patientCollectiveSummary.findMany({
      where: { patientId: fx.users.patient.id, clinicId: fx.clinicId },
    })
    expect(all).toHaveLength(1)
  })
})

describe('when there is nothing to summarise, or no AI', () => {
  it('is honest about a patient with no approved visits', async () => {
    const fresh = await adminDb.user.create({
      data: {
        clinicId: fx.clinicId,
        name: 'Synthetic New Patient',
        email: `new.${Date.now()}@example.test`,
        password: 'x',
        role: 'PATIENT',
      },
    })
    const result = await withTenantBypass('test-worker', () =>
      patientSummaryService.regenerateSummary({ patientId: fresh.id, clinicId: fx.clinicId })
    )
    expect(result.status).toBe('READY')
    expect(result.summary).toBeNull()
    expect(result.visitCount).toBe(0)
    expect(result.coveredVisitIds).toEqual([])
    // No model call was made at all: there was nothing to send.
    expect(mockScribeControl.calls.filter((c) => c.kind === 'llm')).toHaveLength(0)
  })

  it('records an AI failure as a code and keeps the appointment list usable', async () => {
    await approvedVisit('Alopecia areata', 'Intralesional steroid')
    mockScribeControl.failNext('llm', 'ai_not_configured')
    const result = await rebuild()

    expect(result.status).toBe('FAILED')
    expect(result.summary).toBeNull()
    expect(result.errorMessage).toBe('ai_not_configured')
    // And the read still answers, with the appointments, so the modal has
    // something true to show.
    const res = await readSummary(doctor)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.summary.status).toBe('FAILED')
    expect(res.body.data.appointments.length).toBeGreaterThan(0)
  })
})

describe('reading it', () => {
  it('gives a clinician the summary, its provenance and every labelled appointment', async () => {
    const visit = await approvedVisit('Vitiligo, stable', 'Review yearly')
    mockScribeControl.llmResponder = () => 'Vitiligo, stable.'
    await rebuild()

    const res = await readSummary(doctor)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.patient.id).toBe(fx.users.patient.id)
    expect(res.body.data.summary.summary).toBe('Vitiligo, stable.')
    expect(res.body.data.summary.coveredVisitIds).toContain(visit.visitRecordId)

    const listed = (
      res.body.data.appointments as Array<{
        id: string
        visitType: string
        hasApprovedNote: boolean
      }>
    ).find((a) => a.id === visit.appointmentId)
    expect(listed?.visitType).toBe('CONSULTATION')
    expect(listed?.hasApprovedNote).toBe(true)

    // Every visit record behind the summary is audited as a read, one row
    // each, as the scribe's longitudinal endpoint does.
    const reads = await adminDb.auditLog.findMany({
      where: { clinicId: fx.clinicId, entityType: 'VisitRecord', action: 'READ' },
    })
    expect(reads.some((r) => r.entityId === visit.visitRecordId)).toBe(true)
  })

  it('refuses a front-desk user', async () => {
    const res = await readSummary(frontDesk)
    expect(res.status).toBe(403)
  })

  it('does not find another clinic’s patient', async () => {
    const other = await createClinicFixture('summaryother')
    const res = await readSummary(doctor, other.users.patient.id)
    expect(res.status).toBe(404)
  })
})
