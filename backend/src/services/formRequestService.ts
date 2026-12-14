/**
 * F1: form links. A link carries one form to one patient: the clinic's
 * onboarding form ("Send to patient") or a doctor's intake form before a visit
 * (preVisitIntakeService).
 *
 * The rules, copied from F2's appointment link and tightened:
 *
 *  - the token is 32 random bytes and only its SHA-256 is stored;
 *  - reading or answering the form needs the patient signed in as the link's
 *    own patient. Anyone else gets the same 404 as an unknown token;
 *  - the one thing the link allows before sign-in is setting up an account
 *    that staff created (User.mustSetPassword): a walk-in has a password
 *    nobody knows, and often only a placeholder sign-in address. It can be
 *    done once; after that the patient signs in like anyone else;
 *  - before sign-in the link reveals the clinic name, the visit time and the
 *    form's kind, plus the person's name only while their account is not set
 *    up (they are about to create it). Never an answer, never the questions;
 *  - a link is answered once, then it is spent. Every open, set-up and answer
 *    is audited with ids only.
 */
import crypto from 'crypto'
import * as argon2 from 'argon2'
import type { FormKind, Prisma } from '@prisma/client'
import prisma from '../config/prisma'
import { withTenantBypass } from '../config/tenantContext'
import type { ApiError } from '../types/errors'
import * as auditService from './auditService'
import * as formService from './formService'
import * as patientMembershipService from './patientMembershipService'
import * as sessionService from './sessionService'
import { isPlaceholderEmail } from './clinicPatientService'
import { notify } from './messaging'
import type { ChannelId, OutboundMessage } from './messaging'
import { registrationForm } from './messaging/templates'
import { assertAnswersMatchTemplate, type FormAnswers } from '../validation/clinicalRecordsSchemas'

/** An onboarding link lasts a week; an intake link lasts until its visit ends. */
export const ONBOARDING_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000

const TOKEN_PATTERN = /^[0-9a-f]{64}$/

