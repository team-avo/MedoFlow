/**
 * F12: one rolling AI summary of everything a clinic has approved about a
 * patient, plus every appointment it has for them, for the summary modal a
 * clinician opens from an appointment.
 *
 * Why it is stored rather than assembled on each read: the summary is a
 * clinical artefact. A rolling summary that quietly drops something from
 * visit two by visit nine has lost it, and the only honest mitigation is to
 * rebuild it from the visits and record exactly which visits those were. So
 * every generation writes `coveredVisitIds` from the same list that was fed
 * to the model in the same call: the line the modal shows ("covering 4
 * approved visits, 8 Jun to 8 Dec") is a record of what was read, not a
 * claim about it.
 *
 * It is regenerated, never edited in place, for the same reason.
 *
 * Nothing here logs model input or output: both are PHI.
 */

import prisma from '../config/prisma'
import { AiError, isAiError, safeFailureMessage } from './ai/errors'
import { getScribeAi, provenance } from './ai/registry'
import { generateCollectiveSummary } from './scribeAnalysis'
import * as auditService from './auditService'
import type { ApiError } from '../types/errors'

const createApiError = (message: string, statusCode: number, code: string): ApiError => {
  const err = new Error(message) as ApiError
  err.statusCode = statusCode
  err.code = code
  return err
}

/** The most approved visits one summary is built from, newest first. */
export const SUMMARY_VISIT_LIMIT = 25
const SECTION_CHARS = 1_200

export interface CollectiveSummaryRecord {
  summary: string | null
  status: 'PENDING' | 'READY' | 'FAILED'
  coveredVisitIds: string[]
  coveredFrom: Date | null
  coveredTo: Date | null
  visitCount: number
  generatedAt: Date | null
  aiProvider: string | null
  aiModel: string | null
  errorMessage: string | null
}

const clip = (text: string | null | undefined, max: number): string | null => {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!t) return null
  return t.length > max ? `${t.slice(0, max - 1)}...` : t
}

/**
 * The approved visits a summary is built from, newest first.
 *
 * `isFinalized` only, and clinic-scoped: a draft note is not a fact about the
 * patient yet, and another clinic's notes about the same person never cross.
 * This is the same gate `longitudinalService.priorVisits` applies; it is not
 * reused directly because that helper always excludes one visit record and
 * this summary excludes none.
 */
export async function approvedVisitsForPatient(patientId: string, clinicId: string) {
  return prisma.visitRecord.findMany({
    where: { patientId, clinicId, isFinalized: true },
    orderBy: { appointment: { startTime: 'desc' } },
    take: SUMMARY_VISIT_LIMIT,
    select: {
      id: true,
      assessment: true,
      plan: true,
      subjective: true,
      appointment: { select: { id: true, startTime: true, visitType: true } },
    },
  })
}

type ApprovedVisit = Awaited<ReturnType<typeof approvedVisitsForPatient>>[number]

/**
 * What the model is given: dates, visit type and the clinical fields, with no
 * names, no contact details and no ids. Minimum necessary, as the scribe's
 * own prior-visit digest is.
 */
export function buildVisitDigest(visits: ApprovedVisit[]): string {
  return visits
    .map((v) => {
      const date = v.appointment.startTime.toISOString().slice(0, 10)
      const parts = [
        `Visit ${date} (${v.appointment.visitType.toLowerCase().replace('_', ' ')})`,
        `Reported: ${clip(v.subjective, SECTION_CHARS) ?? 'none recorded'}`,
        `Assessment: ${clip(v.assessment, SECTION_CHARS) ?? 'none recorded'}`,
        `Plan: ${clip(v.plan, SECTION_CHARS) ?? 'none recorded'}`,
      ]
      return parts.join('\n')
    })
    .join('\n\n')
}

/**
 * Rebuild the summary for one patient.
 *
 * Called from the queue after a note is approved, and nowhere in a request
 * path: an approval must never wait on a model, and must never fail because
 * one was unavailable.
 */
export async function regenerateSummary(params: {
  patientId: string
  clinicId: string
  performedById?: string | null
}): Promise<CollectiveSummaryRecord> {
  const { patientId, clinicId } = params
  const visits = await approvedVisitsForPatient(patientId, clinicId)
  const coveredVisitIds = visits.map((v) => v.id)
  const dates = visits.map((v) => v.appointment.startTime)
  const coveredFrom = dates.length ? new Date(Math.min(...dates.map((d) => d.getTime()))) : null
  const coveredTo = dates.length ? new Date(Math.max(...dates.map((d) => d.getTime()))) : null

  // No approved visits: there is nothing to summarise, and an empty box that
  // looks like a summary is worse than saying so.
  if (!visits.length) {
    return save({
      patientId,
      clinicId,
      summary: null,
      status: 'READY',
      coveredVisitIds,
      coveredFrom,
      coveredTo,
      visitCount: 0,
      aiProvider: null,
      aiModel: null,
      errorMessage: null,
    })
  }

  const { llm } = getScribeAi()
  try {
    const { text, model } = await generateCollectiveSummary(llm, buildVisitDigest(visits))
    const descriptor = llm.describe()
    const saved = await save({
      patientId,
      clinicId,
      summary: text,
      status: 'READY',
      coveredVisitIds,
      coveredFrom,
      coveredTo,
      visitCount: visits.length,
      aiProvider: provenance(descriptor),
      aiModel: model ?? descriptor.model ?? null,
      errorMessage: null,
    })
    // Provenance only: which provider and model, how many visits. Never the
    // summary itself, and never the notes it came from.
    await auditService.logAudit({
      clinicId,
      entityType: 'PatientCollectiveSummary',
      entityId: patientId,
      action: 'AI_SUMMARY_GENERATED',
      newValue: {
        aiProvider: saved.aiProvider,
        aiModel: saved.aiModel,
        visitCount: saved.visitCount,
      },
      performedById: params.performedById ?? null,
    })
    return saved
  } catch (err) {
    // A safe code, never provider error text. `ai_not_configured` is the
    // state on the hosted app today (P0a), and the modal has to degrade to
    // the appointment list rather than show an error.
    const safe = safeFailureMessage(err)
    const saved = await save({
      patientId,
      clinicId,
      summary: null,
      status: 'FAILED',
      coveredVisitIds,
      coveredFrom,
      coveredTo,
      visitCount: visits.length,
      aiProvider: null,
      aiModel: null,
      errorMessage: isAiError(err) ? err.code : safe.code,
    })
    return saved
  }
}

