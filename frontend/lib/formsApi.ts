import api from './api'

export interface FormFieldDefinition {
  id: string
  /** F9: `terms` is read, not answered. Its body lives in `content`. */
  type: 'text' | 'textarea' | 'number' | 'checkbox' | 'select' | 'terms'
  label: string
  required?: boolean
  options?: { value: string; label: string }[]
  placeholder?: string
  /** F9: the text of a terms block. Only a terms block has one. */
  content?: string
  /** CTO-21: asked when this yes/no question is answered Yes. */
  followUp?: {
    label: string
    options: { value: string; label: string }[]
    allowOther?: boolean
    required?: boolean
  }
}

export type FormScope = 'CLINIC' | 'DISCIPLINE' | 'SERVICE'

/**
 * F1: ONBOARDING is the clinic's one-time registration form (with the
 * recording-consent question); INTAKE is a doctor's own form, sent before
 * visits after the first; GENERAL is everything else.
 */
export type FormKind = 'GENERAL' | 'ONBOARDING' | 'INTAKE'

export interface FormTemplate {
  id: string
  name: string
  description: string | null
  scope: FormScope
  fields: FormFieldDefinition[]
  isActive: boolean
  kind?: FormKind
  providerId?: string | null
  /** INTAKE: minutes before the visit the form is sent. */
  leadMinutes?: number | null
  discipline?: { id: string; name: string } | null
  service?: { id: string; name: string } | null
  provider?: { id: string; firstName: string; lastName: string } | null
  createdAt: string
}

export interface CreateTemplatePayload {
  name: string
  description?: string
  scope: FormScope
  disciplineId?: string
  serviceId?: string
  fields: FormFieldDefinition[]
  kind?: 'GENERAL' | 'ONBOARDING'
}

export const listTemplates = async (): Promise<FormTemplate[]> => {
  const { data } = await api.get<{
    success: boolean
    data: { templates: FormTemplate[] }
  }>('/forms/templates')
  return data.data.templates
}

export const createTemplate = async (payload: CreateTemplatePayload): Promise<FormTemplate> => {
  const { data } = await api.post<{
    success: boolean
    data: { template: FormTemplate }
  }>('/forms/templates', payload)
  return data.data.template
}

/** CTO-21: add the default patient intake form (idempotent). */
export const addDefaultIntakeTemplate = async (): Promise<{
  template: FormTemplate
  created: boolean
}> => {
  const { data } = await api.post<{
    success: boolean
    data: { template: FormTemplate; created: boolean }
  }>('/forms/templates/default', {})
  return data.data
}

export const updateTemplate = async (
  id: string,
  payload: Partial<CreateTemplatePayload>
): Promise<FormTemplate> => {
  const { data } = await api.put<{
    success: boolean
    data: { template: FormTemplate }
  }>(`/forms/templates/${id}`, payload)
  return data.data.template
}

export const disableTemplate = async (id: string): Promise<void> => {
  await api.delete(`/forms/templates/${id}`)
}

export interface FormResponsePayload {
  templateId: string
  patientId: string
  appointmentId?: string
  responses: Record<string, unknown>
}

export const submitFormResponse = async (payload: FormResponsePayload) => {
  const { data } = await api.post<{ success: boolean; data: { response: unknown } }>(
    '/forms/respond',
    payload
  )
  return data.data
}

export interface FormResponseItem {
  id: string
  templateId: string
  appointmentId: string | null
  responses: Record<string, unknown>
  createdAt: string
  template: { id: string; name: string; scope: string; kind?: FormKind }
  appointment?: { id: string; startTime: string }
}

export const getPatientForms = async (
  patientId: string,
  clinicId?: string
): Promise<FormResponseItem[]> => {
  const params = clinicId ? `?clinicId=${clinicId}` : ''
  const { data } = await api.get<{
    success: boolean
    data: { responses: FormResponseItem[] }
  }>(`/forms/patient/${patientId}${params}`)
  return data.data.responses
}

export const getTemplatesForAppointment = async (
  appointmentId: string
): Promise<FormTemplate[]> => {
  const { data } = await api.get<{
    success: boolean
    data: { templates: FormTemplate[] }
  }>(`/forms/templates/for-appointment/${appointmentId}`)
  return data.data.templates
}

// ── F1: onboarding and doctor intake forms ───────────────────────────────

export interface OnboardingStatus {
  /** The clinic requires it before a consultation. */
  required: boolean
  completed: boolean
  completedAt: string | null
  /** The recording-consent answer. */
  consent: 'yes' | 'no' | null
  responseId: string | null
}

