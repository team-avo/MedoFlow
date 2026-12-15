import {
  DEFAULT_INTAKE_TEMPLATE,
  DEFAULT_INTAKE_TEMPLATE_NAME,
} from '../config/defaultIntakeTemplate'
import {
  DEFAULT_INTAKE_LEAD_MINUTES,
  DEFAULT_ONBOARDING_TEMPLATE,
  DEFAULT_PROVIDER_INTAKE,
  RECORDING_CONSENT_FIELD_ID,
} from '../config/defaultPatientForms'
import type { Prisma } from '@prisma/client'
import prisma from '../config/prisma'
import { clinicScope } from '../config/tenantContext'
import { logAudit } from './auditService'
import type { ApiError } from '../types/errors'
import type { FormKind, FormScope } from '@prisma/client'
import * as patientMembershipService from './patientMembershipService'
import {
  assertAnswersMatchTemplate,
  consentFieldProblem,
  stampConsentWording,
  type FormAnswers,
} from '../validation/clinicalRecordsSchemas'

type ClinicWhere = { clinicId?: string } | Record<string, never>

export interface CreateTemplateData {
  name: string
  description?: string
  scope: FormScope
  disciplineId?: string
  serviceId?: string
  fields: Prisma.InputJsonValue
  /** F1: GENERAL by default; ONBOARDING for the clinic's one registration form. */
  kind?: 'GENERAL' | 'ONBOARDING'
  /** F1: INTAKE only (updates). */
  leadMinutes?: number
}

const apiError = (message: string, statusCode: number, code?: string): ApiError => {
  const err = new Error(message) as ApiError
  err.statusCode = statusCode
  if (code) err.code = code
  return err
}

const validateScope = (
  scope: FormScope,
  disciplineId?: string | null,
  serviceId?: string | null
): void => {
  if (scope === 'CLINIC' && (disciplineId || serviceId)) {
    const err = new Error('CLINIC scope must not have disciplineId or serviceId') as ApiError
    err.statusCode = 400
    throw err
  }
  if (scope === 'DISCIPLINE' && !disciplineId) {
    const err = new Error('DISCIPLINE scope requires disciplineId') as ApiError
    err.statusCode = 400
    throw err
  }
  if (scope === 'SERVICE' && !serviceId) {
    const err = new Error('SERVICE scope requires serviceId') as ApiError
    err.statusCode = 400
    throw err
  }
}

/** Before/after values for template audit rows (B0.3.2). */
const templateAuditSnapshot = (t: {
  name: string
  scope: FormScope
  disciplineId: string | null
  serviceId: string | null
  fields: Prisma.JsonValue
  kind?: FormKind
  providerId?: string | null
  leadMinutes?: number | null
  isActive?: boolean
}) => ({
  name: t.name,
  scope: t.scope,
  disciplineId: t.disciplineId,
  serviceId: t.serviceId,
  fieldCount: Array.isArray(t.fields) ? t.fields.length : 0,
  kind: t.kind ?? 'GENERAL',
  providerId: t.providerId ?? null,
  leadMinutes: t.leadMinutes ?? null,
  ...(t.isActive !== undefined && { isActive: t.isActive }),
})

const onboardingExists = () =>
  apiError(
    'This clinic already has an onboarding form. Edit it instead.',
    409,
    'onboarding_form_exists'
  )

/** The partial unique index caught a second active form of a kind that allows one. */
const isUniqueViolation = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'

export const createTemplate = async (
  data: CreateTemplateData,
  clinicId: string,
  performedById: string
) => {
  validateScope(data.scope, data.disciplineId, data.serviceId)

  if (data.disciplineId) {
    const disc = await prisma.discipline.findFirst({
      where: { id: data.disciplineId, clinicId },
    })
    if (!disc) {
      const err = new Error('Discipline not found') as ApiError
      err.statusCode = 404
      throw err
    }
  }
  if (data.serviceId) {
    const svc = await prisma.service.findFirst({
      where: { id: data.serviceId, clinicId },
    })
    if (!svc) {
      const err = new Error('Service not found') as ApiError
      err.statusCode = 404
      throw err
    }
  }

  const kind = data.kind ?? 'GENERAL'
  if (kind === 'ONBOARDING') {
    const existing = await prisma.formTemplate.findFirst({
      where: { clinicId, kind: 'ONBOARDING', isActive: true },
      select: { id: true },
    })
    if (existing) throw onboardingExists()
  }

  let template
  try {
    template = await prisma.formTemplate.create({
      data: {
        clinicId,
        name: data.name,
        description: data.description,
        scope: data.scope,
        disciplineId: data.disciplineId ?? null,
        serviceId: data.serviceId ?? null,
        fields: data.fields,
        kind,
      },
    })
  } catch (e) {
    if (kind === 'ONBOARDING' && isUniqueViolation(e)) throw onboardingExists()
    throw e
  }

  await logAudit({
    clinicId,
    entityType: 'FormTemplate',
    entityId: template.id,
    action: 'FORM_TEMPLATE_CREATED',
    newValue: templateAuditSnapshot(template),
    performedById,
  })

  return template
}

