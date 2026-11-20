/**
 * CTO-37: a doctor's Google Calendar connection - consent, tokens, status,
 * disconnect. One row per user per clinic, so the owner and each doctor hold
 * their own consent (Google grants per Google account, not per clinic).
 *
 * Tokens are plain strings here: the Prisma field-encryption extension seals
 * them on write and opens them on read (utils/fieldCrypto), the same way
 * CTO-40 handles store credentials. The redirect URI is derived server-side,
 * never taken from the browser.
 */
import prisma from '../../config/prisma'
import * as auditService from '../auditService'
import { trackUsage } from '../usageAnalytics/usageAnalytics'
import type { ApiError } from '../../types/errors'
// The frontend origin resolution (FRONTEND_URL, then CORS_ORIGIN, then local)
// is shared with CTO-40 rather than duplicated: if that precedence ever
// changes, both OAuth callbacks must move together.
import { frontendOrigin } from '../storeConnections/types'
import { GoogleAuthRevokedError, googleApi, type GoogleTokens } from './google'
import { signState, verifyState } from './state'
import { openLegacyToken } from './legacyToken'

/** Where Google sends the browser back. Must match the registered URI. */
export const CALLBACK_PATH = '/dashboard/settings/integrations/callback/google-calendar'

export const redirectUri = (env: NodeJS.ProcessEnv = process.env) =>
  `${frontendOrigin(env)}${CALLBACK_PATH}`

/** Refresh this far before expiry: a worker's clock may lag a request's. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000

const fail = (message: string, statusCode: number, code: string): ApiError => {
  const err = new Error(message) as ApiError
  err.statusCode = statusCode
  err.code = code
  return err
}

export const notConfigured = () =>
  fail('Google Calendar is not set up on this server.', 503, 'google_calendar_not_configured')

export interface ConnectionRow {
  id: string
  clinicId: string
  userId: string
  email: string
  accessToken: string | null
  refreshToken: string | null
  expiryDate: Date | null
  status: string
  calendarId: string
  lastBusySyncAt: Date | null
  lastError: string | null
  disconnectedAt: Date | null
  updatedAt: Date
}

/** The only shape that leaves this module outward: never a token. */
export const publicConnection = (c: ConnectionRow) => ({
  connected: c.status === 'CONNECTED',
  status: c.status,
  email: c.email,
  calendarId: c.calendarId,
  tokenExpiry: c.expiryDate,
  lastSyncedAt: c.lastBusySyncAt,
  lastError: c.lastError,
  disconnectedAt: c.disconnectedAt,
  /** The doctor must send us back through Google's consent screen. */
  needsReconnect: c.status === 'ERROR',
})

export const getAuthUrl = (userId: string, clinicId: string) => {
  const api = googleApi()
  if (!api.isConfigured()) throw notConfigured()
  const state = signState({ userId, clinicId })
  return { authUrl: api.authUrl({ redirectUri: redirectUri(), state }) }
}

/**
 * Finishes the consent. The signed state is the CSRF check: a state minted for
 * one user or clinic is refused for another, which the old unsigned base64
 * `{userId, clinicId}` could not do.
 */
export const connect = async (
  userId: string,
  clinicId: string,
  code: string,
  state: unknown,
  actor?: { ipAddress?: string | null; userAgent?: string | null }
) => {
  const api = googleApi()
  if (!api.isConfigured()) throw notConfigured()

  const verified = verifyState(state)
  if (!verified || verified.userId !== userId || verified.clinicId !== clinicId) {
    throw fail('This Google sign-in link has expired. Please try again.', 400, 'invalid_state')
  }

  const tokens = await api.exchangeCode({ code, redirectUri: redirectUri() })
  const email = await api.userEmail({ accessToken: tokens.accessToken })
  if (!email) throw fail('Unable to read the Google account email.', 400, 'google_no_email')

  const written = {
    email,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    tokenType: tokens.tokenType,
    scope: tokens.scope,
    expiryDate: tokens.expiryDate,
    status: 'CONNECTED',
    lastError: null,
    disconnectedAt: null,
  }

  const connection = await prisma.googleCalendarConnection.upsert({
    where: { userId_clinicId: { userId, clinicId } },
    create: { userId, clinicId, ...written },
    // A reconnect must not silently keep a stale refresh token: Google only
    // returns one on first consent, and `prompt: 'consent'` forces a new one.
    update: {
      ...written,
      refreshToken: tokens.refreshToken ?? undefined,
    },
  })

  await auditService.logAudit({
    clinicId,
    entityType: 'GoogleCalendarConnection',
    entityId: connection.id,
    action: 'GOOGLE_CALENDAR_CONNECTED',
    newValue: { calendarId: connection.calendarId },
    performedById: userId,
    ipAddress: actor?.ipAddress ?? null,
    userAgent: actor?.userAgent ?? null,
  })
  trackUsage('calendar.google_connected', {}, { clinicId, userId })

  return publicConnection(connection as ConnectionRow)
}

export const getStatus = async (userId: string, clinicId: string) => {
  const connection = await prisma.googleCalendarConnection.findUnique({
    where: { userId_clinicId: { userId, clinicId } },
  })
  if (!connection) return { connected: false as const, configured: googleApi().isConfigured() }
  return { ...publicConnection(connection as ConnectionRow), configured: true }
}

