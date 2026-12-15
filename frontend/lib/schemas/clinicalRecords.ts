/**
 * Client-side validation for clinical records (F3.2): the mirror of
 * backend/src/validation/clinicalRecordsSchemas.ts. Both suites run the
 * shared cases in shared/validation-cases/clinical-records.json, so the two
 * sides cannot drift without CI failing.
 *
 * Payload schemas validate exactly what is sent to the API. The *FormSchema
 * variants validate the raw form inputs (strings from <input>) with the same
 * limits, so invalid input is blocked before submit.
 */
import { z } from 'zod'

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

const isDateString = (s: string) =>
  /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(s) && !Number.isNaN(Date.parse(s))
const dateString = z.string().trim().refine(isDateString, 'Invalid date')

const goals = z
  .array(z.string().trim().min(1, 'Goal cannot be empty').max(LIMITS.goalMax))
  .max(LIMITS.goalsMax)
  .nullable()
  .optional()

const notes = z.string().max(LIMITS.notesMax).nullable().optional()

const endNotBeforeStart = (d: { startDate?: string; endDate?: string | null }) =>
  !d.startDate || !d.endDate || Date.parse(d.endDate) >= Date.parse(d.startDate)
const endDateRule = { message: 'End date cannot be before start date', path: ['endDate'] }

// ── Treatment plans ────────────────────────────────────────────────────────

export const treatmentPlanCreatePayloadSchema = z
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
  .refine(endNotBeforeStart, endDateRule)

export const treatmentPlanUpdatePayloadSchema = z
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
  .refine(endNotBeforeStart, endDateRule)

/** The plan form's raw inputs (numbers arrive as strings from <input>). */
export const treatmentPlanFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Plan name is required').max(LIMITS.planNameMax),
    disciplineId: z.string().min(1, 'Discipline is required'),
    providerId: z.string().optional(),
    totalSessions: z.coerce
      .number({ error: 'Enter a number' })
      .int('Whole sessions only')
      .min(1, 'At least 1 session required')
      .max(LIMITS.sessionsMax, `At most ${LIMITS.sessionsMax} sessions`),
    sessionsCompleted: z.coerce
      .number()
      .int('Whole sessions only')
      .min(0, 'Cannot be negative')
      .max(LIMITS.sessionsMax)
      .optional(),
    startDate: z.string().min(1, 'Start date is required').refine(isDateString, 'Invalid date'),
    endDate: z.string().optional().or(z.literal('')),
    notes: z.string().max(LIMITS.notesMax, `At most ${LIMITS.notesMax} characters`).optional(),
  })
  .refine((d) => !d.endDate || endNotBeforeStart(d), endDateRule)

/** A goal typed into the plan form before it is added to the list. */
export const goalSchema = z
  .string()
  .trim()
  .min(1, 'Goal cannot be empty')
  .max(LIMITS.goalMax, `At most ${LIMITS.goalMax} characters`)

// ── Prescriptions ──────────────────────────────────────────────────────────

const prescriptionNotes = z
  .string()
  .trim()
  .min(1, 'Prescription notes are required')
  .max(LIMITS.prescriptionNotesMax, `At most ${LIMITS.prescriptionNotesMax} characters`)

export const prescriptionCreatePayloadSchema = z
  .object({ appointmentId: id, patientId: id.optional(), notes: prescriptionNotes })
  .strict()

export const prescriptionFormSchema = z.object({ notes: prescriptionNotes })

// ── Intake form templates ──────────────────────────────────────────────────

export const FORM_FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'checkbox',
  'select',
  /** F9 (H2): read-only text. Heading in `label`, body in `content`. */
  'terms',
] as const

