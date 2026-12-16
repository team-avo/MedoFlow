/**
 * F11: the payment link for a visit that is already booked.
 *
 * A clinic may ask a patient to pay before they come. It never blocks the
 * visit: the appointment is CONFIRMED either way, and the sweep that cancels
 * unpaid bookings only looks at PENDING_PAYMENT rows, so it can never reach
 * one of these. The clinic chooses when the link goes out:
 *
 *   paymentLinkLeadHours = null  at booking, with the appointment message
 *   paymentLinkLeadHours = N     N hours before the visit, from the cron
 *
 * and a doctor can always send one by hand from the appointment page.
 *
 * One function mints the token, writes the in-portal notification, sends the
 * message and audits it, so a link sent by the sweep and a link sent by a
 * doctor differ only by the trigger recorded against them.
 *
 * Idempotency has two levels. The cheap pre-filter is "this appointment has no
 * PAY token yet", which is the same shape preVisitIntakeService uses. The
 * race-proof gate is the Notification unique key on (user, kind, appointment),
 * written with skipDuplicates before the message goes out: a count of 0 means
 * another tick got there first.
 *
 * Known limit, the same trade-off providerReminderService already makes: the
 * notification row is written before the message is sent, so a transport
 * failure is not retried by the sweep. It is softer here, because the
 * in-portal notification is itself a delivery channel and Remind patient is
 * the recovery path.
 */
import { AppointmentLinkKind } from '@prisma/client'
import prisma from '../config/prisma'
import * as auditService from './auditService'
import { createAppointmentLink, payLinkExpiry } from './followUpLinkService'
import { notify } from './messaging'
import { isInvoicePartiallyPaid } from './paymentService'
import { canTakePaymentNow } from './schedulingCore'
import { paymentDue, paymentLinkNotificationTitle } from './messaging/templates'

/** The in-portal notification kind for a payment link. */
export const PAYMENT_LINK_NOTIFICATION_KIND = 'APPOINTMENT_PAYMENT_LINK'

/** The longest lead a clinic may configure, and so how far the sweep looks. */
export const PAYMENT_LINK_MAX_LEAD_HOURS = 336
/** A tick handles at most this many visits; the rest wait for the next minute. */
export const PAYMENT_LINK_BATCH = 200

const HOUR_MS = 60 * 60 * 1000

/** Pure: is a visit at `startTime` due its payment link at `now`? */
export function isPaymentLinkDue(startTime: Date, leadHours: number, now: Date): boolean {
  const start = startTime.getTime()
  return start > now.getTime() && start - leadHours * HOUR_MS <= now.getTime()
}

export type PaymentLinkTrigger = 'AUTO' | 'MANUAL' | 'BOOKING'

export interface SendPaymentLinkResult {
  channel: string
  sent: boolean
  expiresAt: Date
  /**
   * The link itself, only when it could not be delivered. A clinic with no SMS
   * or e-mail configured still needs a way to hand it over, and the doctor
   * reads it off the screen.
   */
  link?: string
}

/**
 * Mints a PAY link for one appointment, resurfaces the patient's notification,
 * sends the message and audits it. Never throws for a delivery problem.
 */