/** Add the default onboarding form (idempotent). */
export const addDefaultOnboardingTemplate = async (): Promise<{
  template: FormTemplate
  created: boolean
}> => {
  const { data } = await api.post<{
    success: boolean
    data: { template: FormTemplate; created: boolean }
  }>('/forms/templates/onboarding/default', {})
  return data.data
}

/** A doctor's own intake form (made from the default on first use). */
export const getMyIntake = async (): Promise<FormTemplate> => {
  const { data } = await api.get<{ success: boolean; data: { template: FormTemplate } }>(
    '/forms/my-intake'
  )
  return data.data.template
}

export interface MyIntakePayload {
  name?: string
  description?: string
  fields?: FormFieldDefinition[]
  leadMinutes?: number
  isActive?: boolean
}

export const updateMyIntake = async (payload: MyIntakePayload): Promise<FormTemplate> => {
  const { data } = await api.put<{ success: boolean; data: { template: FormTemplate } }>(
    '/forms/my-intake',
    payload
  )
  return data.data.template
}

export interface AppointmentOnboarding {
  appointmentId: string
  patientId: string
  status: OnboardingStatus
  template: FormTemplate
}

/** For the consultation room: the visit's patient's onboarding status and form. */
export const getOnboardingForAppointment = async (
  appointmentId: string
): Promise<AppointmentOnboarding> => {
  const { data } = await api.get<{ success: boolean; data: AppointmentOnboarding }>(
    `/forms/onboarding/appointment/${appointmentId}`
  )
  return data.data
}

/** "Fill in now": staff enter the onboarding answers with the patient. */
export const submitOnboardingForPatient = async (
  patientId: string,
  responses: Record<string, unknown>
) => {
  const { data } = await api.post<{
    success: boolean
    data: { response: { id: string; createdAt: string } }
  }>(`/forms/onboarding/patient/${patientId}`, { responses })
  return data.data.response
}

export interface SendFormResult {
  /** sms, email or log (log = nothing was sent). */
  channel: string
  sent: boolean
  /** Only when nothing could be sent: staff pass the link on themselves. */
  link?: string
}

/** "Send to patient": text or e-mail the onboarding form link. */
export const sendOnboardingToPatient = async (patientId: string): Promise<SendFormResult> => {
  const { data } = await api.post<{ success: boolean; data: SendFormResult }>(
    `/forms/onboarding/patient/${patientId}/send`,
    {}
  )
  return data.data
}

export interface MyOnboarding {
  clinicId: string
  clinicName: string
  completed: boolean
  completedAt: string | null
  template: FormTemplate
}

/** The signed-in patient's onboarding form for a clinic. */
export const getMyOnboarding = async (clinicId?: string): Promise<MyOnboarding> => {
  const qs = clinicId ? `?clinicId=${encodeURIComponent(clinicId)}` : ''
  const { data } = await api.get<{ success: boolean; data: MyOnboarding }>(
    `/forms/onboarding/me${qs}`
  )
  return data.data
}

// ── F1: form links (/forms/open?t=...) ───────────────────────────────────

export interface FormLinkPreview {
  clinicName: string
  kind: FormKind
  status: 'open' | 'completed' | 'expired'
  startsAt: string | null
  timezone: string | null
  /** A staff-made patient still has to set up their account. */
  needsAccountSetup: boolean
  /** Their sign-in e-mail is a placeholder: they choose one. */
  needsEmail: boolean
  /** Only while the account still needs setting up, to greet them. */
  name?: string
}

export const previewFormLink = async (token: string): Promise<FormLinkPreview> => {
  const { data } = await api.post<{ success: boolean; data: FormLinkPreview }>(
    '/form-links/preview',
    { token }
  )
  return data.data
}

export const activateFromFormLink = async (payload: {
  token: string
  email?: string
  password: string
}): Promise<{ email: string }> => {
  const { data } = await api.post<{ success: boolean; data: { email: string } }>(
    '/form-links/activate',
    payload
  )
  return data.data
}

export interface OpenedFormLink {
  clinicId: string
  clinicName: string
  kind: FormKind
  appointmentId: string | null
  startsAt: string | null
  timezone: string | null
  template: FormTemplate
}

export const openFormLink = async (token: string): Promise<OpenedFormLink> => {
  const { data } = await api.post<{ success: boolean; data: OpenedFormLink }>('/form-links/open', {
    token,
  })
  return data.data
}

export const submitFormLink = async (token: string, responses: Record<string, unknown>) => {
  const { data } = await api.post<{ success: boolean; data: unknown }>('/form-links/submit', {
    token,
    responses,
  })
  return data.data
}
