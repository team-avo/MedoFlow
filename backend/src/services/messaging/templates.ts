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
  /**
   * F11: where the patient can pay, when the clinic asks for payment before
   * the visit. Optional, and when it is absent the body is byte for byte what
   * it was before F11.
   *
   * One message, not two: a patient told about a new appointment and then sent
   * a second text about paying for it reads the second as a dunning notice.
   */
  payLink?: string
}

const whenLabel = (startTime: Date, timezone: string): string => {
  const dt = DateTime.fromJSDate(startTime, { zone: timezone })
  const safe = dt.isValid ? dt : DateTime.fromJSDate(startTime, { zone: 'UTC' })
  return safe.toFormat("ccc d LLL 'at' h:mm a")
}

/** "Your next appointment at <clinic> is <when>. Change or cancel: <link>" */
export const followUpBooked = (payload: FollowUpBookedPayload): OutboundMessage => {
  const when = whenLabel(payload.startTime, payload.timezone)
  const pay = payload.payLink ? ` You can pay for it in advance here: ${payload.payLink}` : ''
  return {
    subject: `Your next appointment at ${payload.clinicName}`,
    body: `Your next appointment at ${payload.clinicName} is ${when}. To change or cancel it: ${payload.link}${pay}`,
  }
}

export interface PaymentDuePayload {
  clinicName: string
  startTime: Date
  timezone: string
  /** Where the patient can pay. */
  payLink: string
}

/**
 * F11: payment for a visit that is already booked, sent by the hours-before
 * sweep or by a doctor pressing Remind patient. There is no booking news to
 * carry here, so this is its own template rather than a second parameter.
 *
 * Deliberately no amount, in the body or the subject. A price is not PHI by
 * itself, but a clinic that publishes its price list turns a figure on a lock
 * screen into a usable guess at which service was booked, which is exactly
 * what the no-service-name rule exists to prevent. The amount is shown on the
 * payment page, behind sign-in. A currency assertion over every template keeps
 * this honest.
 *
 * It also says the visit stands either way, because a patient who cannot pay
 * today must not read this as a cancellation notice.
 */
export const paymentDue = (payload: PaymentDuePayload): OutboundMessage => {
  const when = whenLabel(payload.startTime, payload.timezone)
  return {
    subject: `Payment for your appointment at ${payload.clinicName}`,
    body: `${payload.clinicName} can take payment for your appointment on ${when} here: ${payload.payLink} Your appointment is booked either way.`,
  }
}

/**
 * F11: the title of the in-portal notification that goes with a pay link.
 *
 * Composed here with the message bodies, so the same privacy rule and the same
 * test cover the stored string. It is read inside the portal, behind sign-in,
 * and still carries no amount: the row is also what the bell and the list
 * render, and those are read over shoulders.
 */
export const paymentLinkNotificationTitle = (clinicName: string): string =>
  `${clinicName} can take payment for your upcoming appointment`

export interface PreVisitFormPayload {
  clinicName: string
  startTime: Date
  timezone: string
  /** The patient's own form link. */
  link: string
}

/**
 * F1: the doctor's intake form, sent before a visit. Same rule as above: the
 * clinic, the time and the link. Not the doctor, not the questions, not the word
 * "intake" (it reads as clinical on a lock screen).
 */
export const preVisitForm = (payload: PreVisitFormPayload): OutboundMessage => {
  const when = whenLabel(payload.startTime, payload.timezone)
  return {
    subject: `A short form from ${payload.clinicName}`,
    body: `${payload.clinicName} has a short form for you before your appointment on ${when}: ${payload.link}`,
  }
}

export interface RegistrationFormPayload {
  clinicName: string
  link: string
}

/** F1: the clinic's one-time registration (onboarding) form. */
export const registrationForm = (payload: RegistrationFormPayload): OutboundMessage => ({
  subject: `Your registration form for ${payload.clinicName}`,
  body: `${payload.clinicName} has asked you to fill in your registration form: ${payload.link}`,
})
