/**
 * CTO-37: the only place `googleapis` is imported.
 *
 * Everything else talks to Google through the `GoogleApi` interface, so tests
 * replace the network with `setGoogleCalendarApiForTests` (the same seam idiom
 * as storeConnections/http.ts `setProviderFetchForTests`). The service layer
 * holds raw tokens and decides when to refresh, rather than handing an
 * auto-refreshing OAuth2 client around, so refresh is observable in tests.
 */
import { google } from 'googleapis'

/** Full calendar read is needed for freebusy; events write is for our own rows. */
export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
]

export interface GoogleTokens {
  accessToken: string
  refreshToken: string | null
  tokenType: string | null
  scope: string | null
  expiryDate: Date | null
}

export interface BusyInterval {
  start: Date
  end: Date
}

/** The minimal-details event body (ADR 0009). No PHI may appear here. */
export interface GoogleEventInput {
  summary: string
  start: { dateTime: string; timeZone?: string }
  end: { dateTime: string; timeZone?: string }
  visibility: 'private'
  transparency: 'opaque'
  reminders: { useDefault: false; overrides: [] }
  extendedProperties?: { private: Record<string, string> }
}

/**
 * Google refused the credentials themselves (`invalid_grant`: the user removed
 * our access, or the refresh token expired). Callers must not retry this; the
 * connection has to be marked ERROR and the doctor asked to reconnect.
 */
export class GoogleAuthRevokedError extends Error {
  constructor(message = 'Google access was revoked') {
    super(message)
    this.name = 'GoogleAuthRevokedError'
  }
}

export interface GoogleApi {
  isConfigured(): boolean
  authUrl(input: { redirectUri: string; state: string }): string
  exchangeCode(input: { code: string; redirectUri: string }): Promise<GoogleTokens>
  refresh(input: { refreshToken: string }): Promise<GoogleTokens>
  revoke(input: { token: string }): Promise<void>
  userEmail(input: { accessToken: string }): Promise<string | null>
  freeBusy(input: {
    accessToken: string
    calendarId: string
    timeMin: Date
    timeMax: Date
  }): Promise<BusyInterval[]>
  /** `alreadyExists` means Google answered 409: patch instead of insert. */
  insertEvent(input: {
    accessToken: string
    calendarId: string
    eventId: string
    event: GoogleEventInput
  }): Promise<{ id: string; alreadyExists: boolean }>
  patchEvent(input: {
    accessToken: string
    calendarId: string
    eventId: string
    event: GoogleEventInput
  }): Promise<void>
  /** A already-gone event is a success: deletion is idempotent. */
  deleteEvent(input: { accessToken: string; calendarId: string; eventId: string }): Promise<void>
}

const statusOf = (err: unknown): number | null => {
  const code = (err as { code?: unknown })?.code
  if (typeof code === 'number') return code
  const status = (err as { response?: { status?: unknown } })?.response?.status
  return typeof status === 'number' ? status : null
}

const isInvalidGrant = (err: unknown): boolean => {
  const data = (err as { response?: { data?: { error?: unknown } } })?.response?.data
  if (data?.error === 'invalid_grant') return true
  return /invalid_grant/i.test((err as Error)?.message ?? '')
}

/** Anything Google says about credentials becomes GoogleAuthRevokedError. */
const rethrow = (err: unknown): never => {
  if (isInvalidGrant(err)) throw new GoogleAuthRevokedError()
  const status = statusOf(err)
  if (status === 401 || status === 403) throw new GoogleAuthRevokedError()
  throw err
}

const oauthClient = (redirectUri?: string) => {
  const clientId = process.env.GOOGLE_CLIENT_ID
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    throw new Error('Google Calendar is not configured')
  }
  return new google.auth.OAuth2(clientId, clientSecret, redirectUri)
}

const authed = (accessToken: string) => {
  const client = oauthClient()
  client.setCredentials({ access_token: accessToken })
  return client
}

