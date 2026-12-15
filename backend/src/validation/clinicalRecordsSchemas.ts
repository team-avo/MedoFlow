/**
 * Request validation for clinical records (B3.3): treatment plans,
 * prescriptions, intake form templates and responses.
 *
 * The frontend mirrors these rules in frontend/lib/schemas/clinicalRecords.ts;
 * both test suites run the shared cases in
 * shared/validation-cases/clinical-records.json, so a rule that drifts on
 * either side fails CI (F3.2 parity).
 */
import { z } from 'zod'
import type { ApiError } from '../types/errors'
import {
  INTAKE_LEAD_MINUTES_MAX,
  INTAKE_LEAD_MINUTES_MIN,
  RECORDING_CONSENT_FIELD,
  RECORDING_CONSENT_FIELD_ID,
} from '../config/defaultPatientForms'

export const LIMITS = {
  idMax: 64,
  planNameMax: 200,
  sessionsMax: 500,
  goalsMax: 50,
  goalMax: 500,
  notesMax: 5000,
  prescriptionNotesMax: 5000,
  templateNameMax: 200,
  templateDescriptionMax: 1000,
  templateFieldsMax: 100,
  fieldLabelMax: 200,
  optionsMax: 100,
  answerMax: 5000,
  /** F9: the body of a terms block, which a patient reads rather than answers. */
  fieldContentMax: 5000,
} as const

const id = z.string().trim().min(1).max(LIMITS.idMax)
const optionalId = id.optional().nullable()

/** YYYY-MM-DD or a full ISO timestamp. */
const dateString = z
  .string()
  .trim()
  .refine(
    (s) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s) && !Number.isNaN(Date.parse(s)),
    'Invalid date'
  )

const goals = z
  .array(z.string().trim().min(1, 'Goal cannot be empty').max(LIMITS.goalMax))
  .max(LIMITS.goalsMax)
  .nullable()
  .optional()

const notes = z.string().max(LIMITS.notesMax).nullable().optional()

const endNotBeforeStart = (d: { startDate?: string; endDate?: string | null }) =>
  !d.startDate || !d.endDate || Date.parse(d.endDate) >= Date.parse(d.startDate)

// ── Treatment plans ────────────────────────────────────────────────────────

export const treatmentPlanCreateSchema = z
  .object({
    patientId: id,
    providerId: id.optional(),
    disciplineId: id,
    name: z.string().trim().min(1, 'Plan name is required').max(LIMITS.planNameMax),
    totalSessions: z.number().int().min(1, 'At least 1 session required').max(LIMITS.sessionsMax),
    startDate: dateString,
    endDate: dateString.nullable().optional(),
    goals,
    notes,
  })
  .strict()
  .refine(endNotBeforeStart, { message: 'End date cannot be before start date', path: ['endDate'] })

export const treatmentPlanUpdateSchema = z
  .object({
    name: z.string().trim().min(1, 'Plan name is required').max(LIMITS.planNameMax).optional(),
    totalSessions: z.number().int().min(1).max(LIMITS.sessionsMax).optional(),
    sessionsCompleted: z.number().int().min(0).max(LIMITS.sessionsMax).optional(),
    startDate: dateString.optional(),
    endDate: dateString.nullable().optional(),
    goals,
    notes,
  })
  .strict()
  .refine(endNotBeforeStart, { message: 'End date cannot be before start date', path: ['endDate'] })

// ── Prescriptions ──────────────────────────────────────────────────────────

export const prescriptionCreateSchema = z
  .object({
    appointmentId: id,
    patientId: id.optional(),
    notes: z
      .string()
      .trim()
      .min(1, 'Prescription notes are required')
      .max(LIMITS.prescriptionNotesMax),
  })
  .strict()

// ── Intake form templates ──────────────────────────────────────────────────

export const FORM_FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'checkbox',
  'select',
  /**
   * F9 (H2): a block of text the patient reads and does not answer. Its `label`
   * is a short heading; the body lives in `content`, which only this type has.
   * No answer is ever stored for it, and answering one is rejected.
   */
  'terms',
] as const

/**
 * A conditional follow-up (CTO-21): when a yes/no question is answered Yes
 * (a ticked checkbox, or the select value "yes"), the patient picks which
 * ones from a list, plus "Other" with free text. The answer is stored under
 * `<fieldId>__followUp` as `{ selected: string[], other?: string }`, inside
 * the same field-encrypted responses as every other answer.
 */
