/**
 * F1: the patient forms every clinic and doctor start from.
 *
 *  - ONBOARDING: filled once per clinic, at registration or before the first
 *    consultation. It always carries the recording-consent question, which a
 *    clinic can't remove. F9: the wording below is the DEFAULT, not the
 *    required, wording: a clinic may reword the question and both answers, but
 *    not what the answers mean (see consentFieldProblem). A long consent notice
 *    does not belong in the question's own label, which shares the
 *    200-character cap with every other field label; the patient terms and
 *    conditions are a static page the form links to, the same for every
 *    clinic. The rest is the CTO-21 health history.
 *  - INTAKE: one per doctor, sent before every visit after the first. Each
 *    doctor starts from this short default and edits it.
 *
 * The frontend mirrors RECORDING_CONSENT_FIELD in lib/schemas/clinicalRecords.ts;
 * the shared validation cases pin both copies to the same definition.
 */
import { DEFAULT_INTAKE_TEMPLATE } from './defaultIntakeTemplate'

export const RECORDING_CONSENT_FIELD_ID = 'recordingConsent'

/** The locked consent question. Yes or No; No completes onboarding but declines recording. */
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

/** The CTO-21 health-history questions, reused from the original intake default. */
const healthHistory = DEFAULT_INTAKE_TEMPLATE.fields.filter((f) => f.id !== 'reason')

export const DEFAULT_ONBOARDING_TEMPLATE_NAME = 'Patient registration'

export const DEFAULT_ONBOARDING_TEMPLATE = {
  name: DEFAULT_ONBOARDING_TEMPLATE_NAME,
  description: 'Filled once, before your first visit.',
  scope: 'CLINIC' as const,
  kind: 'ONBOARDING' as const,
  fields: [...healthHistory, RECORDING_CONSENT_FIELD],
}

/** Minutes before a visit a doctor's intake form is sent, unless they change it. */
export const DEFAULT_INTAKE_LEAD_MINUTES = 30
export const INTAKE_LEAD_MINUTES_MIN = 15
export const INTAKE_LEAD_MINUTES_MAX = 120

export const DEFAULT_PROVIDER_INTAKE_NAME = 'Before your visit'

export const DEFAULT_PROVIDER_INTAKE = {
  name: DEFAULT_PROVIDER_INTAKE_NAME,
  description: 'A few questions before your appointment.',
  fields: [
    {
      id: 'reason',
      type: 'textarea',
      label: 'What would you like to discuss at this visit?',
      required: true,
    },
    { id: 'newSymptoms', type: 'textarea', label: 'Any new symptoms since your last visit?' },
    {
      id: 'medicineChanges',
      type: 'textarea',
      label: 'Have any of your medicines changed since your last visit?',
    },
  ],
}
