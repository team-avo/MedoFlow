/**
 * F2: the follow-up the scribe heard, turned into a held slot.
 *
 * When a consultation agrees "come back in five days", the scribe reports an
 * interval (services/followUpParse.ts). This service turns that into a real,
 * bookable slot on the doctor's own calendar and holds it until the end of
 * the clinic day, so the slot is still there when the doctor finishes the
 * visit and approves the note.
 *
 * Nothing here is allowed to fail the note. Every caller treats a thrown
 * error as "no follow-up line on the review screen", which is exactly what
 * happened before this existed.
 */
import { DateTime } from 'luxon'
import prisma from '../config/prisma'
import * as auditService from './auditService'
import * as availabilityService from './availabilityService'
import * as slotHoldService from './slotHoldService'
import * as appointmentService from './appointmentService'
import * as followUpLinkService from './followUpLinkService'
import * as paymentLinkService from './paymentLinkService'
import { notify } from './messaging'
import { followUpBooked } from './messaging/templates'
import type { ScribeFollowUp } from './followUpParse'
import type { ApiError } from '../types/errors'

/**
 * How many days past the agreed date we will look for an open slot. A clinic
 * that is full on the exact day should still get a proposal the doctor can
 * accept, but "in five days" must not silently become "in three weeks".
 */
export const SLOT_SEARCH_WINDOW_DAYS = 6

/**
 * The least a follow-up hold may last. End of the clinic day is the rule, but
 * a note written at 23:50 would otherwise get a hold of ten minutes, which is
 * not enough time to finish reviewing it.
 */
export const MIN_FOLLOW_UP_HOLD_MS = 2 * 60 * 60 * 1000

/**
 * How long to hold a follow-up slot: to the end of the clinic day the doctor
 * is working in, with a floor.
 *
 * Measured from NOW, not from the visit being followed up. A note is very
 * often written up the next morning, or days later; measuring from the visit
 * put the expiry in the past, and `resolveHoldExpiry` then quite correctly
 * fell back to the three-minute patient default, so the hold was gone before
 * the doctor ever saw it.
 */
export const followUpHoldExpiry = (timezone: string, now = new Date()): Date =>
  new Date(
    Math.max(
      slotHoldService.endOfClinicDay(now, timezone).getTime(),
      now.getTime() + MIN_FOLLOW_UP_HOLD_MS
    )
  )

/** Said out loud when no slot could be found, shown to the doctor verbatim. */
export const NO_SLOT_MESSAGE =
  'No open slot was found near this date. Pick a time on the calendar to book it.'

export interface ProposalSlot {
  start: Date
  end: Date
  timezone: string
  locationId: string | null
}

const dateKey = (moment: Date, zone: string): string =>
  DateTime.fromJSDate(moment, { zone }).toISODate() ?? moment.toISOString().slice(0, 10)

/**
 * The first open slot at or after `target`, searching forward a few days.
 *
 * Deliberately prefers the same time of day as the visit being followed up:
 * a patient who comes at 9am usually can again, and it keeps the proposal
 * recognisable to the doctor.
 */
export const findFollowUpSlot = async (params: {
  clinicId: string
  providerId: string
  serviceId: string
  locationId: string | null
  serviceDurationMinutes: number
  target: Date
  timezone: string
}): Promise<ProposalSlot | null> => {
  const { clinicId, providerId, serviceId, locationId, serviceDurationMinutes, target, timezone } =
    params
  const notBefore = Math.max(target.getTime(), Date.now())

  for (let offset = 0; offset <= SLOT_SEARCH_WINDOW_DAYS; offset++) {
    const day = new Date(target.getTime() + offset * 24 * 60 * 60 * 1000)
    const slots = await availabilityService.getAvailableSlots({
      providerId,
      serviceId,
      locationId,
      serviceDurationMinutes,
      date: dateKey(day, timezone),
      clinicId,
    })
    // On the agreed day, hold out for the visit's own hour or later. Once we
    // have given up on that day, the earliest slot is the best answer.
    const usable = slots
      .filter((s) => new Date(s.start).getTime() >= (offset === 0 ? notBefore : Date.now()))
      .sort((a, b) => a.start.localeCompare(b.start))
    const pick = usable[0]
    if (pick) {
      return {
        start: new Date(pick.start),
        end: new Date(pick.end),
        timezone: pick.timezone,
        locationId: pick.locationId,
      }
    }
  }
  return null
}

