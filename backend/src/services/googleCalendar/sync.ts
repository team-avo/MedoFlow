/**
 * CTO-37: writes MedoFlow appointments into the doctor's own Google Calendar.
 *
 * THE PRIVACY CONTRACT (ADR 0009). The event carries the time and nothing
 * else: summary is the fixed string "MedoFlow appointment", and there is no
 * description, no attendees, no location and no conferencing. Not the patient's
 * name, e-mail, phone or reason, and not the service name either, because a
 * service name can imply a condition. The appointment id travels in
 * extendedProperties.private, which Google does not render as event text and
 * only this OAuth client can read. `assertNoPhi` enforces this on every push.
 *
 * Pushes are queued, never awaited on a request. A booking must not wait on
 * Google: a transaction that waited on a remote service is what produced the
 * P2028 outage, and a calendar that is down must not stop a clinic booking.
 */
import { Queue, Worker, type Job } from 'bullmq'
import prisma from '../../config/prisma'
import { idleWorkerOptions, parseRedisUrl } from '../../queues/redisConnection'
import { withTenantContext } from '../../config/tenantContext'
import { logError } from '../../utils/errorLogger'
import crypto from 'crypto'
import { GoogleAuthRevokedError, googleApi, type GoogleEventInput } from './google'
import { accessTokenFor, type ConnectionRow } from './connection'

const QUEUE_NAME = 'google-calendar-sync'
const ATTEMPTS = 3

/** The only text we ever put on a doctor's calendar. */
export const EVENT_SUMMARY = 'MedoFlow appointment'

export const APPOINTMENT_ID_PROPERTY = 'medoflowAppointmentId'

/**
 * A stable Google event id derived from the appointment id, so a retried push
 * cannot create a second event. Google ids are base32hex (0-9, a-v) and at
 * least 5 characters; a sha256 hex digest is a subset of that alphabet.
 */
export const googleEventIdFor = (appointmentId: string): string =>
  `mf${crypto.createHash('sha256').update(appointmentId).digest('hex').slice(0, 30)}`

/**
 * Throws if anything but time and our own id reached the payload. A deny-list
 * on the serialized body, so a field added later cannot leak quietly.
 */
export const assertNoPhi = (event: GoogleEventInput, forbidden: string[]): void => {
  const body = JSON.stringify(event).toLowerCase()
  for (const value of forbidden) {
    const needle = value?.trim().toLowerCase()
    if (needle && needle.length > 2 && body.includes(needle)) {
      throw new Error(`Google Calendar payload would have leaked "${value}"`)
    }
  }
}

export const buildEventPayload = (appointment: {
  id: string
  startTime: Date
  endTime: Date
  timezone: string | null
}): GoogleEventInput => ({
  summary: EVENT_SUMMARY,
  start: {
    dateTime: appointment.startTime.toISOString(),
    ...(appointment.timezone ? { timeZone: appointment.timezone } : {}),
  },
  end: {
    dateTime: appointment.endTime.toISOString(),
    ...(appointment.timezone ? { timeZone: appointment.timezone } : {}),
  },
  // Private so a shared calendar shows only "busy" to colleagues, and opaque
  // so the doctor's own free/busy counts the time as taken.
  visibility: 'private',
  transparency: 'opaque',
  // The doctor already gets MedoFlow's reminders; Google must not add its own.
  reminders: { useDefault: false, overrides: [] },
  extendedProperties: { private: { [APPOINTMENT_ID_PROPERTY]: appointment.id } },
})

/** Statuses whose time should appear on the calendar. */
const LIVE_STATUSES = [
  'DRAFT',
  'PENDING_PROVIDER_APPROVAL',
  'PENDING_PAYMENT',
  'CONFIRMED',
  'COMPLETED',
]

const connectionForProvider = async (
  providerId: string,
  clinicId: string
): Promise<ConnectionRow | null> => {
  const provider = await prisma.provider.findFirst({
    where: { id: providerId, clinicId },
    select: { userId: true },
  })
  if (!provider?.userId) return null
  return prisma.googleCalendarConnection.findFirst({
    where: { userId: provider.userId, clinicId, status: 'CONNECTED' },
  }) as Promise<ConnectionRow | null>
}

/** Creates or updates the doctor's event for one appointment. */
export const pushAppointment = async (appointmentId: string, clinicId: string): Promise<void> => {
  const appointment = await prisma.appointment.findFirst({
    where: { id: appointmentId, clinicId },
    select: {
      id: true,
      startTime: true,
      endTime: true,
      timezone: true,
      status: true,
      providerId: true,
      patient: { select: { name: true, email: true } },
      service: { select: { name: true } },
    },
  })
  if (!appointment) return
  // No longer a live visit: make sure the calendar does not keep showing it.
  if (!LIVE_STATUSES.includes(appointment.status)) {
    await removeAppointment(appointmentId, clinicId)
    return
  }

  const connection = await connectionForProvider(appointment.providerId, clinicId)
  if (!connection) return

  const event = buildEventPayload(appointment)
  // The fixture's own values are the deny-list: if the payload builder ever
  // starts copying patient or service text, this stops the push.
  assertNoPhi(event, [
    appointment.patient?.name ?? '',
    appointment.patient?.email ?? '',
    appointment.service?.name ?? '',
  ])

  const eventId = googleEventIdFor(appointmentId)
  const accessToken = await accessTokenFor(connection)
  const inserted = await googleApi().insertEvent({
    accessToken,
    calendarId: connection.calendarId,
    eventId,
    event,
  })
  // 409: the id is already on the calendar, so the appointment moved. Patch it.
  if (inserted.alreadyExists) {
    await googleApi().patchEvent({
      accessToken,
      calendarId: connection.calendarId,
      eventId,
      event,
    })
  }

  await prisma.googleCalendarEvent.upsert({
    // clinicId alongside the compound key: the tenant guard requires every
    // clinic-scoped write to name its clinic, and the unique key alone does not.
    where: {
      connectionId_googleEventId: { connectionId: connection.id, googleEventId: eventId },
      clinicId,
    },
    create: {
      connectionId: connection.id,
      clinicId,
      providerId: appointment.providerId,
      googleEventId: eventId,
      source: 'OUTBOUND_APPOINTMENT',
      summary: EVENT_SUMMARY,
      startTime: appointment.startTime,
      endTime: appointment.endTime,
      status: 'confirmed',
      appointmentId,
    },
    update: {
      startTime: appointment.startTime,
      endTime: appointment.endTime,
      status: 'confirmed',
    },
  })
}

