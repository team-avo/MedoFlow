/**
 * F2: the follow-up the scribe heard in a consultation.
 *
 * The proposal already holds a slot on the doctor's calendar when it arrives
 * here; this client only reads it, moves it, or removes it. The booking
 * itself happens when the doctor approves the note, so that a note is never
 * held hostage to a scheduling failure.
 */
import api from './api'

export type FollowUpStatus = 'PENDING' | 'CONFIRMED' | 'DISMISSED'

export interface FollowUpProposal {
  id: string
  status: FollowUpStatus
  /** Whole days from the visit to the proposal, as the scribe heard it. */
  intervalDays: number
  /** What was said, for the doctor to check the interval against. */
  rawText: string | null
  proposedStart: string
  proposedEnd: string
  /** Null when no slot could be held; `lastError` then says why. */
  slotHoldId: string | null
  lastError: string | null
  bookedAppointmentId: string | null
}

/** A time the follow-up could move to. Matches the scheduling slot shape. */
export interface FollowUpSlot {
  start: string
  end: string
  timezone: string
}

/**
 * Whether the patient was actually told, for the seconds after approval.
 *
 * The backend knows: notify() reports which channel carried the message, and a
 * channel of 'log' means nothing was sent. That truth reaches the approve
 * response as session.followUp.notified, and this is where the panel reads it.
 *
 * Deliberately a cache key rather than a column: the value is only interesting
 * immediately after approving, and adding a migration to the proposal model for
 * one sentence is not worth it. Same idiom as `lastSendKey` in lib/rxCartApi.
 */
export const followUpNotifyKey = (sessionId: string) =>
  ['follow-up', 'notified', sessionId] as const

export const getFollowUpProposal = async (sessionId: string): Promise<FollowUpProposal | null> => {
  const { data } = await api.get(`/follow-ups/sessions/${sessionId}/proposal`)
  return data.data.proposal as FollowUpProposal | null
}

export const getFollowUpSlots = async (
  proposalId: string,
  date: string
): Promise<FollowUpSlot[]> => {
  const { data } = await api.get(`/follow-ups/proposals/${proposalId}/slots?date=${date}`)
  return data.data.slots as FollowUpSlot[]
}

export const changeFollowUpSlot = async (
  proposalId: string,
  body: { startTime: string; endTime: string }
): Promise<FollowUpProposal> => {
  const { data } = await api.put(`/follow-ups/proposals/${proposalId}/slot`, body)
  return data.data.proposal as FollowUpProposal
}

export const dismissFollowUp = async (proposalId: string): Promise<void> => {
  await api.delete(`/follow-ups/proposals/${proposalId}`)
}

/** The doctor's explicit confirmation, sent with "Approve & send". */
export interface FollowUpConfirmation {
  proposalId: string
  acknowledged: true
}