const frontendUrl = () =>
  (process.env.FRONTEND_URL || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')

export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

export const formLinkUrl = (token: string) => `${frontendUrl()}/forms/open?t=${token}`

const apiError = (message: string, statusCode: number, code: string): ApiError => {
  const err = new Error(message) as ApiError
  err.statusCode = statusCode
  err.code = code
  return err
}

const notFound = () => apiError('This form link is not valid', 404, 'not_found')

export type FormLinkStatus = 'open' | 'completed' | 'expired'

export interface AuditMeta {
  ipAddress: string | null
  userAgent: string | null
}

/** Creates the link. A second pre-visit link for the same visit and form throws P2002. */
export async function createFormRequest(params: {
  clinicId: string
  patientId: string
  templateId: string
  kind: FormKind
  appointmentId?: string | null
  expiresAt: Date
  createdById?: string | null
}): Promise<{ id: string; token: string; url: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('hex')
  const row = await prisma.formRequest.create({
    data: {
      clinicId: params.clinicId,
      patientId: params.patientId,
      templateId: params.templateId,
      kind: params.kind,
      appointmentId: params.appointmentId ?? null,
      tokenHash: hashToken(token),
      expiresAt: params.expiresAt,
      createdById: params.createdById ?? null,
    },
    select: { id: true },
  })
  return { id: row.id, token, url: formLinkUrl(token), expiresAt: params.expiresAt }
}

/**
 * Sends a link by the first messaging channel that reaches the patient, and
 * records which. `sent` is false when nothing real carried it (no SMS or
 * e-mail configured, or the patient has neither): the caller then shows the
 * link to staff to hand over. Never throws for a delivery problem.
 */
export async function deliverFormRequest(params: {
  formRequestId: string
  clinicId: string
  patient: { id: string; email: string | null; phone: string | null }
  message: OutboundMessage
}): Promise<{ channel: ChannelId | null; sent: boolean }> {
  let channel: ChannelId | null = null
  try {
    const result = await notify(
      {
        phone: params.patient.phone,
        email: isPlaceholderEmail(params.patient.email) ? null : params.patient.email,
        userId: params.patient.id,
      },
      params.message
    )
    channel = result.channel
  } catch {
    // Every channel failed. The link still exists; staff can hand it over.
    channel = null
  }
  const sent = channel !== null && channel !== 'log'
  await prisma.formRequest.updateMany({
    where: { id: params.formRequestId, clinicId: params.clinicId },
    data: { channel, ...(sent && { sentAt: new Date() }) },
  })
  return { channel, sent }
}

/** "Send to patient": the clinic's onboarding form, by text or e-mail. */
export async function sendOnboardingToPatient(params: {
  clinicId: string
  patientId: string
  performedById: string
  meta: AuditMeta
}): Promise<{
  formRequestId: string
  channel: ChannelId | null
  sent: boolean
  expiresAt: Date
  /** Only when nothing real carried the message, so staff can hand it over. */
  link?: string
}> {
  await patientMembershipService.assertPatientBelongsToClinic(params.patientId, params.clinicId)
  const { template } = await formService.ensureOnboardingTemplate(
    params.clinicId,
    params.performedById
  )
  const [patient, clinic] = await Promise.all([
    prisma.user.findFirst({
      where: { id: params.patientId, role: 'PATIENT' },
      select: { id: true, email: true, phone: true },
    }),
    prisma.clinic.findFirst({ where: { id: params.clinicId }, select: { name: true } }),
  ])
  if (!patient || !clinic) throw apiError('Patient not found', 404, 'not_found')

  const request = await createFormRequest({
    clinicId: params.clinicId,
    patientId: patient.id,
    templateId: template.id,
    kind: 'ONBOARDING',
    expiresAt: new Date(Date.now() + ONBOARDING_LINK_TTL_MS),
    createdById: params.performedById,
  })
  const { channel, sent } = await deliverFormRequest({
    formRequestId: request.id,
    clinicId: params.clinicId,
    patient,
    message: registrationForm({ clinicName: clinic.name, link: request.url }),
  })

  await auditService.logAudit({
    clinicId: params.clinicId,
    entityType: 'FormRequest',
    entityId: request.id,
    action: 'FORM_REQUEST_SENT',
    newValue: { kind: 'ONBOARDING', patientId: patient.id, channel, sent },
    performedById: params.performedById,
    ...params.meta,
  })

  return {
    formRequestId: request.id,
    channel,
    sent,
    expiresAt: request.expiresAt,
    ...(!sent && { link: request.url }),
  }
}

// ── The patient's side ─────────────────────────────────────────────────────

const loadByToken = async (token: string, reason: string) => {
  if (!TOKEN_PATTERN.test(token)) return null
  // Looked up by hash before any clinic context exists. The patient check in
  // each caller is what keeps it theirs.
  return withTenantBypass(reason, () =>
    prisma.formRequest.findUnique({
      where: { tokenHash: hashToken(token) },
      include: {
        clinic: { select: { id: true, name: true } },
        template: {
          select: { id: true, name: true, description: true, fields: true, isActive: true },
        },
        appointment: { select: { id: true, startTime: true, timezone: true, status: true } },
        patient: { select: { id: true, name: true, email: true, mustSetPassword: true } },
      },
    })
  )
}

type LoadedRequest = NonNullable<Awaited<ReturnType<typeof loadByToken>>>

const CLOSED_VISIT = new Set(['CANCELLED', 'RESCHEDULED', 'NO_SHOW'])

export const linkStatus = (row: LoadedRequest, now = new Date()): FormLinkStatus => {
  if (row.completedAt) return 'completed'
  if (row.expiresAt <= now) return 'expired'
  // A form for a visit that no longer happens, or one the doctor switched off.
  if (row.appointment && CLOSED_VISIT.has(row.appointment.status)) return 'expired'
  if (!row.template.isActive) return 'expired'
  return 'open'
}

const assertOpen = (row: LoadedRequest) => {
  const status = linkStatus(row)
  if (status === 'completed') {
    throw apiError('This form has already been filled in. Thank you.', 409, 'already_completed')
  }
  if (status === 'expired') {
    throw apiError(
      'This form link has expired. Ask the clinic to send a new one.',
      410,
      'link_expired'
    )
  }
}

/**
 * Before sign-in: what the page needs to know to show the right step. No
 * answers and no questions. The person's name only while they set up the
 * account, so the page can greet the right person.
 */
export async function previewFormLink(token: string) {
  const row = await loadByToken(token, 'form-link:preview')
  if (!row) throw notFound()
  const status = linkStatus(row)
  const needsAccountSetup = status === 'open' && row.patient.mustSetPassword
  return {
    clinicName: row.clinic.name,
    kind: row.kind,
    status,
    startsAt: row.appointment?.startTime ?? null,
    timezone: row.appointment?.timezone ?? null,
    needsAccountSetup,
    needsEmail: needsAccountSetup && isPlaceholderEmail(row.patient.email),
    ...(needsAccountSetup && { name: row.patient.name }),
  }
}

/**
 * A staff-made patient sets up their account from the link: a password, and a
 * real e-mail address when theirs is a walk-in placeholder. Once only. The
 * page then signs in through the normal /auth/login.
 */
export async function activateAccountFromLink(
  token: string,
  input: { email?: string; password: string },
  meta: AuditMeta
): Promise<{ email: string }> {
  const row = await loadByToken(token, 'form-link:activate')
  if (!row) throw notFound()
  assertOpen(row)
  if (!row.patient.mustSetPassword) {
    throw apiError('This account is already set up. Sign in to continue.', 409, 'account_ready')
  }

  const placeholder = isPlaceholderEmail(row.patient.email)
  let email = row.patient.email
  if (placeholder) {
    if (!input.email) {
      throw apiError('Enter the email address you will sign in with', 400, 'validation_error')
    }
    email = input.email
    const taken = await withTenantBypass('form-link:activate', () =>
      prisma.user.findUnique({ where: { email }, select: { id: true } })
    )
    if (taken) {
      throw apiError(
        'That email already has an account. Ask the clinic to update your details.',
        409,
        'email_taken'
      )
    }
  }

  const password = await argon2.hash(input.password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  })
  await withTenantBypass('form-link:activate', async () => {
    // Conditional on the flag, so two set-ups racing cannot both win.
    const updated = await prisma.user.updateMany({
      where: { id: row.patient.id, mustSetPassword: true },
      data: {
        password,
        mustSetPassword: false,
        passwordChangedAt: new Date(),
        ...(placeholder && { email }),
      },
    })
    if (updated.count === 0) {
      throw apiError('This account is already set up. Sign in to continue.', 409, 'account_ready')
    }
  }).catch((e: unknown) => {
    if ((e as { code?: string }).code === 'P2002') {
      throw apiError(
        'That email already has an account. Ask the clinic to update your details.',
        409,
        'email_taken'
      )
    }
    throw e
  })
  await sessionService.revokeAllSessions(row.patient.id, 'account_activated')
  await withTenantBypass('form-link:activate', () =>
    auditService.logAudit({
      clinicId: row.clinicId,
      entityType: 'User',
      entityId: row.patient.id,
      action: 'PATIENT_ACCOUNT_ACTIVATED',
      newValue: { via: 'form_link', formRequestId: row.id, emailSet: placeholder },
      performedById: row.patient.id,
      ...meta,
    })
  )
  return { email }
}