export const FOLLOW_UP_SUFFIX = '__followUp'

const followUpSchema = z
  .object({
    label: z.string().trim().min(1, 'Follow-up label is required').max(LIMITS.fieldLabelMax),
    options: z
      .array(
        z.object({
          value: z.string().trim().min(1).max(LIMITS.fieldLabelMax),
          label: z.string().trim().min(1).max(LIMITS.fieldLabelMax),
        })
      )
      .min(1, 'A follow-up needs at least one option')
      .max(LIMITS.optionsMax),
    allowOther: z.boolean().optional(),
    /** Default true: a Yes must say which. */
    required: z.boolean().optional(),
  })
  .strict()

type YesNoCandidate = { type: string; options?: { value: string }[] }
const isYesNoField = (f: YesNoCandidate) =>
  f.type === 'checkbox' ||
  (f.type === 'select' && (f.options ?? []).some((o) => o.value.toLowerCase() === 'yes'))

/** True when the answer to a yes/no field is Yes. */
export const answeredYes = (f: YesNoCandidate, v: unknown) =>
  f.type === 'checkbox' ? v === true : typeof v === 'string' && v.toLowerCase() === 'yes'

const formField = z
  .object({
    id: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Field id may contain letters, digits, - and _ only'),
    type: z.enum(FORM_FIELD_TYPES),
    label: z.string().trim().min(1, 'Field label is required').max(LIMITS.fieldLabelMax),
    required: z.boolean().optional(),
    placeholder: z.string().max(LIMITS.fieldLabelMax).optional(),
    options: z
      .array(
        z.object({
          value: z.string().trim().min(1).max(LIMITS.fieldLabelMax),
          label: z.string().trim().min(1).max(LIMITS.fieldLabelMax),
        })
      )
      .max(LIMITS.optionsMax)
      .optional(),
    followUp: followUpSchema.optional(),
    /** F9: the body of a terms block. Only a terms block has one. */
    content: z.string().trim().min(1).max(LIMITS.fieldContentMax).optional(),
  })
  .refine((f) => f.type !== 'select' || (f.options?.length ?? 0) > 0, {
    message: 'A select field needs at least one option',
    path: ['options'],
  })
  .refine((f) => !f.followUp || isYesNoField(f), {
    message: 'A follow-up needs a checkbox or a select with a "yes" option',
    path: ['followUp'],
  })
  .refine((f) => f.type !== 'terms' || (f.content?.trim().length ?? 0) > 0, {
    message: 'A terms block needs its text',
    path: ['content'],
  })
  .refine((f) => f.type === 'terms' || f.content === undefined, {
    message: 'Only a terms block has text',
    path: ['content'],
  })
  .refine(
    (f) =>
      f.type !== 'terms' ||
      (!f.required && f.placeholder === undefined && !f.options && !f.followUp),
    {
      message: 'A terms block is read-only: it takes no answer',
      path: ['type'],
    }
  )

const formFields = z
  .array(formField)
  .min(1, 'A form needs at least one field')
  .max(LIMITS.templateFieldsMax)
  .refine((fs) => new Set(fs.map((f) => f.id)).size === fs.length, 'Field ids must be unique')
  // F9: terms blocks take no answer, so a form made only of them asks nothing.
  .refine((fs) => fs.some((f) => f.type !== 'terms'), 'A form needs at least one question')

const scope = z.enum(['CLINIC', 'DISCIPLINE', 'SERVICE'])

const scopeTargets = (t: {
  scope?: 'CLINIC' | 'DISCIPLINE' | 'SERVICE'
  disciplineId?: string | null
  serviceId?: string | null
}) =>
  t.scope === undefined ||
  (t.scope === 'CLINIC' && !t.disciplineId && !t.serviceId) ||
  (t.scope === 'DISCIPLINE' && !!t.disciplineId) ||
  (t.scope === 'SERVICE' && !!t.serviceId)

const scopeMessage = {
  message: 'CLINIC scope takes no target; DISCIPLINE needs disciplineId; SERVICE needs serviceId',
  path: ['scope'],
}

// ── F1: form kinds ─────────────────────────────────────────────────────────

export const FORM_KINDS = ['GENERAL', 'ONBOARDING', 'INTAKE'] as const
export type FormKindValue = (typeof FORM_KINDS)[number]