export const listTemplates = async (where: ClinicWhere) => {
  const whereClause =
    Object.keys(where).length === 0
      ? { ...clinicScope(), isActive: true }
      : { ...clinicScope(), ...where, isActive: true }
  return prisma.formTemplate.findMany({
    where: whereClause as { isActive: boolean; clinicId?: string | { in: string[] } },
    include: {
      discipline: { select: { id: true, name: true } },
      service: { select: { id: true, name: true } },
      provider: { select: { id: true, firstName: true, lastName: true } },
    },
    orderBy: [{ kind: 'asc' }, { name: 'asc' }],
  })
}

export const getTemplateById = async (id: string, where: ClinicWhere = {}) => {
  const whereClause =
    Object.keys(where).length === 0 ? { id, ...clinicScope() } : { id, ...clinicScope(), ...where }
  return prisma.formTemplate.findFirst({
    where: whereClause as { id: string; clinicId?: string | { in: string[] } },
    include: {
      discipline: { select: { id: true, name: true } },
      service: { select: { id: true, name: true } },
    },
  })
}

/**
 * F1: what each kind allows on update. The kind itself never changes.
 *  - ONBOARDING stays clinic-wide and keeps its consent question: F9 lets a
 *    clinic reword it, but not change what its Yes/No answers mean.
 *
 * This is the ONLY consent check on the update path. formTemplateUpdateSchema
 * cannot see the stored kind, so it does not and must not carry one; any future
 * write path that skips updateTemplate skips the rule entirely.
 *  - INTAKE stays clinic-scoped (it follows its doctor, not a service).
 *  - Only INTAKE has a lead time.
 */
const assertKindRules = (
  kind: FormKind,
  scope: FormScope,
  data: { fields?: Prisma.InputJsonValue; leadMinutes?: number }
): void => {
  if (kind !== 'GENERAL' && scope !== 'CLINIC') {
    throw apiError(
      kind === 'ONBOARDING'
        ? 'The onboarding form applies to the whole clinic'
        : "A doctor's intake form can't be limited to a discipline or service",
      400,
      'validation_error'
    )
  }
  if (data.leadMinutes !== undefined && kind !== 'INTAKE') {
    throw apiError("Only a doctor's intake form has a lead time", 400, 'validation_error')
  }
  if (kind === 'ONBOARDING' && data.fields !== undefined) {
    const problem = consentFieldProblem(data.fields)
    if (problem) throw apiError(problem, 400, 'validation_error')
  }
}

