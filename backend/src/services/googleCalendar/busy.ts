/**
 * CTO-37: pull each connected doctor's busy windows into our own tables so
 * availability can treat them like any other blocker.
 *
 * Why freebusy and not events.list:
 *  - it returns opaque {start, end} intervals and NO event titles, so a
 *    personal event's name can never reach our database;
 *  - it already accounts for all-day events, transparency: 'transparent',
 *    declined invitations and recurring expansion, all of which the old
 *    events.list import got wrong or skipped.
 *
 * Why cached and not live: a booking once failed with Prisma P2028 because the
 * database was a continent away, so nothing on the booking path may wait on a
 * third party. The sweep writes rows; availability only ever reads them.
 */
import prisma from '../../config/prisma'
import { GoogleAuthRevokedError, googleApi, type BusyInterval } from './google'
import { accessTokenFor, markRevoked, markSynced, type ConnectionRow } from './connection'

const DEFAULT_HORIZON_DAYS = 60

const horizonDays = (env: NodeJS.ProcessEnv = process.env): number => {
  const raw = Number(env.GOOGLE_BUSY_HORIZON_DAYS)
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_HORIZON_DAYS
  return Math.min(Math.trunc(raw), 365)
}

export const busyWindow = (now: Date = new Date()) => ({
  // A day back so an in-progress block still blocks.
  timeMin: new Date(now.getTime() - 24 * 60 * 60 * 1000),
  timeMax: new Date(now.getTime() + horizonDays() * 24 * 60 * 60 * 1000),
})

/**
 * We write to the doctor's primary calendar, so our own appointment events
 * come back as busy. Dropping an interval that exactly matches a live MedoFlow
 * appointment keeps the two from compounding.
 *
 * Google merges touching busy blocks, so a merged interval will not match and
 * is kept. That errs towards blocking, which is the safe direction: the slot it
 * covers is genuinely unavailable.
 */
const dropOwnAppointments = (
  intervals: BusyInterval[],
  appointments: { startTime: Date; endTime: Date }[]
): BusyInterval[] => {
  if (appointments.length === 0) return intervals
  const own = new Set(appointments.map((a) => `${a.startTime.getTime()}-${a.endTime.getTime()}`))
  return intervals.filter((i) => !own.has(`${i.start.getTime()}-${i.end.getTime()}`))
}

/**
 * Replaces this connection's busy windows. Returns the number stored, or null
 * when the connection has no provider to block (a non-practising owner).
 */
export const refreshExternalBusy = async (connection: ConnectionRow): Promise<number | null> => {
  const provider = await prisma.provider.findFirst({
    where: { userId: connection.userId, clinicId: connection.clinicId },
    select: { id: true },
  })
  // Nothing to block: this account takes no appointments.
  if (!provider) return null

  const { timeMin, timeMax } = busyWindow()

  let intervals: BusyInterval[]
  try {
    const accessToken = await accessTokenFor(connection)
    intervals = await googleApi().freeBusy({
      accessToken,
      calendarId: connection.calendarId,
      timeMin,
      timeMax,
    })
  } catch (err) {
    if (err instanceof GoogleAuthRevokedError) {
      // markRevoked already dropped the windows so slots reopen.
      return 0
    }
    await markSynced(connection, (err as Error).message)
    throw err
  }

  const appointments = await prisma.appointment.findMany({
    where: {
      clinicId: connection.clinicId,
      providerId: provider.id,
      status: { notIn: ['CANCELLED', 'RESCHEDULED'] },
      startTime: { lt: timeMax },
      endTime: { gt: timeMin },
    },
    select: { startTime: true, endTime: true },
  })

  const keep = dropOwnAppointments(intervals, appointments)

  // Window replace: delete then insert, so a refresh is idempotent and a
  // window that disappeared at Google stops blocking immediately. No audit row
  // per event; this is derived data, and 50 rows would swamp the log.
  //
  // The insert is skipped when there is nothing busy. An empty createMany
  // carries no clinicId for the tenant guard to check, so it is refused, and
  // sharing a transaction with the delete would roll the delete back as well,
  // leaving a stale window blocking a slot that Google says is free.
  const clearStale = prisma.googleCalendarEvent.deleteMany({
    where: {
      connectionId: connection.id,
      clinicId: connection.clinicId,
      source: 'INBOUND_BUSY',
    },
  })
  if (keep.length === 0) {
    await clearStale
  } else {
    await prisma.$transaction([
      clearStale,
      prisma.googleCalendarEvent.createMany({
        data: keep.map((i, index) => ({
          connectionId: connection.id,
          clinicId: connection.clinicId,
          providerId: provider.id,
          // freebusy has no event ids; the window plus an index is stable
          // enough for the unique key and is replaced on every refresh.
          googleEventId: `busy:${i.start.getTime()}-${i.end.getTime()}-${index}`,
          source: 'INBOUND_BUSY',
          summary: null,
          startTime: i.start,
          endTime: i.end,
          status: 'confirmed',
        })),
      }),
    ])
  }

  await markSynced(connection)
  return keep.length
}

/** The cron sweep. Returns how many connections were refreshed. */
export const refreshAllExternalBusy = async (): Promise<number> => {
  const connections = (await prisma.googleCalendarConnection.findMany({
    where: { status: 'CONNECTED' },
    orderBy: { lastBusySyncAt: { sort: 'asc', nulls: 'first' } },
    take: 200,
  })) as ConnectionRow[]

  let refreshed = 0
  for (const connection of connections) {
    try {
      const stored = await refreshExternalBusy(connection)
      if (stored !== null) refreshed++
    } catch (err) {
      // One doctor's calendar must not stop the sweep.
      console.warn(
        `[google-calendar] busy refresh failed for connection ${connection.id}:`,
        (err as Error).message
      )
    }
  }
  return refreshed
}

export { markRevoked }