/** Removes the doctor's event for an appointment. Idempotent. */
export const removeAppointment = async (appointmentId: string, clinicId: string): Promise<void> => {
  const rows = (await prisma.googleCalendarEvent.findMany({
    where: { clinicId, appointmentId, source: 'OUTBOUND_APPOINTMENT' },
    select: { id: true, googleEventId: true, connectionId: true },
  })) as { id: string; googleEventId: string; connectionId: string }[]

  for (const row of rows) {
    const connection = (await prisma.googleCalendarConnection.findFirst({
      where: { id: row.connectionId, clinicId },
    })) as ConnectionRow | null
    if (connection && connection.status === 'CONNECTED') {
      const accessToken = await accessTokenFor(connection)
      await googleApi().deleteEvent({
        accessToken,
        calendarId: connection.calendarId,
        eventId: row.googleEventId,
      })
    }
    await prisma.googleCalendarEvent.delete({ where: { id: row.id, clinicId } })
  }
}

/**
 * Disconnect cleanup: take back everything we wrote. Needed because we write
 * into the doctor's primary calendar, so the events are not ours to leave.
 */
export const removeAllPushedEvents = async (connection: ConnectionRow): Promise<void> => {
  const rows = await prisma.googleCalendarEvent.findMany({
    where: {
      connectionId: connection.id,
      clinicId: connection.clinicId,
      source: 'OUTBOUND_APPOINTMENT',
    },
    select: { googleEventId: true },
  })
  if (rows.length === 0) return
  const accessToken = await accessTokenFor(connection)
  for (const row of rows) {
    await googleApi().deleteEvent({
      accessToken,
      calendarId: connection.calendarId,
      eventId: row.googleEventId,
    })
  }
}

// ─── Queue (Redis) or in-process ─────────────────────────────────────────────

type JobData = {
  kind: 'upsert' | 'delete'
  appointmentId: string
  clinicId: string
  /** Ids only: no patient data may sit in Redis. */
  userId: string | null
}

const jobContext = (clinicId: string, userId: string | null) => ({
  clinicId,
  tenantId: null,
  userId,
  role: 'SYSTEM',
  allowedClinicIds: [clinicId],
  bypassReason: null,
})

let queue: Pick<Queue, 'add'> | null | undefined
function getQueue(): Pick<Queue, 'add'> | null {
  if (queue !== undefined) return queue
  if (!process.env.REDIS_URL) return (queue = null)
  queue = new Queue(QUEUE_NAME, {
    connection: parseRedisUrl(process.env.REDIS_URL),
    defaultJobOptions: {
      attempts: ATTEMPTS,
      backoff: { type: 'exponential', delay: 10_000 },
      removeOnComplete: 100,
      removeOnFail: { age: 7 * 24 * 3600, count: 500 },
    },
  })
  return queue
}

/** Tests: run jobs in-process (null), or capture them. */
export function setGoogleSyncQueueForTests(q: Pick<Queue, 'add'> | null | undefined) {
  queue = q
}

const runJob = (d: JobData) =>
  withTenantContext(jobContext(d.clinicId, d.userId), () =>
    d.kind === 'upsert'
      ? pushAppointment(d.appointmentId, d.clinicId)
      : removeAppointment(d.appointmentId, d.clinicId)
  )

export function createGoogleCalendarSyncWorker() {
  if (!process.env.REDIS_URL) return null
  return new Worker(QUEUE_NAME, (job: Job<JobData>) => runJob(job.data), {
    connection: parseRedisUrl(process.env.REDIS_URL),
    // Idle polling is the whole Redis bill; see queues/redisConnection.ts.
    ...idleWorkerOptions(),
  })
}

/** Exposed for tests: resolves when in-process jobs have finished. */
let inline: Promise<void> = Promise.resolve()
export const waitForInlineGoogleSyncJobs = () => inline

/**
 * Fire and forget, following the trackUsage convention: synchronous, returns
 * void, and never throws. A booking must not fail because a calendar did.
 */
export const enqueueCalendarSync = (d: JobData): void => {
  const q = getQueue()
  if (q) {
    void q
      .add(d.kind, d, { jobId: `gcal-${d.kind}-${d.appointmentId}-${Date.now()}` })
      .catch((err) => logError(err, { job: 'google-calendar-sync-enqueue' }))
    return
  }
  const run = async () => {
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        await runJob(d)
        return
      } catch (err) {
        // Google has taken our access away: retrying cannot help.
        if (err instanceof GoogleAuthRevokedError) return
        if (attempt === ATTEMPTS) logError(err, { job: 'google-calendar-sync' })
      }
    }
  }
  inline = inline.then(run, run)
}