/**
 * Create or rebuild the follow-up proposal for a scribe session.
 *
 * Idempotent, like its Rx sibling: regenerating a draft rebuilds the
 * proposal, and a proposal the doctor has already confirmed or dismissed is
 * left alone. A `null` follow-up removes a stale pending proposal, because a
 * regenerated draft that no longer hears a follow-up should not leave one on
 * the screen.
 */
export async function upsertProposalForSession(
  sessionId: string,
  clinicId: string,
  followUp: ScribeFollowUp | null
) {
  const session = await prisma.aIScribeSession.findFirst({
    where: { id: sessionId, clinicId },
    select: {
      id: true,
      providerId: true,
      visitRecord: {
        select: {
          appointmentId: true,
          patientId: true,
          appointment: {
            select: {
              id: true,
              startTime: true,
              serviceId: true,
              locationId: true,
              timezone: true,
              service: { select: { duration: true } },
            },
          },
        },
      },
    },
  })
  if (!session) return null

  const existing = await prisma.followUpProposal.findFirst({
    where: { aiScribeSessionId: sessionId, clinicId },
  })
  // Already acted on: the doctor's decision outranks a re-run of the model.
  if (existing && existing.status !== 'PENDING') return null

  if (!followUp) {
    // Deleted, not DISMISSED. DISMISSED is the doctor's decision and outranks
    // the model; if a regenerate recorded it, a later run that does hear a
    // follow-up would be refused above and the line would never come back.
    if (existing) await deletePendingProposal(existing, clinicId)
    return null
  }

  const appointment = session.visitRecord.appointment
  const timezone = appointment.timezone || 'UTC'
  const target = new Date(
    appointment.startTime.getTime() + followUp.intervalDays * 24 * 60 * 60 * 1000
  )

  const slot = await findFollowUpSlot({
    clinicId,
    providerId: session.providerId,
    serviceId: appointment.serviceId,
    locationId: appointment.locationId ?? null,
    serviceDurationMinutes: appointment.service.duration,
    target,
    timezone,
  })

  // The hold lasts until the clinic day ends, not the three minutes a patient
  // gets mid-booking: the doctor has a visit to finish and a note to approve.
  const holdUntil = followUpHoldExpiry(timezone)

  let slotHoldId: string | null = null
  let lastError: string | null = slot ? null : NO_SLOT_MESSAGE
  if (slot) {
    try {
      const hold = await slotHoldService.createSlotHold({
        clinicId,
        providerId: session.providerId,
        serviceId: appointment.serviceId,
        locationId: slot.locationId,
        timezone: slot.timezone,
        startTime: slot.start,
        endTime: slot.end,
        patientId: session.visitRecord.patientId,
        // A clinician agreeing a follow-up inside a consultation.
        bookingSource: 'PROVIDER',
        expiresAt: holdUntil,
      })
      slotHoldId = hold.id
    } catch {
      // Someone took the slot between the read and the hold. The proposal is
      // still worth showing; the doctor picks another time.
      lastError = NO_SLOT_MESSAGE
    }
  }

  // The previous hold is only released once the new one is in hand, so a
  // rebuild never gives the slot away to someone else in between.
  if (existing?.slotHoldId && existing.slotHoldId !== slotHoldId) {
    await slotHoldService.releaseSlotHold(existing.slotHoldId, clinicId).catch(() => false)
  }

  const data = {
    clinicId,
    aiScribeSessionId: session.id,
    appointmentId: session.visitRecord.appointmentId,
    patientId: session.visitRecord.patientId,
    providerId: session.providerId,
    intervalDays: followUp.intervalDays,
    rawText: followUp.rawText,
    proposedStart: slot?.start ?? target,
    proposedEnd: slot?.end ?? new Date(target.getTime() + appointment.service.duration * 60 * 1000),
    slotHoldId,
    lastError,
    status: 'PENDING' as const,
  }

  const proposal = existing
    ? await prisma.followUpProposal.update({ where: { id: existing.id, clinicId }, data })
    : await prisma.followUpProposal.create({ data })

  await auditService.logAudit({
    clinicId,
    entityType: 'FollowUpProposal',
    entityId: proposal.id,
    action: existing ? 'FOLLOW_UP_PROPOSAL_REBUILT' : 'FOLLOW_UP_PROPOSAL_CREATED',
    // Provenance only, never what was said (FR-15).
    newValue: { intervalDays: followUp.intervalDays, held: slotHoldId !== null },
    performedById: null,
  })

  return proposal
}