export const updateTemplate = async (
  id: string,
  data: Partial<CreateTemplateData>,
  where: ClinicWhere,
  performedById: string
) => {
  const existing = await getTemplateById(id, where)
  if (!existing) {
    const err = new Error('Form template not found') as ApiError
    err.statusCode = 404
    throw err
  }

  const merged = {
    scope: data.scope ?? existing.scope,
    disciplineId: data.disciplineId !== undefined ? data.disciplineId : existing.disciplineId,
    serviceId: data.serviceId !== undefined ? data.serviceId : existing.serviceId,
  }
  validateScope(merged.scope, merged.disciplineId, merged.serviceId)
  assertKindRules(existing.kind, merged.scope, data)

  if (merged.disciplineId) {
    const disc = await prisma.discipline.findFirst({
      where: { id: merged.disciplineId, clinicId: existing.clinicId },
    })
    if (!disc) {
      const err = new Error('Discipline not found') as ApiError
      err.statusCode = 404
      throw err
    }
  }
  if (merged.serviceId) {
    const svc = await prisma.service.findFirst({
      where: { id: merged.serviceId, clinicId: existing.clinicId },
    })
    if (!svc) {
      const err = new Error('Service not found') as ApiError
      err.statusCode = 404
      throw err
    }
  }

  const template = await prisma.formTemplate.update({
    where: { id, clinicId: existing.clinicId },
    data: {
      ...(data.name && { name: data.name }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.scope && { scope: data.scope }),
      ...(data.disciplineId !== undefined && { disciplineId: data.disciplineId }),
      ...(data.serviceId !== undefined && { serviceId: data.serviceId }),
      ...(data.fields && { fields: data.fields }),
      ...(data.leadMinutes !== undefined && { leadMinutes: data.leadMinutes }),
    },
  })

  await logAudit({
    clinicId: existing.clinicId,
    entityType: 'FormTemplate',
    entityId: id,
    action: 'FORM_TEMPLATE_UPDATED',
    oldValue: templateAuditSnapshot(existing),
    newValue: templateAuditSnapshot(template),
    performedById,
  })

  return template
}

export const disableTemplate = async (id: string, where: ClinicWhere, performedById: string) => {
  const existing = await getTemplateById(id, where)
  if (!existing) {
    const err = new Error('Form template not found') as ApiError
    err.statusCode = 404
    throw err
  }
  if (!existing.isActive) {
    const err = new Error('Form template already disabled') as ApiError
    err.statusCode = 400
    throw err
  }
  if (existing.kind === 'ONBOARDING') {
    throw apiError(
      "The onboarding form can't be turned off. To stop requiring it before a consultation, switch off the clinic setting.",
      409,
      'onboarding_form_locked'
    )
  }

  await prisma.formTemplate.update({
    where: { id, clinicId: existing.clinicId },
    data: { isActive: false },
  })

  await logAudit({
    clinicId: existing.clinicId,
    entityType: 'FormTemplate',
    entityId: id,
    action: 'FORM_TEMPLATE_DISABLED',
    oldValue: { isActive: true },
    newValue: { isActive: false },
    performedById,
  })
}

export const submitResponse = async (params: {
  clinicId: string
  templateId: string
  patientId: string
  appointmentId?: string | null
  responses: Prisma.InputJsonValue
  performedById: string
  /** F1: staff filled it in with the patient ("Fill in now"). */
  onBehalf?: boolean
  /** F1: arrived through a form link. */
  formRequestId?: string
}) => {
  const template = await prisma.formTemplate.findFirst({
    where: { id: params.templateId, clinicId: params.clinicId, isActive: true },
  })
  if (!template) {
    const err = new Error('Form template not found or inactive') as ApiError
    err.statusCode = 404
    throw err
  }

  const patient = await prisma.user.findFirst({
    where: { id: params.patientId, role: 'PATIENT' },
  })
  if (!patient) {
    const err = new Error('Patient not found') as ApiError
    err.statusCode = 404
    throw err
  }

  if (template.kind === 'INTAKE' && !params.appointmentId) {
    throw apiError("A doctor's intake form is answered for a visit", 400, 'validation_error')
  }
  if (params.appointmentId) {
    const apt = await prisma.appointment.findFirst({
      where: {
        id: params.appointmentId,
        patientId: params.patientId,
        clinicId: params.clinicId,
      },
    })
    if (!apt) {
      const err = new Error('Appointment not found or does not belong to patient') as ApiError
      err.statusCode = 404
      throw err
    }
    // F1: a doctor's intake form belongs to that doctor's visits only.
    if (template.kind === 'INTAKE' && apt.providerId !== template.providerId) {
      throw apiError("This form is for another doctor's visits", 400, 'validation_error')
    }
  }

  // F9: pin the consent wording this patient actually saw. The question is the
  // clinic's to reword, so the template's current label cannot be trusted to
  // describe an answer given months ago. Stamped here, from the template this
  // function loaded itself, so all three submit paths are covered at once and
  // nothing a client sends can survive.
  const responses = stampConsentWording(
    template.kind,
    template.fields,
    params.responses as Record<string, unknown>
  ) as Prisma.InputJsonValue

  const response = await prisma.formResponse.create({
    data: {
      clinicId: params.clinicId,
      templateId: params.templateId,
      patientId: params.patientId,
      appointmentId: params.appointmentId ?? null,
      responses,
    },
  })

  await logAudit({
    clinicId: params.clinicId,
    entityType: 'FormResponse',
    entityId: response.id,
    action: 'FORM_RESPONSE_SUBMITTED',
    newValue: {
      templateId: params.templateId,
      patientId: params.patientId,
      kind: template.kind,
      ...(params.appointmentId && { appointmentId: params.appointmentId }),
      ...(params.onBehalf && { onBehalf: true }),
      ...(params.formRequestId && { formRequestId: params.formRequestId }),
    },
    performedById: params.performedById,
  })

  // F1: any onboarding link still open for this patient is now done, so it
  // says "already completed" instead of asking again.
  if (template.kind === 'ONBOARDING') {
    await prisma.formRequest.updateMany({
      where: {
        clinicId: params.clinicId,
        patientId: params.patientId,
        kind: 'ONBOARDING',
        completedAt: null,
      },
      data: { completedAt: new Date(), responseId: response.id },
    })
  }

  return response
}

