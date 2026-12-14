import { dateKeyInZone } from '@/lib/timezone'

/**
 * When a visit's consultation room may be opened (F3.4): the browser-side
 * mirror of backend `services/consultationAccess.ts`.
 *
 * A visit from 8 December still opened the consultation room on 9 December.
 * The backend now refuses it; this stops the UI offering a button that can
 * only fail, and says why instead.
 *
 * The window closes at the END OF THE VISIT'S OWN DAY, in the clinic's
 * display zone, so a consultation that overruns its slot is never cut off
 * mid-call. This is the same shape as `canSelfServe` in
 * components/account/PatientAppointmentActions.tsx.
 *
 * Writing the note up afterwards is deliberately NOT gated: the AI Scribe
 * console stays reachable for a past visit. Only the live room closes.
 */

export const CONSULTATION_OPEN_STATUSES = ['CONFIRMED', 'COMPLETED']

export interface ConsultationWindow {
  startTime: string
  status: string
}

/** True while this visit's consultation room may still be opened. */
export function canOpenConsultation(
  appointment: ConsultationWindow | null | undefined,
  now: Date = new Date()
): boolean {
  if (!appointment?.startTime) return false
  if (!CONSULTATION_OPEN_STATUSES.includes(appointment.status)) return false
  // yyyy-MM-dd compares correctly as a string, and both sides are in the
  // display zone, so this is "not before today" in the clinic's own calendar.
  return dateKeyInZone(appointment.startTime) >= dateKeyInZone(now)
}

/** Why the room will not open, as a sentence, or null when it will. */
export function consultationClosedReason(
  appointment: ConsultationWindow | null | undefined,
  now: Date = new Date()
): string | null {
  if (!appointment?.startTime) return null
  if (canOpenConsultation(appointment, now)) return null

  if (!CONSULTATION_OPEN_STATUSES.includes(appointment.status)) {
    return 'This appointment must be confirmed or completed to open a consultation room.'
  }
  return 'This visit has passed. Its consultation room closed at the end of the visit day; book a new appointment to see this patient again.'
}

// ---------------------------------------------------------------------------
// Starting a scribe
// ---------------------------------------------------------------------------

export interface ScribeCandidate extends ConsultationWindow {
  provider?: { id: string } | null
}

/**
 * True when the signed-in clinician may start a scribe on this visit.
 *
 * Lives beside `canOpenConsultation` and REUSES its day rule, rather than
 * re-deriving it, so the two gates cannot drift. Before this it checked only
 * the status and the provider, so the appointments list -- which spans any date
 * range the user picks -- offered "Start scribe" on a visit from last month and
 * then dead-ended on the room's own refusal.
 *
 * Note the deliberate asymmetry with `canOpenConsultation`, which also admits
 * COMPLETED: opening a room is a read-ish act and a doctor legitimately re-opens
 * a finished visit to look at it, but this gate links straight into `autostart`,
 * which BEGINS A RECORDING. Offering that on a completed visit invites a second
 * scribe session over a note that already exists, which is a data problem rather
 * than a UX one. CONFIRMED only is the point, not an oversight.
 */
export function canStartScribe(
  appointment: ScribeCandidate | null | undefined,
  providerId: string | null | undefined,
  now: Date = new Date()
): boolean {
  if (!appointment || !providerId) return false
  if (appointment.provider?.id !== providerId) return false
  if (appointment.status !== 'CONFIRMED') return false
  return canOpenConsultation(appointment, now)
}

/** Why "Start scribe" is unavailable, as a sentence, or null when it is not. */
export function scribeBlockedReason(
  appointment: ScribeCandidate | null | undefined,
  providerId: string | null | undefined,
  now: Date = new Date()
): string | null {
  if (!appointment || !providerId) return null
  if (canStartScribe(appointment, providerId, now)) return null
  if (appointment.provider?.id !== providerId) {
    return 'Only the clinician on an appointment can scribe its visit.'
  }
  if (appointment.status !== 'CONFIRMED') {
    return 'This appointment must be confirmed before a scribe can be started.'
  }
  return 'This visit has passed. Its consultation room closed at the end of the visit day, so a scribe can no longer be started; you can still write the note up by hand.'
}