/**
 * Tell the patient, with a link to cancel or rebook.
 *
 * The body is composed in services/messaging/templates.ts and carries the
 * clinic name, the time and the link only: never the service, the reason or
 * any clinical detail. See the privacy note there.
 */
async function tellPatient(params: {
  clinicId: string
  appointmentId: string
  patientId: string
  startTime: Date
  timezone: string
  /** F11: 0 when a package covers the visit, in which case there is nothing to pay. */
  priceAtBooking: number
}): Promise<boolean> {
  try {
    const [patient, clinic] = await Promise.all([
      prisma.user.findUnique({
        where: { id: params.patientId },
        select: { email: true, phone: true },
      }),
      prisma.clinic.findFirst({
        where: { id: params.clinicId },
        select: {
          name: true,
          collectPaymentBeforeVisit: true,
          paymentLinkLeadHours: true,
        },
      }),
    ])
    const link = await followUpLinkService.createAppointmentLink({
      clinicId: params.clinicId,
      appointmentId: params.appointmentId,
      patientId: params.patientId,
      // A link that outlives its appointment is just an open door.
      expiresAt: new Date(params.startTime.getTime() + 24 * 60 * 60 * 1000),
    })

    // F11: a clinic that takes payment before the visit, and sends the link at
    // booking rather than hours before, gets its pay link in this same
    // message. Two messages minutes apart read as a dunning notice; one
    // message carries the time and the way to pay for it.
    let payLink: string | undefined
    if (
      clinic?.collectPaymentBeforeVisit &&
      clinic.paymentLinkLeadHours === null &&
      params.priceAtBooking > 0
    ) {
      const pay = await paymentLinkService.sendPaymentLink({
        appointment: {
          id: params.appointmentId,
          clinicId: params.clinicId,
          patientId: params.patientId,
          startTime: params.startTime,
          timezone: params.timezone,
        },
        clinicName: clinic.name,
        patient: { email: patient?.email ?? null, phone: patient?.phone ?? null },
        trigger: 'BOOKING',
        performedById: null,
        // The link travels in the message below, so nothing is sent twice.
        deferDelivery: true,
      })
      payLink = pay.link
    }

    const message = followUpBooked({
      clinicName: clinic?.name ?? 'your clinic',
      startTime: params.startTime,
      timezone: params.timezone || 'UTC',
      link: link.url,
      ...(payLink ? { payLink } : {}),
    })
    // A placeholder address created for a walk-in is not a real inbox.
    const email = patient?.email?.endsWith('@patients.invalid') ? null : (patient?.email ?? null)
    const result = await notify(
      { phone: patient?.phone ?? null, email, userId: params.patientId },
      message
    )
    await auditService.logAudit({
      clinicId: params.clinicId,
      entityType: 'Appointment',
      entityId: params.appointmentId,
      action: 'FOLLOW_UP_PATIENT_NOTIFIED',
      // Which channel, never the body or the number.
      newValue: { channel: result.channel },
      performedById: null,
    })
    return result.channel !== 'log'
  } catch (err) {
    console.warn('[followUp] patient not notified:', (err as Error).message)
    return false
  }
}