export const getTemplatesForAppointment = async (appointmentId: string, patientId: string) => {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, patientId, ...clinicScope() },
    include: {
      service: { select: { id: true, disciplineId: true } },
    },
  })
  if (!appointment) {
    const err = new Error('Appointment not found') as ApiError
    err.statusCode = 404
    throw err
  }

  const clinicId = appointment.clinicId
  const serviceId = appointment.serviceId
  const disciplineId = appointment.service.disciplineId

  // F1: general forms as before, plus the booked doctor's own intake form.
  // Never the onboarding form, which is per clinic, not per visit.
  const templates = await prisma.formTemplate.findMany({
    where: {
      isActive: true,
      clinicId,
      OR: [
        { kind: 'GENERAL', scope: 'CLINIC', disciplineId: null, serviceId: null },
        { kind: 'GENERAL', scope: 'DISCIPLINE', disciplineId },
        { kind: 'GENERAL', scope: 'SERVICE', serviceId },
        { kind: 'INTAKE', providerId: appointment.providerId },
      ],
    },
    include: {
      discipline: { select: { id: true, name: true } },
      service: { select: { id: true, name: true } },
    },
    orderBy: [{ scope: 'asc' }, { name: 'asc' }],
  })

  return templates
}

export const getPatientPrimaryClinic = async (patientId: string) => {
  return prisma.patientClinicMembership.findFirst({
    where: { patientId, isActive: true, ...clinicScope() },
    select: { clinicId: true },
    orderBy: { updatedAt: 'desc' },
  })
}

export const getResponsesByPatient = async (
  clinicId: string,
  patientId: string,
  skipMembershipCheck: boolean = false
) => {
  if (!skipMembershipCheck) {
    await patientMembershipService.assertPatientBelongsToClinic(patientId, clinicId)
  }
  return prisma.formResponse.findMany({
    where: { clinicId, patientId },
    include: {
      template: { select: { id: true, name: true, scope: true, kind: true, fields: true } },
      appointment: { select: { id: true, startTime: true } },
    },
    orderBy: { createdAt: 'desc' },
  })
}

/**
 * Adds the default patient intake form (CTO-21) to a clinic, once: a clinic
 * that already has a template with that name keeps it. Returns the template.
 */
export const ensureDefaultIntakeTemplate = async (clinicId: string, performedById: string) => {
  const existing = await prisma.formTemplate.findFirst({
    where: { clinicId, name: DEFAULT_INTAKE_TEMPLATE_NAME },
  })
  if (existing) return { template: existing, created: false }
  const template = await createTemplate(
    DEFAULT_INTAKE_TEMPLATE as unknown as CreateTemplateData,
    clinicId,
    performedById
  )
  return { template, created: true }
}

// ── F1: onboarding and per-doctor intake ───────────────────────────────────

/**
 * The clinic's onboarding form, created from the default if it has none
 * (sign-up does this; this covers clinics made before F1 and test fixtures).
 */