const toTokens = (t: {
  access_token?: string | null
  refresh_token?: string | null
  token_type?: string | null
  scope?: string | null
  expiry_date?: number | null
}): GoogleTokens => {
  if (!t.access_token) throw new Error('Google did not return an access token')
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? null,
    tokenType: t.token_type ?? null,
    scope: t.scope ?? null,
    expiryDate: t.expiry_date ? new Date(t.expiry_date) : null,
  }
}

const realGoogleApi: GoogleApi = {
  isConfigured: () => Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),

  authUrl: ({ redirectUri, state }) =>
    oauthClient(redirectUri).generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: GOOGLE_SCOPES,
      state,
    }),

  exchangeCode: async ({ code, redirectUri }) => {
    try {
      const { tokens } = await oauthClient(redirectUri).getToken(code)
      return toTokens(tokens)
    } catch (err) {
      return rethrow(err)
    }
  },

  refresh: async ({ refreshToken }) => {
    const client = oauthClient()
    client.setCredentials({ refresh_token: refreshToken })
    try {
      const { credentials } = await client.refreshAccessToken()
      // Google omits refresh_token on refresh: keep the one we already hold.
      return { ...toTokens(credentials), refreshToken: credentials.refresh_token ?? refreshToken }
    } catch (err) {
      return rethrow(err)
    }
  },

  revoke: async ({ token }) => {
    try {
      await oauthClient().revokeToken(token)
    } catch (err) {
      // An already-invalid token is the state we wanted; anything else is real.
      if (isInvalidGrant(err) || statusOf(err) === 400) return
      throw err
    }
  },

  userEmail: async ({ accessToken }) => {
    try {
      const profile = await google
        .oauth2({ version: 'v2', auth: authed(accessToken) })
        .userinfo.get()
      return profile.data.email ?? null
    } catch (err) {
      return rethrow(err)
    }
  },

  freeBusy: async ({ accessToken, calendarId, timeMin, timeMax }) => {
    try {
      const res = await google
        .calendar({ version: 'v3', auth: authed(accessToken) })
        .freebusy.query({
          requestBody: {
            timeMin: timeMin.toISOString(),
            timeMax: timeMax.toISOString(),
            items: [{ id: calendarId }],
          },
        })
      const busy = res.data.calendars?.[calendarId]?.busy ?? []
      return busy.flatMap((b) => {
        if (!b.start || !b.end) return []
        const start = new Date(b.start)
        const end = new Date(b.end)
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) return []
        return [{ start, end }]
      })
    } catch (err) {
      return rethrow(err)
    }
  },

  insertEvent: async ({ accessToken, calendarId, eventId, event }) => {
    try {
      const res = await google
        .calendar({ version: 'v3', auth: authed(accessToken) })
        .events.insert({ calendarId, requestBody: { ...event, id: eventId } })
      return { id: res.data.id ?? eventId, alreadyExists: false }
    } catch (err) {
      // 409 means our deterministic id is already there: the retry is a no-op.
      if (statusOf(err) === 409) return { id: eventId, alreadyExists: true }
      return rethrow(err)
    }
  },

  patchEvent: async ({ accessToken, calendarId, eventId, event }) => {
    try {
      await google
        .calendar({ version: 'v3', auth: authed(accessToken) })
        .events.patch({ calendarId, eventId, requestBody: event })
    } catch (err) {
      rethrow(err)
    }
  },

  deleteEvent: async ({ accessToken, calendarId, eventId }) => {
    try {
      await google
        .calendar({ version: 'v3', auth: authed(accessToken) })
        .events.delete({ calendarId, eventId })
    } catch (err) {
      const status = statusOf(err)
      if (status === 404 || status === 410) return
      rethrow(err)
    }
  },
}

let api: GoogleApi = realGoogleApi

/** Tests: replace Google (null restores the real client). */
export function setGoogleCalendarApiForTests(fake: Partial<GoogleApi> | null) {
  api = fake ? { ...realGoogleApi, ...fake } : realGoogleApi
}

export const googleApi = (): GoogleApi => api