/**
 * Book the held slot. Called AFTER the approval transaction commits.
 *
 * Never inside it: `appointmentService.createAppointment` opens its own
 * `$transaction` and takes advisory locks (`lockBookingScope`), so nesting it
 * would deadlock. Running it afterwards is also the safer order: a booking
 * that fails leaves the note approved and the proposal PENDING with
 * `lastError`, so the doctor can retry. The clinical record is never held
 * hostage to a scheduling failure.
 *
 * Booked as a staff booking with `collectAtDesk`, so a prepay service still
 * confirms instead of landing PENDING_PAYMENT and expiring: a follow-up the
 * clinician agreed in the room is not a self-service online booking, and the
 * patient settles it at the desk when they arrive.
 */
export async function bookProposal(
  proposalId: string,
  providerId: string,
  clinicId: string,
  performedById: string
): Promise<{ appointmentId: string; notified?: boolean } | { error: string }> {
  const proposal = await prisma.followUpProposal.findFirst({
    where: { id: proposalId, providerId, clinicId },
  })
  if (!proposal) return { error: 'Follow-up proposal not found' }
  // Already booked: report the appointment rather than making a second one.
  if (proposal.status === 'CONFIRMED' && proposal.bookedAppointmentId) {
    return { appointmentId: proposal.bookedAppointmentId }
  }
  if (proposal.status !== 'PENDING') return { error: 'This follow-up was already dismissed' }

  const visit = await prisma.appointment.findFirst({
    where: { id: proposal.appointmentId, clinicId },
    select: { serviceId: true, locationId: true },
  })
  if (!visit) return { error: 'The visit this follow-up belongs to is missing' }

  try {
    const booked = await appointmentService.createAppointment(
      {
        providerId,
        serviceId: visit.serviceId,
        locationId: visit.locationId ?? undefined,
        patientId: proposal.patientId,
        startTime: proposal.proposedStart,
        endTime: proposal.proposedEnd,
        // F18/F10: this is what a follow-up is. Until now the only thing
        // distinguishing it from any other doctor booking was
        // bookingSource: 'PROVIDER', which every staff booking carries.
        visitType: 'FOLLOW_UP',
      },
      clinicId,
      {
        performedById,
        // Consumes the hold inside the booking transaction, so the slot the
        // proposal was holding is not read back as a conflict with itself.
        ...(proposal.slotHoldId ? { slotHoldId: proposal.slotHoldId } : {}),
        bookingSource: 'PROVIDER',
        staffBooking: true,
        collectAtDesk: true,
        // The visit it came out of. `visit` above was looked up scoped to
        // this clinic, so the link cannot cross a tenant boundary.
        followUpForId: proposal.appointmentId,
      }
    )
    const appointment = booked.appointment

    const updated = await prisma.followUpProposal.update({
      where: { id: proposalId, clinicId },
      data: {
        status: 'CONFIRMED',
        bookedAppointmentId: appointment.id,
        confirmedById: performedById,
        confirmedAt: new Date(),
        slotHoldId: null,
        lastError: null,
      },
    })

    await auditService.logAudit({
      clinicId,
      entityType: 'FollowUpProposal',
      entityId: updated.id,
      action: 'FOLLOW_UP_BOOKED',
      newValue: { appointmentId: appointment.id, intervalDays: proposal.intervalDays },
      performedById,
    })

    // Best effort: the appointment exists whether or not the patient could be
    // reached, and a messaging outage must not look like a booking failure.
    const notified = await tellPatient({
      clinicId,
      appointmentId: appointment.id,
      patientId: proposal.patientId,
      startTime: appointment.startTime,
      timezone: appointment.timezone,
      priceAtBooking: Number(appointment.priceAtBooking),
    })

    return { appointmentId: appointment.id, notified }
  } catch (err) {
    // PHI-free, and specific enough to act on: the usual cause is that the
    // slot went while the doctor was finishing the note.
    const message =
      (err as { code?: string }).code === 'invalid_slot' ||
      (err as { statusCode?: number }).statusCode === 409
        ? 'That time was taken before the note was approved. Pick another time to book the follow-up.'
        : 'The follow-up could not be booked. Pick a time on the calendar to try again.'
    await prisma.followUpProposal
      .update({ where: { id: proposalId, clinicId }, data: { lastError: message } })
      .catch(() => null)
    await auditService
      .logAudit({
        clinicId,
        entityType: 'FollowUpProposal',
        entityId: proposalId,
        action: 'FOLLOW_UP_BOOKING_FAILED',
        newValue: { reason: message },
        performedById,
      })
      .catch(() => null)
    return { error: message }
  }
}