export async function sendPaymentLink(params: {
  appointment: {
    id: string
    clinicId: string
    patientId: string
    startTime: Date
    timezone: string
  }
  clinicName: string
  patient: { email: string | null; phone: string | null }
  trigger: PaymentLinkTrigger
  performedById: string | null
  /**
   * Carry the link back instead of sending it. Used at booking time, where the
   * appointment message already carries both links and a second message would
   * read as a dunning notice.
   */
  deferDelivery?: boolean
}): Promise<SendPaymentLinkResult> {
  const { appointment, patient } = params
  const expiresAt = payLinkExpiry(appointment.startTime)
  const link = await createAppointmentLink({
    clinicId: appointment.clinicId,
    appointmentId: appointment.id,
    patientId: appointment.patientId,
    kind: AppointmentLinkKind.PAY,
    expiresAt,
  })

  // One row per (patient, kind, appointment), resurfaced rather than piled up:
  // a doctor chasing a patient three times should leave one unread item at the
  // top of their list, not three.
  await prisma.notification.upsert({
    where: {
      userId_kind_appointmentId: {
        userId: appointment.patientId,
        kind: PAYMENT_LINK_NOTIFICATION_KIND,
        appointmentId: appointment.id,
      },
      // The unique key alone does not satisfy the tenant guard, which reads
      // the where clause and not the data. Without this a doctor pressing
      // Remind patient inside a request context gets a 500: the cron path only
      // worked because it runs under withTenantBypass.
      clinicId: appointment.clinicId,
    },
    create: {
      clinicId: appointment.clinicId,
      userId: appointment.patientId,
      kind: PAYMENT_LINK_NOTIFICATION_KIND,
      title: paymentLinkNotificationTitle(params.clinicName),
      link: `/account/appointments/${appointment.id}/pay`,
      appointmentId: appointment.id,
      startsAt: appointment.startTime,
    },
    update: {
      title: paymentLinkNotificationTitle(params.clinicName),
      link: `/account/appointments/${appointment.id}/pay`,
      startsAt: appointment.startTime,
      readAt: null,
    },
  })

  let channel = 'none'
  let sent = false
  if (!params.deferDelivery) {
    try {
      // A placeholder address created for a walk-in is not a real inbox.
      const email = patient.email?.endsWith('@patients.invalid') ? null : (patient.email ?? null)
      const result = await notify(
        { phone: patient.phone ?? null, email, userId: appointment.patientId },
        paymentDue({
          clinicName: params.clinicName,
          startTime: appointment.startTime,
          timezone: appointment.timezone || 'UTC',
          payLink: link.url,
        })
      )
      channel = result.channel
      sent = result.channel !== 'log'
    } catch (err) {
      // The notification is already in their portal, so an SMS outage is not a
      // failure of the whole thing. Ids only, never the body or the number.
      console.warn(
        `[payment-link] appointment ${appointment.id} not messaged:`,
        (err as Error).message
      )
    }
  }

  await auditService.logAudit({
    clinicId: appointment.clinicId,
    entityType: 'Appointment',
    entityId: appointment.id,
    action: 'PAYMENT_LINK_SENT',
    // Channel and trigger only. Never the link: it is a bearer credential
    // until the patient signs in, and AuditLog is append-only.
    newValue: { channel, sent, trigger: params.trigger },
    performedById: params.performedById,
  })

  return { channel, sent, expiresAt, ...(sent ? {} : { link: link.url }) }
}

/**
 * Sends the payment links that are due. Returns how many went out this tick.
 * Runs inside the cron tenant bypass.
 */
export async function sendDuePaymentLinks(now: Date = new Date()): Promise<number> {
  const upcoming = await prisma.appointment.findMany({
    where: {
      status: 'CONFIRMED',
      paymentStatus: { not: 'PAID' },
      priceAtBooking: { gt: 0 },
      startTime: { gt: now, lte: new Date(now.getTime() + PAYMENT_LINK_MAX_LEAD_HOURS * HOUR_MS) },
      clinic: { collectPaymentBeforeVisit: true, paymentLinkLeadHours: { not: null } },
      // Cheap pre-filter: nothing has minted a PAY link for this visit yet.
      linkTokens: { none: { kind: AppointmentLinkKind.PAY } },
    },
    select: {
      id: true,
      clinicId: true,
      patientId: true,
      startTime: true,
      timezone: true,
      clinic: { select: { name: true, paymentLinkLeadHours: true } },
      patient: { select: { email: true, phone: true } },
    },
    orderBy: { startTime: 'asc' },
    take: PAYMENT_LINK_BATCH,
  })

  let sentCount = 0
  for (const appt of upcoming) {
    const leadHours = appt.clinic.paymentLinkLeadHours
    if (leadHours === null) continue
    if (!isPaymentLinkDue(appt.startTime, leadHours, now)) continue
    try {
      // The race-proof gate: whoever writes this row owns the send. A second
      // tick, or a second API instance, gets a count of 0 and stops here.
      const claimed = await prisma.notification.createMany({
        data: [
          {
            clinicId: appt.clinicId,
            userId: appt.patientId,
            kind: PAYMENT_LINK_NOTIFICATION_KIND,
            title: paymentLinkNotificationTitle(appt.clinic.name),
            link: `/account/appointments/${appt.id}/pay`,
            appointmentId: appt.id,
            startsAt: appt.startTime,
          },
        ],
        skipDuplicates: true,
      })
      if (claimed.count === 0) continue

      await sendPaymentLink({
        appointment: appt,
        clinicName: appt.clinic.name,
        patient: appt.patient,
        trigger: 'AUTO',
        performedById: null,
      })
      sentCount += 1
    } catch {
      // One patient's problem must not stop the batch. Ids only: no PHI.
      console.warn(`[payment-link] appointment ${appt.id} skipped after an error`)
    }
  }
  return sentCount
}

