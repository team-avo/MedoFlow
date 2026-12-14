/**
 * F1: the doctor's intake form, sent before the visit.
 *
 * Every minute, for each confirmed visit starting within the longest allowed
 * lead time, the patient is sent a link to their doctor's intake form once the
 * visit is that doctor's lead time away (30 minutes unless the doctor changed
 * it). Not for a patient's first visit at the clinic: that one has the
 * onboarding form instead. Not when the doctor switched their form off, and
 * not when the patient has already answered it for this visit.
 *
 * Sent once per visit: the FormRequest row is unique on (visit, form), so two
 * ticks, or two API instances, can't both send. The text says only the clinic,
 * the time and the link (messaging/templates.ts). Copied in shape from
 * providerReminderService; it never throws for one visit's problem.
 */
import type { Prisma } from '@prisma/client'
import prisma from '../config/prisma'
import { DEFAULT_INTAKE_LEAD_MINUTES, INTAKE_LEAD_MINUTES_MAX } from '../config/defaultPatientForms'
import * as auditService from './auditService'
import { createFormRequest, deliverFormRequest } from './formRequestService'
import { preVisitForm } from './messaging/templates'

/** Look this far ahead: the longest lead time a doctor may choose. */
export const PRE_VISIT_LOOKAHEAD_MS = INTAKE_LEAD_MINUTES_MAX * 60 * 1000
/** A tick handles at most this many visits; the rest are picked up next minute. */
export const PRE_VISIT_BATCH = 200

const MINUTE_MS = 60 * 1000

/** Pure: is a visit at `startTime` due its form at `now`, for this lead time? */
export function isPreVisitFormDue(startTime: Date, leadMinutes: number, now: Date): boolean {
  const start = startTime.getTime()
  return start > now.getTime() && start - leadMinutes * MINUTE_MS <= now.getTime()
}

/** The statuses that count as an earlier visit (a booked or completed one). */
const VISIT_STATUSES: Prisma.AppointmentWhereInput['status'] = { in: ['CONFIRMED', 'COMPLETED'] }

/** True when the patient has an earlier booked or completed visit at this clinic. */
export async function hasEarlierVisit(appt: {
  id: string
  clinicId: string
  patientId: string
  startTime: Date
}): Promise<boolean> {
  const earlier = await prisma.appointment.count({
    where: {
      clinicId: appt.clinicId,
      patientId: appt.patientId,
      id: { not: appt.id },
      startTime: { lt: appt.startTime },
      status: VISIT_STATUSES,
    },
  })
  return earlier > 0
}

const isUniqueViolation = (e: unknown) =>
  typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002'

/**
 * Sends the forms that are due. Returns how many links were created this tick
 * (sent, or recorded for a clinic with no SMS or e-mail configured). Runs
 * inside the cron tenant bypass.
 */
export async function sendPreVisitIntakes(now: Date = new Date()): Promise<number> {
  const upcoming = await prisma.appointment.findMany({
    where: {
      status: 'CONFIRMED',
      startTime: { gt: now, lte: new Date(now.getTime() + PRE_VISIT_LOOKAHEAD_MS) },
      provider: { isActive: true, intakeForms: { some: { kind: 'INTAKE', isActive: true } } },
      formRequests: { none: { kind: 'INTAKE' } },
    },
    select: {
      id: true,
      clinicId: true,
      patientId: true,
      startTime: true,
      endTime: true,
      timezone: true,
      clinic: { select: { name: true } },
      patient: { select: { id: true, email: true, phone: true } },
      provider: {
        select: {
          intakeForms: {
            where: { kind: 'INTAKE', isActive: true },
            select: { id: true, leadMinutes: true },
            take: 1,
          },
        },
      },
    },
    orderBy: { startTime: 'asc' },
    take: PRE_VISIT_BATCH,
  })

  let created = 0
  for (const appt of upcoming) {
    const form = appt.provider.intakeForms[0]
    if (!form) continue
    if (!isPreVisitFormDue(appt.startTime, form.leadMinutes ?? DEFAULT_INTAKE_LEAD_MINUTES, now)) {
      continue
    }
    try {
      if (!(await hasEarlierVisit(appt))) continue
      const answered = await prisma.formResponse.count({
        where: { clinicId: appt.clinicId, appointmentId: appt.id, templateId: form.id },
      })
      if (answered > 0) continue

      let request
      try {
        request = await createFormRequest({
          clinicId: appt.clinicId,
          patientId: appt.patientId,
          templateId: form.id,
          kind: 'INTAKE',
          appointmentId: appt.id,
          // Useful until the visit is over, and no longer.
          expiresAt: appt.endTime,
        })
      } catch (e) {
        if (isUniqueViolation(e)) continue // another tick got there first
        throw e
      }
      created += 1

      const { channel, sent } = await deliverFormRequest({
        formRequestId: request.id,
        clinicId: appt.clinicId,
        patient: appt.patient,
        message: preVisitForm({
          clinicName: appt.clinic.name,
          startTime: appt.startTime,
          timezone: appt.timezone,
          link: request.url,
        }),
      })
      await auditService.logAudit({
        clinicId: appt.clinicId,
        entityType: 'FormRequest',
        entityId: request.id,
        action: 'FORM_REQUEST_SENT',
        newValue: { kind: 'INTAKE', appointmentId: appt.id, channel, sent },
        performedById: null,
      })
    } catch {
      // One visit's problem must not stop the others. Ids only: no PHI.
      console.warn(`[pre-visit-intake] appointment ${appt.id} skipped after an error`)
    }
  }
  return created
}