/**
 * Remove a pending proposal and give its slot back, leaving no trace: a
 * regenerated draft that no longer hears a follow-up should look as though
 * one was never proposed.
 */
async function deletePendingProposal(
  existing: { id: string; slotHoldId: string | null },
  clinicId: string
) {
  if (existing.slotHoldId) {
    await slotHoldService.releaseSlotHold(existing.slotHoldId, clinicId).catch(() => false)
  }
  await prisma.followUpProposal.delete({ where: { id: existing.id, clinicId } })
  await auditService.logAudit({
    clinicId,
    entityType: 'FollowUpProposal',
    entityId: existing.id,
    action: 'FOLLOW_UP_PROPOSAL_WITHDRAWN',
    newValue: { reason: 'no follow-up in the regenerated draft' },
    performedById: null,
  })
}

/**
 * The proposal for a session, for the review screen. Scoped to the doctor who
 * owns the session, as its Rx sibling is: another provider's proposal is
 * reported as simply absent.
 */
export const getProposalForSession = async (
  sessionId: string,
  providerId: string,
  clinicId: string
) =>
  prisma.followUpProposal.findFirst({
    where: { aiScribeSessionId: sessionId, providerId, clinicId },
  })

/** Load a proposal the caller owns, or report it missing. */
const loadOwnProposal = async (proposalId: string, providerId: string, clinicId: string) => {
  const proposal = await prisma.followUpProposal.findFirst({
    where: { id: proposalId, providerId, clinicId },
  })
  if (!proposal) {
    const err = new Error('Follow-up proposal not found') as ApiError
    err.statusCode = 404
    err.code = 'not_found'
    throw err
  }
  return proposal
}

/**
 * The open slots the doctor can move this follow-up to, on one date.
 *
 * Served from the proposal rather than from query parameters so the panel
 * never has to know (or be trusted about) the provider, service and location:
 * they all come from the visit being followed up.
 *
 * The slot the proposal already holds is included, because the hold itself
 * removes it from availability and the doctor must still see where they are.
 */
export async function openSlotsForProposal(
  proposalId: string,
  providerId: string,
  clinicId: string,
  date: string
) {
  const proposal = await loadOwnProposal(proposalId, providerId, clinicId)
  const appointment = await prisma.appointment.findFirst({
    where: { id: proposal.appointmentId, clinicId },
    select: {
      serviceId: true,
      locationId: true,
      timezone: true,
      service: { select: { duration: true } },
    },
  })
  if (!appointment) return []

  const slots = await availabilityService.getAvailableSlots({
    providerId,
    serviceId: appointment.serviceId,
    locationId: appointment.locationId ?? null,
    serviceDurationMinutes: appointment.service.duration,
    date,
    clinicId,
  })

  const held =
    dateKey(proposal.proposedStart, appointment.timezone || 'UTC') === date &&
    proposal.slotHoldId !== null &&
    !slots.some((s) => new Date(s.start).getTime() === proposal.proposedStart.getTime())
      ? [
          {
            providerId,
            locationId: appointment.locationId ?? null,
            serviceId: appointment.serviceId,
            timezone: appointment.timezone || 'UTC',
            start: proposal.proposedStart.toISOString(),
            end: proposal.proposedEnd.toISOString(),
          },
        ]
      : []

  return [...held, ...slots].sort((a, b) => a.start.localeCompare(b.start))
}