export const ensureOnboardingTemplate = async (clinicId: string, performedById: string | null) => {
  const existing = await prisma.formTemplate.findFirst({
    where: { clinicId, kind: 'ONBOARDING', isActive: true },
  })
  if (existing) return { template: existing, created: false }
  try {
    const template = await prisma.formTemplate.create({
      data: {
        clinicId,
        name: DEFAULT_ONBOARDING_TEMPLATE.name,
        description: DEFAULT_ONBOARDING_TEMPLATE.description,
        scope: 'CLINIC',
        kind: 'ONBOARDING',
        fields: DEFAULT_ONBOARDING_TEMPLATE.fields as unknown as Prisma.InputJsonValue,
      },
    })
    await logAudit({
      clinicId,
      entityType: 'FormTemplate',
      entityId: template.id,
      action: 'FORM_TEMPLATE_CREATED',
      newValue: templateAuditSnapshot(template),
      performedById,
    })
    return { template, created: true }
  } catch (e) {
    // Two requests raced to create it: the other one won, use theirs.
    if (!isUniqueViolation(e)) throw e
    const template = await prisma.formTemplate.findFirstOrThrow({
      where: { clinicId, kind: 'ONBOARDING', isActive: true },
    })
    return { template, created: false }
  }
}

/** A doctor's own intake form (on or off), creating the default on first use. */
export const ensureProviderIntakeTemplate = async (
  providerId: string,
  performedById: string | null
) => {
  const provider = await prisma.provider.findFirst({
    where: { id: providerId, ...clinicScope() },
    select: { id: true, clinicId: true },
  })
  if (!provider) throw apiError('Provider not found', 404, 'not_found')
  const existing = await prisma.formTemplate.findFirst({
    where: { clinicId: provider.clinicId, kind: 'INTAKE', providerId },
    orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
  })
  if (existing) return existing
  try {
    const template = await prisma.formTemplate.create({
      data: {
        clinicId: provider.clinicId,
        name: DEFAULT_PROVIDER_INTAKE.name,
        description: DEFAULT_PROVIDER_INTAKE.description,
        scope: 'CLINIC',
        kind: 'INTAKE',
        providerId,
        leadMinutes: DEFAULT_INTAKE_LEAD_MINUTES,
        fields: DEFAULT_PROVIDER_INTAKE.fields as unknown as Prisma.InputJsonValue,
      },
    })
    await logAudit({
      clinicId: provider.clinicId,
      entityType: 'FormTemplate',
      entityId: template.id,
      action: 'FORM_TEMPLATE_CREATED',
      newValue: templateAuditSnapshot(template),
      performedById,
    })
    return template
  } catch (e) {
    if (!isUniqueViolation(e)) throw e
    return prisma.formTemplate.findFirstOrThrow({
      where: { clinicId: provider.clinicId, kind: 'INTAKE', providerId, isActive: true },
    })
  }
}

export interface MyIntakeUpdate {
  name?: string
  description?: string
  fields?: Prisma.InputJsonValue
  leadMinutes?: number
  isActive?: boolean
}

/** The doctor saves their own intake form (fields, lead time, on or off). */
export const updateProviderIntakeTemplate = async (
  providerId: string,
  data: MyIntakeUpdate,
  performedById: string
) => {
  const existing = await ensureProviderIntakeTemplate(providerId, performedById)
  const template = await prisma.formTemplate.update({
    where: { id: existing.id, clinicId: existing.clinicId },
    data: {
      ...(data.name && { name: data.name }),
      ...(data.description !== undefined && { description: data.description }),
      ...(data.fields && { fields: data.fields }),
      ...(data.leadMinutes !== undefined && { leadMinutes: data.leadMinutes }),
      ...(data.isActive !== undefined && { isActive: data.isActive }),
    },
  })
  await logAudit({
    clinicId: existing.clinicId,
    entityType: 'FormTemplate',
    entityId: existing.id,
    action: 'FORM_TEMPLATE_UPDATED',
    oldValue: templateAuditSnapshot(existing),
    newValue: templateAuditSnapshot(template),
    performedById,
  })
  return template
}

export type OnboardingConsent = 'yes' | 'no' | null

export interface OnboardingStatus {
  /** The clinic requires it before a consultation (Clinic.requireOnboardingForm). */
  required: boolean
  completed: boolean
  completedAt: Date | null
  /** The patient's answer to the recording-consent question, if any. */
  consent: OnboardingConsent
  responseId: string | null
}