/** Minutes before a visit a doctor's intake form is sent. */
export const leadMinutesSchema = z
  .number()
  .int('Lead time must be whole minutes')
  .min(INTAKE_LEAD_MINUTES_MIN, `Send it at least ${INTAKE_LEAD_MINUTES_MIN} minutes before`)
  .max(INTAKE_LEAD_MINUTES_MAX, `Send it at most ${INTAKE_LEAD_MINUTES_MAX} minutes before`)

/**
 * F9: the part of the recording-consent question a clinic may NOT change.
 *
 * The wording is the clinic's, so `label`, the option `label`s and
 * `placeholder` are all out of the key. Everything that carries meaning stays
 * in, and each for a concrete reason:
 *
 *   id            formService.getOnboardingStatus reads the answer by this id
 *   type select   the consent read only ever matches a select's 'yes'/'no'
 *   required      an unanswered consent lands as null, and getConsentState
 *                 then falls through to BOOKING / PROVIDER_ATTESTED_VERBAL, so
 *                 "no answer" would silently become "may record"
 *   option values, their order and their count: 'yes' and 'no' ARE the signal
 *   followUp      must stay absent; a follow-up here would store a key under
 *                 recordingConsent__followUp that nothing downstream reads
 */
const consentKey = (f: {
  id?: unknown
  type?: unknown
  required?: unknown
  options?: unknown
  followUp?: unknown
}) =>
  JSON.stringify([
    f.id,
    f.type,
    f.required === true,
    Array.isArray(f.options)
      ? (f.options as { value?: unknown }[]).map((o) => o?.value)
      : f.options,
    f.followUp,
  ])

const CONSENT_KEY = consentKey(RECORDING_CONSENT_FIELD as unknown as Record<string, unknown>)

/** A value only when it really is a string: anything else is not wording. */
const asText = (v: unknown): string => (typeof v === 'string' ? v : '')

const consentOptionLabels = (f: Record<string, unknown>): string[] =>
  Array.isArray(f.options)
    ? (f.options as { label?: unknown }[]).map((o) => asText(o?.label).trim())
    : []

/**
 * F1 / F9: an onboarding form must carry the recording-consent question. Its
 * wording is the clinic's to write; what the answer MEANS is not. Returns the
 * problem, or null.
 */
export function consentFieldProblem(fields: unknown): string | null {
  const list = Array.isArray(fields) ? (fields as Record<string, unknown>[]) : []
  const field = list.find((f) => f && f.id === RECORDING_CONSENT_FIELD_ID)
  if (!field) return 'The onboarding form must keep the recording-consent question'
  if (consentKey(field) !== CONSENT_KEY)
    return "The recording-consent question can be reworded, but its Yes/No answers can't be changed"
  const labels = consentOptionLabels(field)
  if (labels.some((l) => l.length === 0)) return 'Both recording-consent answers need wording'
  if (new Set(labels).size !== labels.length) return 'The Yes and No answers must read differently'
  return null
}

/**
 * F9: the suffix under which a response keeps the consent wording the patient
 * actually saw. A sibling of the answer itself, inside the same field-encrypted
 * document, so no migration and no new encrypted column.
 */
export const CONSENT_SNAPSHOT_SUFFIX = '__consentShown'

export interface ConsentSnapshot {
  label: string
  options: { value: string; label: string }[]
}

/**
 * F9: pin the consent wording this patient agreed to.
 *
 * Called from formService.submitResponse, with the template the server itself
 * loaded, AFTER answerProblems has run. It overwrites any snapshot in the
 * payload, and must: the submit schemas validate `responses` as an open record,
 * so a client can put this key in the body, and the answers validator rejects
 * it (see answerProblems) precisely so it can only ever come from here.
 *
 * The option labels are captured as well as the question. They have to be: a
 * clinic may word the two answers, so it could label the 'yes' option as a
 * refusal and the stored 'yes' would mean the opposite of what the patient
 * clicked. Nothing downstream can detect that, and this snapshot is the only
 * thing that makes it provable afterwards.
 */