/**
 * Move the proposal to a time the doctor picked instead.
 *
 * The new slot is held before the old hold is released, so a doctor nudging
 * the time by half an hour cannot lose the slot to someone else in between.
 * A slot that is no longer free comes back as 409 `invalid_slot` from
 * `createSlotHold`, which is what the panel shows.
 */
export async function changeProposalSlot(
  proposalId: string,
  providerId: string,
  clinicId: string,
  performedById: string,
  next: { startTime: Date; endTime: Date }
) {
  const proposal = await loadOwnProposal(proposalId, providerId, clinicId)
  if (proposal.status !== 'PENDING') {
    const err = new Error('This follow-up has already been acted on') as ApiError
    err.statusCode = 400
    err.code = 'invalid_state'
    throw err
  }

  const appointment = await prisma.appointment.findFirst({
    where: { id: proposal.appointmentId, clinicId },
    select: { startTime: true, serviceId: true, locationId: true, timezone: true },
  })
  if (!appointment) {
    const err = new Error('The visit this follow-up belongs to is missing') as ApiError
    err.statusCode = 404
    err.code = 'not_found'
    throw err
  }

  const hold = await slotHoldService.createSlotHold({
    clinicId,
    providerId,
    serviceId: appointment.serviceId,
    locationId: appointment.locationId ?? null,
    timezone: appointment.timezone || 'UTC',
    startTime: next.startTime,
    endTime: next.endTime,
    patientId: proposal.patientId,
    performedById,
    bookingSource: 'PROVIDER',
    expiresAt: followUpHoldExpiry(appointment.timezone || 'UTC'),
  })

  if (proposal.slotHoldId && proposal.slotHoldId !== hold.id) {
    await slotHoldService
      .releaseSlotHold(proposal.slotHoldId, clinicId, performedById)
      .catch(() => false)
  }

  const updated = await prisma.followUpProposal.update({
    where: { id: proposalId, clinicId },
    data: {
      proposedStart: next.startTime,
      proposedEnd: next.endTime,
      slotHoldId: hold.id,
      lastError: null,
    },
  })

  await auditService.logAudit({
    clinicId,
    entityType: 'FollowUpProposal',
    entityId: proposalId,
    action: 'FOLLOW_UP_PROPOSAL_RESLOTTED',
    oldValue: { proposedStart: proposal.proposedStart },
    newValue: { proposedStart: next.startTime },
    performedById,
  })

  return updated
}

/**
 * Drop a pending proposal and give its slot back. Used when a regenerated
 * draft no longer hears a follow-up, and when the doctor removes the line.
 */
export async function discardProposal(
  proposalId: string,
  clinicId: string,
  performedById: string | null,
  providerId?: string
) {
  const proposal = await prisma.followUpProposal.findFirst({
    where: { id: proposalId, clinicId, ...(providerId ? { providerId } : {}) },
  })
  if (!proposal) return false
  if (proposal.slotHoldId) {
    await slotHoldService
      .releaseSlotHold(proposal.slotHoldId, clinicId, performedById ?? undefined)
      .catch(() => false)
  }
  await prisma.followUpProposal.update({
    where: { id: proposalId, clinicId },
    data: { status: 'DISMISSED', slotHoldId: null },
  })
  await auditService.logAudit({
    clinicId,
    entityType: 'FollowUpProposal',
    entityId: proposalId,
    action: 'FOLLOW_UP_PROPOSAL_DISMISSED',
    oldValue: { status: proposal.status },
    newValue: { status: 'DISMISSED' },
    performedById,
  })
  return true
}