/** Why a doctor cannot send a payment link right now. */
export type RemindBlock =
  | 'not_found'
  | 'invalid_state'
  | 'nothing_to_pay'
  | 'invoice_partially_paid'
  | 'expired_hold'
  | 'link_expired'
  | 'collect_at_desk'

const REMIND_BLOCK_MESSAGES: Record<RemindBlock, string> = {
  not_found: 'Appointment not found',
  invalid_state: 'This appointment is not awaiting payment',
  nothing_to_pay: 'There is nothing to pay for this appointment',
  invoice_partially_paid:
    'This visit has been part paid already. Take the remainder at the desk or from the invoice',
  expired_hold: 'This booking is no longer being held',
  link_expired: 'This visit is too long past. Take payment at the desk or from the invoice',
  collect_at_desk: 'This clinic takes payment at the desk',
}

/**
 * F11: Remind patient, pressed by a doctor or the front desk on a visit that
 * has not been paid for.
 *
 * Every refusal comes from the same predicate the payment itself uses, so the
 * button can never be offered where it would only fail. A repeat press does
 * re-send the message, deliberately: chasing a patient is the point. The
 * notification is resurfaced rather than duplicated.
 */
export async function remindPatientToPay(params: {
  appointmentId: string
  clinicId: string
  performedById: string
  now?: Date
}): Promise<{ ok: true; result: SendPaymentLinkResult } | { ok: false; code: RemindBlock }> {
  const now = params.now ?? new Date()
  const appointment = await prisma.appointment.findFirst({
    where: { id: params.appointmentId, clinicId: params.clinicId },
    select: {
      id: true,
      clinicId: true,
      patientId: true,
      startTime: true,
      timezone: true,
      status: true,
      paymentStatus: true,
      paymentRequirementType: true,
      depositAmount: true,
      priceAtBooking: true,
      bookingHoldExpiresAt: true,
      clinic: { select: { name: true, collectPaymentBeforeVisit: true } },
      patient: { select: { email: true, phone: true } },
    },
  })
  if (!appointment) return { ok: false, code: 'not_found' }

  // A clinic that takes payment at the desk should not be sending patients a
  // pay link by accident. The setting is the clinic's policy, and the button
  // is hidden for them; this is the matching refusal behind it.
  if (!appointment.clinic.collectPaymentBeforeVisit) {
    return { ok: false, code: 'collect_at_desk' }
  }

  // The link would be dead on arrival once the grace period is over.
  if (payLinkExpiry(appointment.startTime).getTime() <= now.getTime()) {
    return { ok: false, code: 'link_expired' }
  }

  const readiness = canTakePaymentNow(
    {
      status: appointment.status,
      paymentStatus: appointment.paymentStatus,
      amountToCharge:
        appointment.paymentRequirementType === 'DEPOSIT' && appointment.depositAmount
          ? Number(appointment.depositAmount)
          : Number(appointment.priceAtBooking),
      holdExpiresAt: appointment.bookingHoldExpiresAt,
      invoicePartiallyPaid: await isInvoicePartiallyPaid(appointment.id, appointment.clinicId),
    },
    now
  )
  if (!readiness.ok) return { ok: false, code: readiness.code }

  const result = await sendPaymentLink({
    appointment,
    clinicName: appointment.clinic.name,
    patient: appointment.patient,
    trigger: 'MANUAL',
    performedById: params.performedById,
  })
  return { ok: true, result }
}

export const remindBlockMessage = (code: RemindBlock): string => REMIND_BLOCK_MESSAGES[code]