const loadForPatient = async (token: string, patientUserId: string, reason: string) => {
  const row = await loadByToken(token, reason)
  // Someone else's link looks exactly like an unknown one.
  if (!row || row.patientId !== patientUserId) throw notFound()
  return row
}

/** Signed in as the link's patient: the form to fill in. */
export async function openFormLink(token: string, patientUserId: string, meta: AuditMeta) {
  const row = await loadForPatient(token, patientUserId, 'form-link:open')
  assertOpen(row)
  if (!row.openedAt) {
    await withTenantBypass('form-link:open', async () => {
      await prisma.formRequest.updateMany({
        where: { id: row.id, clinicId: row.clinicId, openedAt: null },
        data: { openedAt: new Date() },
      })
      await auditService.logAudit({
        clinicId: row.clinicId,
        entityType: 'FormRequest',
        entityId: row.id,
        action: 'FORM_REQUEST_OPENED',
        newValue: { kind: row.kind },
        performedById: patientUserId,
        ...meta,
      })
    })
  }
  return {
    clinicId: row.clinicId,
    clinicName: row.clinic.name,
    kind: row.kind,
    appointmentId: row.appointmentId,
    startsAt: row.appointment?.startTime ?? null,
    timezone: row.appointment?.timezone ?? null,
    template: {
      id: row.template.id,
      name: row.template.name,
      description: row.template.description,
      fields: row.template.fields,
    },
  }
}

/** Signed in as the link's patient: the answers. Once. */
export async function submitFormLink(
  token: string,
  patientUserId: string,
  responses: FormAnswers
): Promise<{ responseId: string; kind: FormKind }> {
  const row = await loadForPatient(token, patientUserId, 'form-link:submit')
  assertOpen(row)
  assertAnswersMatchTemplate(row.template.fields, responses)

  return withTenantBypass('form-link:submit', async () => {
    // Claim the link first, so a double submit writes one response.
    const claimed = await prisma.formRequest.updateMany({
      where: { id: row.id, clinicId: row.clinicId, completedAt: null },
      data: { completedAt: new Date() },
    })
    if (claimed.count === 0) {
      throw apiError('This form has already been filled in. Thank you.', 409, 'already_completed')
    }
    try {
      const response = await formService.submitResponse({
        clinicId: row.clinicId,
        templateId: row.templateId,
        patientId: patientUserId,
        appointmentId: row.appointmentId,
        responses: responses as Prisma.InputJsonValue,
        performedById: patientUserId,
        formRequestId: row.id,
      })
      await prisma.formRequest.updateMany({
        where: { id: row.id, clinicId: row.clinicId },
        data: { responseId: response.id },
      })
      return { responseId: response.id, kind: row.kind }
    } catch (e) {
      // Release the claim so the patient can try again.
      await prisma.formRequest.updateMany({
        where: { id: row.id, clinicId: row.clinicId, responseId: null },
        data: { completedAt: null },
      })
      throw e
    }
  })
}