/**
 * CTO-21: a conditional follow-up on a yes/no question. When it's answered
 * Yes (a ticked checkbox, or the select value "yes"), "which ones?" is a
 * multi-select plus "Other" with text. Stored under `<fieldId>__followUp` as
 * `{ selected, other? }`. Same rules as the backend (answerProblems).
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
    required: z.boolean().optional(),
  })
  .strict()

type YesNoCandidate = { type: string; options?: { value: string }[] }
export const isYesNoField = (f: YesNoCandidate) =>
  f.type === 'checkbox' ||
  (f.type === 'select' && (f.options ?? []).some((o) => o.value.toLowerCase() === 'yes'))

export const answeredYes = (f: YesNoCandidate, v: unknown) =>
  f.type === 'checkbox' ? v === true : typeof v === 'string' && v.toLowerCase() === 'yes'

export interface FollowUpAnswer {
  selected: string[]
  other?: string
}

export const formFieldSchema = z
  .object({
    id: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, 'Field id may contain letters, digits, - and _ only'),
    type: z.enum(FORM_FIELD_TYPES),
    label: z.string().trim().min(1, 'Every field needs a label').max(LIMITS.fieldLabelMax),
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
  .array(formFieldSchema)
  .min(1, 'A form needs at least one field')
  .max(LIMITS.templateFieldsMax)
  .refine((fs) => new Set(fs.map((f) => f.id)).size === fs.length, 'Field ids must be unique')
  // F9: terms blocks take no answer, so a form made only of them asks nothing.
  .refine((fs) => fs.some((f) => f.type !== 'terms'), 'A form needs at least one question')

const scopeTargets = (t: {
  scope?: 'CLINIC' | 'DISCIPLINE' | 'SERVICE'
  disciplineId?: string | null
  serviceId?: string | null
}) =>
  t.scope === undefined ||
  (t.scope === 'CLINIC' && !t.disciplineId && !t.serviceId) ||
  (t.scope === 'DISCIPLINE' && !!t.disciplineId) ||
  (t.scope === 'SERVICE' && !!t.serviceId)

// ── F1: form kinds ─────────────────────────────────────────────────────────

export const FORM_KINDS = ['GENERAL', 'ONBOARDING', 'INTAKE'] as const
export type FormKind = (typeof FORM_KINDS)[number]

export const INTAKE_LEAD_MINUTES_MIN = 15
export const INTAKE_LEAD_MINUTES_MAX = 120
export const DEFAULT_INTAKE_LEAD_MINUTES = 30

export const leadMinutesSchema = z
  .number()
  .int('Lead time must be whole minutes')
  .min(INTAKE_LEAD_MINUTES_MIN, `Send it at least ${INTAKE_LEAD_MINUTES_MIN} minutes before`)
  .max(INTAKE_LEAD_MINUTES_MAX, `Send it at most ${INTAKE_LEAD_MINUTES_MAX} minutes before`)

/**
 * The onboarding form's DEFAULT recording-consent question (F9: a clinic may
 * reword the question and both answers, but not what they mean). Mirror of
 * backend/src/config/defaultPatientForms.ts; the shared validation cases pin
 * both copies, so an edit on one side alone fails CI.
 */
export const RECORDING_CONSENT_FIELD_ID = 'recordingConsent'
export const RECORDING_CONSENT_FIELD = {
  id: RECORDING_CONSENT_FIELD_ID,
  type: 'select',
  label:
    'Do you agree to your consultations being recorded so your clinician can write their notes?',
  required: true,
  options: [
    { value: 'yes', label: 'Yes, I agree' },
    { value: 'no', label: 'No, do not record' },
  ],
} as const

/**
 * F9: what a clinic may NOT change about the consent question. Wording is out
 * of the key (label, option labels, placeholder); meaning stays in. Mirror of
 * backend/src/validation/clinicalRecordsSchemas.ts, which carries the full
 * reasoning for each frozen part.
 */
const consentKey = (f: Record<string, unknown>) =>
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

const consentOptionLabels = (f: Record<string, unknown>): string[] =>
  Array.isArray(f.options)
    ? (f.options as { label?: unknown }[]).map((o) => String(o?.label ?? '').trim())
    : []

/**
 * The onboarding form must keep the consent question. Its wording is the
 * clinic's to write; what the answer means is not.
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

/** F9: where a response keeps the consent wording the patient actually saw. */
export const CONSENT_SNAPSHOT_SUFFIX = '__consentShown'

export interface ConsentSnapshot {
  label: string
  options: { value: string; label: string }[]
}

export const formTemplateCreatePayloadSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(LIMITS.templateNameMax),
    description: z.string().max(LIMITS.templateDescriptionMax).optional(),
    scope: z.enum(['CLINIC', 'DISCIPLINE', 'SERVICE']),
    disciplineId: optionalId,
    serviceId: optionalId,
    fields: formFields,
    kind: z.enum(['GENERAL', 'ONBOARDING']).optional(),
  })
  .strict()
  .refine(scopeTargets, {
    message: 'Pick a discipline or service for this scope',
    path: ['scope'],
  })
  .refine((t) => t.kind !== 'ONBOARDING' || t.scope === 'CLINIC', {
    message: 'The onboarding form applies to the whole clinic',
    path: ['scope'],
  })
  .superRefine((t, ctx) => {
    if (t.kind !== 'ONBOARDING') return
    const problem = consentFieldProblem(t.fields)
    if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['fields'] })
  })

/** F1: what a doctor saves from their own intake-form page. */
export const myIntakePayloadSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(LIMITS.templateNameMax).optional(),
    description: z.string().max(LIMITS.templateDescriptionMax).optional(),
    fields: formFields.optional(),
    leadMinutes: leadMinutesSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()

// ── Intake form answers ────────────────────────────────────────────────────

export type FormFieldDefinition = z.infer<typeof formFieldSchema>

const blankToUndefined = (v: unknown) =>
  v === '' || v === null || (typeof v === 'number' && Number.isNaN(v)) ? undefined : v

/** "Required" for a missing answer; zod's default message for any other type error. */
const requiredError = (issue: { input?: unknown }) =>
  issue.input === undefined ? 'Required' : undefined

/**
 * Builds the answer schema for a template, the same rules the API applies
 * (backend answerProblems): required fields answered (blank text counts as
 * unanswered), numbers are numbers, select values among the options, a
 * required checkbox ticked.
 */
export function buildAnswersSchema(fields: FormFieldDefinition[]) {
  const shape: Record<string, z.ZodTypeAny> = {}
  for (const f of fields) {
    // F9: a terms block has no control and no answer. Without this the final
    // `else` below would make it a required text answer the patient cannot fill.
    if (f.type === 'terms') continue
    if (f.type === 'checkbox') {
      shape[f.id] = f.required
        ? z.boolean().refine((v) => v === true, 'Required')
        : z.boolean().optional()
    } else if (f.type === 'number') {
      // zod 4 numbers already reject NaN and ±Infinity (zod 3 needed .finite()).
      const num = z.number({ error: (issue) => requiredError(issue) ?? 'Enter a number' })
      shape[f.id] = z.preprocess(
        (v) => {
          const b = blankToUndefined(v)
          return typeof b === 'string' ? Number(b) : b
        },
        f.required ? num : num.optional()
      )
    } else if (f.type === 'select') {
      const values = (f.options ?? []).map((o) => o.value)
      const pick = z
        .string({ error: requiredError })
        .refine((v) => values.includes(v), 'Choose one of the options')
      shape[f.id] = z.preprocess(blankToUndefined, f.required ? pick : pick.optional())
    } else {
      const text = z
        .string({ error: requiredError })
        .max(LIMITS.answerMax, `At most ${LIMITS.answerMax} characters`)
      shape[f.id] = f.required
        ? text.refine((v) => v.trim().length > 0, 'Required')
        : text.optional()
    }
  }
  for (const f of fields) {
    if (!f.followUp) continue
    shape[`${f.id}${FOLLOW_UP_SUFFIX}`] = z
      .object({
        selected: z.array(z.string()).max(LIMITS.optionsMax),
        other: z.string().max(LIMITS.answerMax).optional(),
      })
      .nullable()
      .optional()
  }
  return z.object(shape).superRefine((answers, ctx) => {
    for (const f of fields) {
      const fu = f.followUp
      if (!fu) continue
      const key = `${f.id}${FOLLOW_UP_SUFFIX}`
      const value = answers[key] as FollowUpAnswer | null | undefined
      const selected = value?.selected ?? []
      const other = value?.other?.trim() ?? ''
      const issue = (message: string) => ctx.addIssue({ code: 'custom', path: [key], message })
      if (!answeredYes(f, answers[f.id])) {
        if (selected.length || other) issue('Only when the answer is Yes')
        continue
      }
      const allowed = new Set(fu.options.map((o) => o.value))
      if (selected.some((v) => !allowed.has(v))) issue('Choose from the listed options')
      if (other && !fu.allowOther) issue("This question doesn't take free text")
      if (fu.required !== false && selected.length === 0 && !other) issue('Tell us which')
    }
  })
}