async function save(data: {
  patientId: string
  clinicId: string
  summary: string | null
  status: 'PENDING' | 'READY' | 'FAILED'
  coveredVisitIds: string[]
  coveredFrom: Date | null
  coveredTo: Date | null
  visitCount: number
  aiProvider: string | null
  aiModel: string | null
  errorMessage: string | null
}): Promise<CollectiveSummaryRecord> {
  const { patientId, clinicId, ...rest } = data
  const row = await prisma.patientCollectiveSummary.upsert({
    where: { patientId_clinicId: { patientId, clinicId } },
    create: { patientId, clinicId, ...rest, generatedAt: new Date() },
    update: { ...rest, generatedAt: new Date() },
  })
  return toRecord(row)
}

type SummaryRow = Awaited<ReturnType<typeof prisma.patientCollectiveSummary.findFirst>>

function toRecord(row: NonNullable<SummaryRow>): CollectiveSummaryRecord {
  return {
    summary: row.summary,
    status: row.status,
    coveredVisitIds: row.coveredVisitIds,
    coveredFrom: row.coveredFrom,
    coveredTo: row.coveredTo,
    visitCount: row.visitCount,
    generatedAt: row.generatedAt,
    aiProvider: row.aiProvider,
    aiModel: row.aiModel,
    errorMessage: row.errorMessage,
  }
}

export interface PatientSummaryView {
  patient: { id: string; name: string }
  summary: CollectiveSummaryRecord | null
  appointments: Array<{
    id: string
    startTime: Date
    endTime: Date
    status: string
    visitType: string
    followUpForId: string | null
    service: { id: string; name: string } | null
    provider: { id: string; firstName: string; lastName: string } | null
    hasApprovedNote: boolean
  }>
  /** The visit record ids read to build this response, for the audit trail. */
  readVisitRecordIds: string[]
}

/**
 * What the modal shows: the stored summary, and every appointment this clinic
 * has for the patient with its label, so the list under the summary can say
 * which visit is which.
 *
 * Deliberately does not generate: a read must not spend a model call or wait
 * on one, and a clinician opening the modal twice must see the same text.
 */
export async function getSummaryView(
  patientId: string,
  clinicId: string
): Promise<PatientSummaryView> {
  const patient = await prisma.user.findFirst({
    where: { id: patientId, clinicId },
    select: { id: true, name: true },
  })
  // Scoped to the clinic: another clinic's patient is "not found", never a
  // summary with an empty body.
  if (!patient) throw createApiError('Patient not found', 404, 'not_found')

  const [row, appointments, approvedVisits] = await Promise.all([
    prisma.patientCollectiveSummary.findFirst({ where: { patientId, clinicId } }),
    prisma.appointment.findMany({
      where: { patientId, clinicId },
      orderBy: { startTime: 'desc' },
      select: {
        id: true,
        startTime: true,
        endTime: true,
        status: true,
        visitType: true,
        followUpForId: true,
        service: { select: { id: true, name: true } },
        provider: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
    prisma.visitRecord.findMany({
      where: { patientId, clinicId, isFinalized: true },
      select: { id: true, appointmentId: true },
    }),
  ])

  const approvedByAppointment = new Set(approvedVisits.map((v) => v.appointmentId))

  return {
    patient,
    summary: row ? toRecord(row) : null,
    appointments: appointments.map((a) => ({
      ...a,
      hasApprovedNote: approvedByAppointment.has(a.id),
    })),
    readVisitRecordIds: approvedVisits.map((v) => v.id),
  }
}

/**
 * Whether this user may open a patient summary.
 *
 * "Has a provider row in this clinic", not a bare role check: an owner is a
 * SUPER_ADMIN who also has a Provider record, which is how onboarding sets
 * them up, and the decision was clinicians and the owner.
 *
 * TODO (recorded in the PR, not just here): this must later narrow to the
 * patient's own clinician. As it stands any clinician in the clinic can open
 * any patient's whole history, which is a role-based guard standing in for a
 * relationship-based one.
 */
export async function assertMayReadSummary(userId: string, clinicId: string): Promise<void> {
  const provider = await prisma.provider.findFirst({
    where: { userId, clinicId, isActive: true },
    select: { id: true },
  })
  if (!provider) {
    throw createApiError(
      'Only a clinician can open a patient summary',
      403,
      'forbidden'
    )
  }
}

export { AiError }
