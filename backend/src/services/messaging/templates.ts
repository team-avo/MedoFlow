/**
 * F2: the only place a patient-facing notification body is composed.
 *
 * PRIVACY RULE, asserted by a test over the serialized body: a message may
 * carry the clinic name, the date and time, and a link. It may NOT carry the
 * service name, the reason for the visit, the clinician's specialty, or any
 * clinical detail. SMS is not BAA-covered by default and the text sits on a
 * lock screen, so "you have an appointment" is the most that may be said.
 *
 * The patient's own name is deliberately omitted too: a message read by
 * someone else should not confirm who is under care at this clinic.
 */
import { DateTime } from 'luxon'
import type { OutboundMessage } from './types'

export interface FollowUpBookedPayload {
  clinicName: string
  startTime: Date
  timezone: string
  /** Where the patient can cancel or rebook. */
  link: string
}

const whenLabel = (startTime: Date, timezone: string): string => {
  const dt = DateTime.fromJSDate(startTime, { zone: timezone })
  const safe = dt.isValid ? dt : DateTime.fromJSDate(startTime, { zone: 'UTC' })
  return safe.toFormat("ccc d LLL 'at' h:mm a")
}

/** "Your next appointment at <clinic> is <when>. Change or cancel: <link>" */
export const followUpBooked = (payload: FollowUpBookedPayload): OutboundMessage => {
  const when = whenLabel(payload.startTime, payload.timezone)
  return {
    subject: `Your next appointment at ${payload.clinicName}`,
    body: `Your next appointment at ${payload.clinicName} is ${when}. To change or cancel it: ${payload.link}`,
  }
}