/** Live connections of a clinic, for the onboarding checklist and the sweep. */
export const connectedCount = (clinicId: string) =>
  prisma.googleCalendarConnection.count({ where: { clinicId, status: 'CONNECTED' } })

export const activeConnection = async (userId: string, clinicId: string) =>
  prisma.googleCalendarConnection.findFirst({
    where: { userId, clinicId, status: 'CONNECTED' },
  }) as Promise<ConnectionRow | null>

/**
 * Google refused our credentials for good (the doctor removed access, or the
 * refresh token died). Park the connection and drop the busy windows it put
 * there: a stale window would block real slots forever.
 */
export const markRevoked = async (connection: ConnectionRow, reason: string) => {
  await prisma.googleCalendarConnection.update({
    where: { id: connection.id, clinicId: connection.clinicId },
    data: { status: 'ERROR', lastError: reason.slice(0, 200), accessToken: null },
  })
  await prisma.googleCalendarEvent.deleteMany({
    where: { connectionId: connection.id, clinicId: connection.clinicId, source: 'INBOUND_BUSY' },
  })
}

export const markSynced = async (connection: ConnectionRow, error?: string | null) => {
  await prisma.googleCalendarConnection.update({
    where: { id: connection.id, clinicId: connection.clinicId },
    data: error
      ? { lastError: error.slice(0, 200) }
      : { lastBusySyncAt: new Date(), lastError: null },
  })
}

/**
 * A usable access token, refreshed and persisted when it is close to expiry.
 * Throws GoogleAuthRevokedError (after parking the connection) when Google has
 * taken our access away, so callers can stop rather than retry.
 */
export const accessTokenFor = async (connection: ConnectionRow): Promise<string> => {
  const access = openLegacyToken(connection.accessToken)
  const refresh = openLegacyToken(connection.refreshToken)
  const expiry = connection.expiryDate?.getTime() ?? 0
  const fresh = access && (expiry === 0 || expiry > Date.now() + REFRESH_MARGIN_MS)
  if (fresh) return access

  if (!refresh) {
    await markRevoked(connection, 'No refresh token: reconnect required')
    throw new GoogleAuthRevokedError('Google Calendar needs to be reconnected')
  }

  let tokens: GoogleTokens
  try {
    tokens = await googleApi().refresh({ refreshToken: refresh })
  } catch (err) {
    if (err instanceof GoogleAuthRevokedError) {
      await markRevoked(connection, 'Google access was revoked')
    }
    throw err
  }

  await prisma.googleCalendarConnection.update({
    where: { id: connection.id, clinicId: connection.clinicId },
    data: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? undefined,
      tokenType: tokens.tokenType,
      scope: tokens.scope,
      expiryDate: tokens.expiryDate,
      status: 'CONNECTED',
      lastError: null,
    },
  })
  return tokens.accessToken
}

/**
 * Disconnect: remove the events we wrote, tell Google to forget us, then wipe
 * the tokens in place. Soft rather than a delete, so the connection history
 * and its audit trail survive (the old code hard-deleted the row and never
 * revoked anything).
 */
export const disconnect = async (
  userId: string,
  clinicId: string,
  actor?: { ipAddress?: string | null; userAgent?: string | null },
  removeRemoteEvents?: (connection: ConnectionRow) => Promise<void>
) => {
  const connection = (await prisma.googleCalendarConnection.findUnique({
    where: { userId_clinicId: { userId, clinicId } },
  })) as ConnectionRow | null
  if (!connection) return { disconnected: false, revoked: false }

  if (removeRemoteEvents && connection.status === 'CONNECTED') {
    try {
      await removeRemoteEvents(connection)
    } catch (err) {
      console.warn('[google-calendar] could not remove pushed events:', (err as Error).message)
    }
  }

  let revoked = false
  const token = openLegacyToken(connection.refreshToken) ?? openLegacyToken(connection.accessToken)
  if (token) {
    try {
      await googleApi().revoke({ token })
      revoked = true
    } catch (err) {
      console.warn('[google-calendar] revoke failed:', (err as Error).message)
    }
  }

  const row = await prisma.googleCalendarConnection.update({
    where: { id: connection.id, clinicId },
    data: {
      status: 'DISCONNECTED',
      accessToken: null,
      refreshToken: null,
      expiryDate: null,
      lastError: null,
      disconnectedAt: new Date(),
    },
  })

  // Both kinds of row go: the busy windows so availability reopens at once,
  // and our own pushed rows because they no longer track anything.
  await prisma.googleCalendarEvent.deleteMany({
    where: { connectionId: connection.id, clinicId },
  })

  await auditService.logAudit({
    clinicId,
    entityType: 'GoogleCalendarConnection',
    entityId: connection.id,
    action: 'GOOGLE_CALENDAR_DISCONNECTED',
    oldValue: { status: connection.status },
    newValue: { status: 'DISCONNECTED', revoked },
    performedById: userId,
    ipAddress: actor?.ipAddress ?? null,
    userAgent: actor?.userAgent ?? null,
  })
  trackUsage('calendar.google_disconnected', {}, { clinicId, userId })

  return { disconnected: true, revoked, connection: publicConnection(row as ConnectionRow) }
}
