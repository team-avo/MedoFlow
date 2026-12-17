import api from './api'
import type { AppointmentStatus, VisitType } from './patientApi'

/**
 * The calendar's own appointment shape (F2).
 *
 * `GET /appointments/calendar` is deliberately leaner than the appointment
 * lists: it carries no patient e-mail, price or payment fields, because a
 * calendar grid never shows them and a week of a busy clinic is a lot of rows
 * to hand the browser. The appointment sheet fetches the full detail by id
 * when a block is clicked.
 */
export interface CalendarAppointment {
  id: string
  clinicId: string
  providerId: string
  serviceId: string
  patientId: string
  locationId: string | null
  startTime: string
  endTime: string
  status: AppointmentStatus
  mode?: string | null
  timezone?: string | null
  recurringSeriesId?: string | null
  /** F18/F10. The calendar read selects its columns by name, so these two are listed there. */
  visitType?: VisitType
  followUpForId?: string | null
  location: { id: string; name: string } | null
  service: { id: string; name: string }
  patient: { id: string; name: string }
  provider: { id: string; firstName: string; lastName: string } | null
}

export interface CalendarQuery {
  start: Date
  end: Date
  /**
   * A specific doctor, or omitted for every doctor in the clinic. Only admins
   * and front desk may omit it; the API pins a doctor to their own either way,
   * so this is a filter, never a grant.
   */
  providerId?: string | null
}

export const getCalendarAppointments = async (
  query: CalendarQuery
): Promise<CalendarAppointment[]> => {
  const search = new URLSearchParams({
    start: query.start.toISOString(),
    end: query.end.toISOString(),
  })
  if (query.providerId) search.set('providerId', query.providerId)

  const { data } = await api.get<{
    success: boolean
    data: { appointments: CalendarAppointment[] }
  }>(`/appointments/calendar?${search.toString()}`)
  return data.data.appointments
}

/**
 * `Dr. Lastname`, or a fallback when the doctor is missing.
 *
 * Re-exported from lib/providerLabel so the grid's many call sites stay put
 * while every surface shares one wording.
 */
export { providerLabel as calendarProviderLabel } from '@/lib/providerLabel'
