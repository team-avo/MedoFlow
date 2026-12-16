/**
 * F2: the patient's link to cancel or rebook a follow-up.
 *
 * Copied from checkoutLinkService, including the parts that matter:
 *
 *  - the token is 32 random bytes and only its SHA-256 is stored, so a stolen
 *    database row cannot be turned back into a working link;
 *  - opening it requires the patient to be signed in as the appointment's own
 *    patient. The link is a shortcut to their existing self-service controls,
 *    not a bypass of authentication;
 *  - an unknown, expired or someone else's token is reported as "not valid",
 *    never as "wrong person", so the link tells an attacker nothing;
 *  - the first open is audited.
 */
import crypto from 'crypto'
import { AppointmentLinkKind } from '@prisma/client'
import prisma from '../config/prisma'
import { withTenantBypass } from '../config/tenantContext'
import type { ApiError } from '../types/errors'
import * as auditService from './auditService'

/** Long enough for a follow-up weeks out, short enough to expire. */
export const APPOINTMENT_LINK_TTL_MS = 60 * 24 * 60 * 60 * 1000

/**
 * F11: a payment link stays usable until 12 hours after the visit starts, so a
 * patient who did not pay beforehand can still pay on the day, or just after
 * being seen, without the front desk reissuing anything.
 *
 * Plain milliseconds from the absolute start time, with no zone arithmetic, so
 * a clock change in the clinic's timezone cannot move it.
 */
export const PAY_LINK_GRACE_MS = 12 * 60 * 60 * 1000

export const payLinkExpiry = (startTime: Date): Date =>
  new Date(startTime.getTime() + PAY_LINK_GRACE_MS)

const frontendUrl = () =>
  (process.env.FRONTEND_URL || process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '')

export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

function notFound(): ApiError {
  const err = new Error('This appointment link is not valid') as ApiError
  err.statusCode = 404
  err.code = 'not_found'
  return err
}

/** Where each kind of link lands the patient. */
const LINK_PATH: Record<AppointmentLinkKind, string> = {
  MANAGE: '/appointments/manage',
  PAY: '/appointments/pay',
}

export async function createAppointmentLink(params: {
  clinicId: string
  appointmentId: string
  patientId: string
  /** F11: what the link lets them do. Defaults to cancelling or rebooking. */
  kind?: AppointmentLinkKind
  /** Defaults to the TTL; a follow-up link should not outlive its visit. */
  expiresAt?: Date
}): Promise<{ url: string; token: string; expiresAt: Date }> {
  const kind = params.kind ?? AppointmentLinkKind.MANAGE
  const expiresAt = params.expiresAt ?? new Date(Date.now() + APPOINTMENT_LINK_TTL_MS)
  const token = crypto.randomBytes(32).toString('hex')
  await prisma.appointmentLinkToken.create({
    data: {
      clinicId: params.clinicId,
      appointmentId: params.appointmentId,
      patientId: params.patientId,
      kind,
      tokenHash: hashToken(token),
      expiresAt,
    },
  })
  return {
    url: `${frontendUrl()}${LINK_PATH[kind]}?t=${token}`,
    token,
    expiresAt,
  }
}

/**
 * The signed-in patient opens their link. Returns the appointment to manage;
 * 404 for an unknown, expired or someone else's token.
 */
export async function openAppointmentLink(
  token: string,
  patientUserId: string,
  // F11: a token minted to cancel a visit must not open the payment page, and
  // the other way round. Collapsed into the same generic 404 as every other
  // refusal, so the link still tells an attacker nothing.
  kind: AppointmentLinkKind = AppointmentLinkKind.MANAGE
) {
  if (!/^[0-9a-f]{64}$/.test(token)) throw notFound()
  // Looked up by hash before any clinic context exists; the patient check
  // below is what keeps it theirs.
  const row = await withTenantBypass('appointment-link:open', () =>
    prisma.appointmentLinkToken.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { clinic: { select: { id: true, slug: true, name: true } } },
    })
  )
  if (!row || row.patientId !== patientUserId || row.expiresAt <= new Date()) throw notFound()
  if (row.kind !== kind) throw notFound()

  if (!row.usedAt) {
    await withTenantBypass('appointment-link:open', async () => {
      await prisma.appointmentLinkToken.updateMany({
        where: { id: row.id, clinicId: row.clinicId, usedAt: null },
        data: { usedAt: new Date() },
      })
      await auditService.logAudit({
        clinicId: row.clinicId,
        entityType: 'Appointment',
        entityId: row.appointmentId,
        action: 'APPOINTMENT_LINK_OPENED',
        performedById: patientUserId,
      })
    })
  }

  return {
    appointmentId: row.appointmentId,
    clinicId: row.clinic.id,
    clinicSlug: row.clinic.slug,
    clinicName: row.clinic.name,
  }
}