/**
 * Has this patient completed this clinic's onboarding form? Any onboarding
 * response counts (the clinic edits its form in place, so an answer to an
 * earlier version still stands). The latest answer is the one that counts
 * for consent: staff can update it when a patient changes their mind.
 */
export const getOnboardingStatus = async (
  clinicId: string,
  patientId: string
): Promise<OnboardingStatus> => {
  const [clinic, latest] = await Promise.all([
    prisma.clinic.findFirst({
      where: { id: clinicId },
      select: { requireOnboardingForm: true },
    }),
    prisma.formResponse.findFirst({
      where: { clinicId, patientId, template: { kind: 'ONBOARDING' } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, responses: true },
    }),
  ])
  const answers = (latest?.responses ?? null) as Record<string, unknown> | null
  const raw = answers?.[RECORDING_CONSENT_FIELD_ID]
  return {
    required: clinic?.requireOnboardingForm ?? true,
    completed: !!latest,
    completedAt: latest?.createdAt ?? null,
    consent: raw === 'yes' || raw === 'no' ? raw : null,
    responseId: latest?.id ?? null,
  }
}

/** The room's check: 403 onboarding_incomplete while a required form is missing. */
export const assertOnboardingComplete = async (
  clinicId: string,
  patientId: string
): Promise<OnboardingStatus> => {
  const status = await getOnboardingStatus(clinicId, patientId)
  if (status.required && !status.completed) {
    throw apiError(
      'Onboarding form not completed. The patient needs to fill it in before the consultation.',
      403,
      'onboarding_incomplete'
    )
  }
  return status
}

const templateForClient = (t: {
  id: string
  name: string
  description: string | null
  fields: Prisma.JsonValue
}) => ({ id: t.id, name: t.name, description: t.description, fields: t.fields })

/**
 * "Fill in now": staff go through the onboarding form with the patient. The
 * answers are the patient's (recorded against them) and the audit row says
 * who entered them. A later fill-in replaces the consent answer.
 */
export const submitOnboardingForPatient = async (params: {
  clinicId: string
  patientId: string
  responses: FormAnswers
  performedById: string
}) => {
  await patientMembershipService.assertPatientBelongsToClinic(params.patientId, params.clinicId)
  const { template } = await ensureOnboardingTemplate(params.clinicId, params.performedById)
  assertAnswersMatchTemplate(template.fields, params.responses)
  return submitResponse({
    clinicId: params.clinicId,
    templateId: template.id,
    patientId: params.patientId,
    responses: params.responses as Prisma.InputJsonValue,
    performedById: params.performedById,
    onBehalf: true,
  })
}

/**
 * The room's onboarding card: is this visit's patient onboarded, and the form
 * to fill in now if not. A doctor sees only their own visits (others 404).
 */
export const getOnboardingForAppointment = async (params: {
  appointmentId: string
  clinicId: string
  user: { id: string; role: string }
}) => {
  const appointment = await prisma.appointment.findFirst({
    where: { id: params.appointmentId, clinicId: params.clinicId },
    select: { id: true, patientId: true, provider: { select: { userId: true } } },
  })
  if (!appointment) throw apiError('Appointment not found', 404, 'not_found')
  if (params.user.role === 'PROVIDER' && appointment.provider.userId !== params.user.id) {
    throw apiError('Appointment not found', 404, 'not_found')
  }
  const [{ template }, status] = await Promise.all([
    ensureOnboardingTemplate(params.clinicId, params.user.id),
    getOnboardingStatus(params.clinicId, appointment.patientId),
  ])
  return {
    appointmentId: appointment.id,
    patientId: appointment.patientId,
    status,
    template: templateForClient(template),
  }
}

/** The patient's own onboarding form for a clinic (sign-up step, portal banner). */
export const getMyOnboarding = async (patientId: string, clinicId: string) => {
  await patientMembershipService.assertPatientBelongsToClinic(patientId, clinicId)
  const [{ template }, status, clinic] = await Promise.all([
    ensureOnboardingTemplate(clinicId, null),
    getOnboardingStatus(clinicId, patientId),
    prisma.clinic.findFirst({ where: { id: clinicId }, select: { name: true } }),
  ])
  return {
    clinicId,
    clinicName: clinic?.name ?? null,
    completed: status.completed,
    completedAt: status.completedAt,
    template: templateForClient(template),
  }
}
