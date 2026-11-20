/**
 * CTO-37: Google Calendar for doctors. Public facade; the work lives in
 * services/googleCalendar/*.
 *
 *   connection.ts  consent, tokens, status, disconnect
 *   busy.ts        inbound busy windows (freebusy) that block availability
 *   google.ts      the only import of `googleapis`, replaceable in tests
 *   state.ts       the signed, expiring OAuth state
 *   legacyToken.ts reads tokens left by the retired `enc:v1:` scheme
 *
 * Replaces the earlier read-only Meet import. That surface is gone: video and
 * AI Scribe start from the appointment itself (CTO-02), so nothing consumed
 * the imported Meet links, and importing a personal calendar's event titles
 * was a privacy liability. Only opaque busy windows are read now.
 */
import prisma from '../config/prisma'
import { refreshExternalBusy } from './googleCalendar/busy'
import { removeAllPushedEvents } from './googleCalendar/sync'
import {
  activeConnection,
  type ConnectionRow,
  connect,
  connectedCount,
  disconnect,
  getAuthUrl,
  getStatus,
  notConfigured,
} from './googleCalendar/connection'

export {
  activeConnection,
  connect,
  connectedCount,
  getAuthUrl,
  getStatus,
  refreshExternalBusy,
  type ConnectionRow,
}

export { CALLBACK_PATH, redirectUri } from './googleCalendar/connection'
export { setGoogleCalendarApiForTests, GoogleAuthRevokedError } from './googleCalendar/google'
export { refreshAllExternalBusy } from './googleCalendar/busy'
export {
  createGoogleCalendarSyncWorker,
  enqueueCalendarSync,
  setGoogleSyncQueueForTests,
  waitForInlineGoogleSyncJobs,
} from './googleCalendar/sync'

/**
 * Disconnect, taking back the events we wrote first. That cleanup matters
 * because we write into the doctor's primary calendar, so leaving them behind
 * would strand rows we can no longer reach once the token is revoked.
 */
export const disconnectGoogleCalendar = (
  userId: string,
  clinicId: string,
  actor?: { ipAddress?: string | null; userAgent?: string | null }
) => disconnect(userId, clinicId, actor, removeAllPushedEvents)

/** One doctor's busy windows, on demand (the cron does this on a sweep). */
export const refreshMyBusy = async (userId: string, clinicId: string) => {
  const connection = await activeConnection(userId, clinicId)
  if (!connection) {
    throw Object.assign(new Error('Google Calendar is not connected for this account'), {
      statusCode: 404,
      code: 'google_calendar_not_connected',
    })
  }
  const stored = await refreshExternalBusy(connection)
  return { refreshed: stored !== null, busyWindows: stored ?? 0 }
}

export { notConfigured }

/** Live busy windows of one provider, for diagnostics and tests. */
export const listBusyWindows = (clinicId: string, providerId: string) =>
  prisma.googleCalendarEvent.findMany({
    where: { clinicId, providerId, source: 'INBOUND_BUSY' },
    select: { startTime: true, endTime: true },
    orderBy: { startTime: 'asc' },
    take: 200,
  })
