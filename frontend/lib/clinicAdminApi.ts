import api from './api'

export interface ClinicAdminSummary {
  id: string
  name: string
  email: string
  subscriptionPlan: string
  /** F1: the consultation room waits for the patient's onboarding form. */
  requireOnboardingForm?: boolean
  /** F11: ask the patient to pay before the visit. Never blocks the visit. */
  collectPaymentBeforeVisit?: boolean
  /** F11: hours before the visit to send the link. Null sends it at booking. */
  paymentLinkLeadHours?: number | null
  launchLocation: {
    id: string
    name: string
    address: string | null
    timezone: string
  } | null
  stats: {
    providerCount: number
    staffCount: number
    locationCount: number
  }
}

export interface ClinicSetupPayload {
  name: string
  email: string
  location: {
    id?: string
    name: string
    address?: string
    timezone: string
  }
}

export const getCurrentClinic = async (): Promise<ClinicAdminSummary | null> => {
  const { data } = await api.get<{
    success: boolean
    data: { clinic: ClinicAdminSummary | null }
  }>('/clinics/current')
  return data.data.clinic
}

export const setupClinic = async (payload: ClinicSetupPayload): Promise<ClinicAdminSummary> => {
  const { data } = await api.post<{
    success: boolean
    data: { clinic: ClinicAdminSummary }
  }>('/clinics/setup', payload)
  return data.data.clinic
}

export const updateClinic = async (payload: {
  name?: string
  email?: string
  requireOnboardingForm?: boolean
  /** F11: null is meaningful, it means "send the link as soon as it is booked". */
  collectPaymentBeforeVisit?: boolean
  paymentLinkLeadHours?: number | null
}) => {
  const { data } = await api.put<{
    success: boolean
    data: {
      clinic: {
        id: string
        name: string
        email: string
        requireOnboardingForm?: boolean
        collectPaymentBeforeVisit?: boolean
        paymentLinkLeadHours?: number | null
      }
    }
  }>('/clinics/current', payload)
  return data.data.clinic
}

export const upsertLaunchLocation = async (payload: {
  id?: string
  name: string
  address?: string
  timezone: string
}) => {
  const { data } = await api.put<{
    success: boolean
    data: {
      location: {
        id: string
        name: string
        address: string | null
        timezone: string
      }
    }
  }>('/clinics/current/launch-location', payload)
  return data.data.location
}