export function stampConsentWording(
  kind: unknown,
  fields: unknown,
  responses: Record<string, unknown>
): Record<string, unknown> {
  if (kind !== 'ONBOARDING') return responses
  const list = Array.isArray(fields) ? (fields as Record<string, unknown>[]) : []
  const field = list.find((f) => f && f.id === RECORDING_CONSENT_FIELD_ID)
  if (!field) return responses
  if (responses[RECORDING_CONSENT_FIELD_ID] === undefined) return responses
  const snapshot: ConsentSnapshot = {
    label: asText(field.label),
    options: Array.isArray(field.options)
      ? (field.options as { value?: unknown; label?: unknown }[]).map((o) => ({
          value: asText(o?.value),
          label: asText(o?.label),
        }))
      : [],
  }
  return {
    ...responses,
    [`${RECORDING_CONSENT_FIELD_ID}${CONSENT_SNAPSHOT_SUFFIX}`]: snapshot,
  }
}

export const formTemplateCreateSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(LIMITS.templateNameMax),
    description: z.string().max(LIMITS.templateDescriptionMax).optional(),
    scope,
    disciplineId: optionalId,
    serviceId: optionalId,
    fields: formFields,
    /** INTAKE forms belong to a doctor and are made from their own page (/forms/my-intake). */
    kind: z.enum(['GENERAL', 'ONBOARDING']).optional(),
  })
  .strict()
  .refine(scopeTargets, scopeMessage)
  .refine((t) => t.kind !== 'ONBOARDING' || t.scope === 'CLINIC', {
    message: 'The onboarding form applies to the whole clinic',
    path: ['scope'],
  })
  .superRefine((t, ctx) => {
    if (t.kind !== 'ONBOARDING') return
    const problem = consentFieldProblem(t.fields)
    if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['fields'] })
  })

export const formTemplateUpdateSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(LIMITS.templateNameMax).optional(),
    description: z.string().max(LIMITS.templateDescriptionMax).optional(),
    scope: scope.optional(),
    disciplineId: optionalId,
    serviceId: optionalId,
    fields: formFields.optional(),
    /** INTAKE only; checked against the stored kind in the service. */
    leadMinutes: leadMinutesSchema.optional(),
  })
  .strict()

/** F1: a doctor edits their own intake form. */
export const myIntakeUpdateSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(LIMITS.templateNameMax).optional(),
    description: z.string().max(LIMITS.templateDescriptionMax).optional(),
    fields: formFields.optional(),
    leadMinutes: leadMinutesSchema.optional(),
    /** "Send before visits": off keeps the form but stops the texts. */
    isActive: z.boolean().optional(),
  })
  .strict()

// ── Intake form responses ──────────────────────────────────────────────────

const followUpAnswer = z
  .object({
    selected: z.array(z.string().max(LIMITS.fieldLabelMax)).max(LIMITS.optionsMax),
    other: z.string().max(LIMITS.answerMax).optional(),
  })
  .strict()

const answer = z.union([
  z.string().max(LIMITS.answerMax),
  z.number().finite(),
  z.boolean(),
  z.null(),
  followUpAnswer,
])

const answersRecord = z
  .record(z.string().max(64), answer)
  .refine((r) => Object.keys(r).length <= LIMITS.templateFieldsMax, 'Too many answers')

/** F1: staff fill in the onboarding form with the patient ("Fill in now"). */
export const onboardingStaffSubmitSchema = z.object({ responses: answersRecord }).strict()

/** F1: a form link. The token is 64 hex characters; anything else is simply not valid. */
const linkToken = z.string().trim().min(1).max(128)

export const formLinkTokenSchema = z.object({ token: linkToken }).strict()

export const formLinkSubmitSchema = z
  .object({ token: linkToken, responses: answersRecord })
  .strict()

export const formLinkActivateSchema = z
  .object({
    token: linkToken,
    /** Only for a patient whose sign-in address is a walk-in placeholder. */
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254).optional(),
    password: z.string().min(8, 'Use at least 8 characters').max(128, 'Use at most 128 characters'),
  })
  .strict()

export const formResponseSubmitSchema = z
  .object({
    templateId: id,
    appointmentId: optionalId,
    /** Legacy clients send it; it must be the caller (checked in the controller). */
    patientId: id.optional(),
    responses: z
      .record(z.string().max(64), answer)
      .refine((r) => Object.keys(r).length <= LIMITS.templateFieldsMax, 'Too many answers'),
  })
  .strict()

