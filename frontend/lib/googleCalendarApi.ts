/**
 * CTO-37: a doctor's Google Calendar connection.
 *
 * The redirect URI is no longer sent from here: the backend derives it from
 * the frontend origin, so the browser cannot choose where a consent returns
 * to. The Meet-era helpers (sync, list events, start scribe, link appointment)
 * are gone with that surface; video and AI Scribe start from the appointment.
 */
import api from './api'

export interface GoogleCalendarConnectionStatus {
  connected: boolean
  /** CONNECTED | DISCONNECTED | ERROR. Absent when never connected. */
  status?: string
  email?: string
  calendarId?: string
  tokenExpiry?: string | null
  lastSyncedAt?: string | null
  lastError?: string | null
  disconnectedAt?: string | null
  /** Google took our access away: the doctor must consent again. */
  needsReconnect?: boolean
  /** False when the server has no Google credentials configured. */
  configured?: boolean
}

export const getGoogleAuthUrl = async (): Promise<string> => {
  const { data } = await api.get<{ success: boolean; data: { authUrl: string } }>(
    '/integrations/google/auth-url'
  )
  return data.data.authUrl
}

/** Finishes the consent. `state` is the backend's signed CSRF token. */
export const connectGoogleCalendar = async (
  code: string,
  state: string
): Promise<GoogleCalendarConnectionStatus> => {
  const { data } = await api.post<{
    success: boolean
    data: { connection: GoogleCalendarConnectionStatus }
  }>('/integrations/google/connect', { code, state })
  return data.data.connection
}

export const getGoogleConnectionStatus = async (): Promise<GoogleCalendarConnectionStatus> => {
  const { data } = await api.get<{
    success: boolean
    data: { status: GoogleCalendarConnectionStatus }
  }>('/integrations/google/status')
  return data.data.status
}

export const disconnectGoogleCalendar = async (): Promise<boolean> => {
  const { data } = await api.delete<{
    success: boolean
    data: { disconnected: boolean }
  }>('/integrations/google/disconnect')
  return data.data.disconnected
}

/** Pulls busy windows now instead of waiting for the five-minute sweep. */
export const refreshGoogleBusy = async (): Promise<{ busyWindows: number }> => {
  const { data } = await api.post<{
    success: boolean
    data: { refreshed: boolean; busyWindows: number }
  }>('/integrations/google/busy/refresh')
  return data.data
}