export type FormFieldDefinition = z.infer<typeof formField>
export type FollowUpAnswer = { selected: string[]; other?: string }
export type FormAnswers = Record<string, string | number | boolean | null | FollowUpAnswer>

/**
 * Checks answers against the template's field definitions: every required
 * field answered, every answer of the right type, select values among the
 * options, and no answers for fields the template does not have. Returns the
 * problems (empty when valid). Shared rule set with the frontend's
 * buildZodSchema (DynamicFormRenderer).
 */
export function answerProblems(fields: FormFieldDefinition[], answers: FormAnswers): string[] {
  const problems: string[] = []
  // F9: a terms block's id is deliberately NOT known, so answering one is
  // rejected. Nor is the consent-wording snapshot key: a client must never be
  // able to supply it. The server stamps that key AFTER validation, in
  // formService.submitResponse, so a stored response legitimately carries a key
  // this function would reject. That is safe only because nothing ever
  // re-validates a stored FormResponse; a future job that did would fail every
  // onboarding response ever submitted.
  const known = new Set(fields.filter((f) => f.type !== 'terms').map((f) => f.id))
  for (const f of fields) if (f.followUp) known.add(`${f.id}${FOLLOW_UP_SUFFIX}`)
  for (const key of Object.keys(answers)) {
    if (!known.has(key)) problems.push(`Unknown field "${key}"`)
  }
  for (const f of fields) {
    // Nothing is ever asked of a terms block, so nothing can be wrong with it.
    if (f.type === 'terms') continue
    if (f.followUp) problems.push(...followUpProblems(f, answers))
    const v = answers[f.id]
    const empty = v === undefined || v === null || v === ''
    if (f.type === 'checkbox') {
      if (!empty && typeof v !== 'boolean') problems.push(`${f.label} must be true or false`)
      else if (f.required && v !== true) problems.push(`${f.label} is required`)
      continue
    }
    if (empty) {
      if (f.required) problems.push(`${f.label} is required`)
      continue
    }
    if (f.type === 'number') {
      if (typeof v !== 'number') problems.push(`${f.label} must be a number`)
    } else if (typeof v !== 'string') {
      problems.push(`${f.label} must be text`)
    } else if (f.type === 'select' && !(f.options ?? []).some((o) => o.value === v)) {
      problems.push(`${f.label} must be one of the listed options`)
    } else if (v.trim() === '' && f.required) {
      problems.push(`${f.label} is required`)
    }
  }
  return problems
}

/** CTO-21: a Yes must say which (when required); a No carries no follow-up. */
function followUpProblems(f: FormFieldDefinition, answers: FormAnswers): string[] {
  const fu = f.followUp!
  const raw = answers[`${f.id}${FOLLOW_UP_SUFFIX}`]
  const given = raw !== undefined && raw !== null
  if (given && (typeof raw !== 'object' || !Array.isArray(raw.selected))) {
    return [`${fu.label} must be a list`]
  }
  const value = raw as FollowUpAnswer | null | undefined
  const selected = value?.selected ?? []
  const other = value?.other?.trim() ?? ''
  if (!answeredYes(f, answers[f.id])) {
    return selected.length || other ? [`${fu.label} applies only when the answer is Yes`] : []
  }
  const problems: string[] = []
  const allowed = new Set(fu.options.map((o) => o.value))
  if (selected.some((s) => !allowed.has(s))) {
    problems.push(`${fu.label} must be among the listed options`)
  }
  if (other && !fu.allowOther) problems.push(`${fu.label} doesn't take free text`)
  if (fu.required !== false && selected.length === 0 && !other) {
    problems.push(`${fu.label} is required`)
  }
  return problems
}

/** Throws a 400 when answers do not satisfy the template. */
export function assertAnswersMatchTemplate(fieldsJson: unknown, answers: FormAnswers): void {
  const parsed = z.array(formField).safeParse(fieldsJson)
  const problems = parsed.success ? answerProblems(parsed.data, answers) : []
  if (problems.length > 0) {
    const err = new Error(problems.join(', ')) as ApiError
    err.statusCode = 400
    err.code = 'validation_error'
    throw err
  }
}

export const idParamsSchema = z.object({ id })
export const patientIdParamsSchema = z.object({ patientId: id })
export const appointmentIdParamsSchema = z.object({ appointmentId: id })
export const clinicIdQuerySchema = z.object({ clinicId: id.optional() })
