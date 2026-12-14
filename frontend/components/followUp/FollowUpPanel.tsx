'use client'

/**
 * F2: the follow-up the scribe heard, with its slot already held.
 *
 *  - the interval and the words it came from are both shown, so the doctor
 *    can check one against the other before anything is booked;
 *  - the time can be moved to any open slot, or the line removed outright;
 *  - nothing is booked and no message goes to the patient until the doctor
 *    ticks the confirmation.
 *
 * The parent owns the approve button; this panel reports what would be booked
 * through `onSelectionChange`, exactly as DetectedProductsPanel does.
 */
import React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClock, CheckCircle2, AlertTriangle, X, Quote } from 'lucide-react'
import {
  changeFollowUpSlot,
  dismissFollowUp,
  getFollowUpProposal,
  getFollowUpSlots,
  followUpNotifyKey,
  type FollowUpProposal,
} from '@/lib/followUpApi'
import { apiErrorOf } from '@/lib/apiError'
import { dateKeyInZone, formatLongDateTime, formatClockShort } from '@/lib/timezone'

export interface FollowUpSelection {
  proposalId: string
  /** The doctor ticked "Book this follow-up". */
  acknowledged: boolean
}

interface Props {
  sessionId: string
  /** Lock the panel while the note is being approved. */
  disabled?: boolean
  onSelectionChange: (selection: FollowUpSelection | null) => void
}

const dayLabel = (interval: number) => (interval === 1 ? '1 day' : `${interval} days`)

export function FollowUpPanel({ sessionId, disabled, onSelectionChange }: Props) {
  const queryClient = useQueryClient()
  // Written by ScribeReviewPanel from the approve response; undefined once the
  // page has been reloaded, in which case the panel makes no claim either way.
  const notified = queryClient.getQueryData<boolean | null>(followUpNotifyKey(sessionId))
  const key = ['follow-up', 'proposal', sessionId]
  const { data: proposal, isLoading } = useQuery({
    queryKey: key,
    queryFn: () => getFollowUpProposal(sessionId),
  })

  const [acknowledged, setAcknowledged] = React.useState(false)
  const [removed, setRemoved] = React.useState(false)
  const [picking, setPicking] = React.useState(false)
  const [date, setDate] = React.useState<string>('')
  const [error, setError] = React.useState<string | null>(null)

  const pending = proposal?.status === 'PENDING'
  const live = pending && !removed

  React.useEffect(() => {
    if (!proposal || !live) {
      onSelectionChange(null)
      return
    }
    onSelectionChange({ proposalId: proposal.id, acknowledged })
  }, [proposal, live, acknowledged, onSelectionChange])

  // The date the picker opens on: the day currently proposed.
  React.useEffect(() => {
    if (proposal && !date) setDate(dateKeyInZone(proposal.proposedStart))
  }, [proposal, date])

  const { data: slots = [], isFetching: slotsLoading } = useQuery({
    queryKey: ['follow-up', 'slots', proposal?.id, date],
    queryFn: () => getFollowUpSlots(proposal!.id, date),
    enabled: picking && !!proposal && !!date,
  })

  const moveMutation = useMutation({
    mutationFn: (v: { startTime: string; endTime: string }) => changeFollowUpSlot(proposal!.id, v),
    onSuccess: (updated: FollowUpProposal) => {
      setError(null)
      // A changed time needs a fresh confirmation, as the Rx panel does.
      setAcknowledged(false)
      setPicking(false)
      queryClient.setQueryData(key, updated)
    },
    onError: (err) => setError(apiErrorOf(err).message),
  })

  const removeMutation = useMutation({
    mutationFn: () => dismissFollowUp(proposal!.id),
    onSuccess: () => {
      setError(null)
      setAcknowledged(false)
      setRemoved(true)
      onSelectionChange(null)
    },
    onError: (err) => setError(apiErrorOf(err).message),
  })

  if (isLoading || !proposal) return null

  if (proposal.status === 'CONFIRMED') {
    return (
      <section
        aria-label="Follow-up booked"
        className="space-y-1 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5"
      >
        <p className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
          <CheckCircle2 className="h-4 w-4" />
          Follow-up booked for {formatLongDateTime(proposal.proposedStart)}
        </p>
        {/* Only claim the patient was told when they were. The backend reports
            which channel carried the message, and a channel of 'log' means
            nothing was sent: with no email or SMS configured this panel used to
            promise a message that never left the building. After a reload the
            value is gone, so it makes no claim at all rather than a stale one.

            The failure names both causes because `notify()` falls through to
            'log' for either: a channel that is not configured (no Twilio or
            email credentials, the usual case on a demo server) OR one that
            cannot reach this patient (no phone or e-mail on record). Blaming
            only the patient record sent clinicians hunting through a patient
            who had an address all along. */}
        {notified === true && (
          <p className="text-xs text-emerald-800">The patient has been sent the details.</p>
        )}
        {notified === false && (
          <p className="text-xs text-amber-800">
            No message was sent: this clinic has no email or SMS channel set up, or there is no
            contact detail on file for this patient. Tell them at the desk.
          </p>
        )}
      </section>
    )
  }

  if (!pending || removed) {
    return (
      <section
        aria-label="Follow-up"
        className="rounded-2xl border border-slate-200 bg-slate-50 p-5"
      >
        <p className="text-sm text-slate-600">
          No follow-up will be booked for this visit. You can still book one from the calendar.
        </p>
      </section>
    )
  }

  const noSlot = proposal.slotHoldId === null

  return (
    <section
      aria-label="Follow-up"
      className="space-y-4 rounded-2xl border border-sky-200 bg-white p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <CalendarClock className="h-4 w-4 text-sky-700" />
            Follow-up in {dayLabel(proposal.intervalDays)}
          </h3>
          <p className="text-xs text-slate-500">
            Heard in this conversation. Nothing is booked until you confirm below.
          </p>
        </div>
        <button
          type="button"
          onClick={() => removeMutation.mutate()}
          disabled={disabled || removeMutation.isPending}
          aria-label="Remove the follow-up"
          className="inline-flex h-7 items-center gap-1 rounded-full border border-slate-200 px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          <X className="h-3.5 w-3.5" />
          Remove
        </button>
      </div>

      {proposal.rawText && (
        <p className="flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs italic text-slate-600">
          <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span data-testid="follow-up-raw-text">{proposal.rawText}</span>
        </p>
      )}

      {noSlot ? (
        <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-xs font-semibold text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {proposal.lastError ?? 'No slot is held for this follow-up yet.'}
        </p>
      ) : (
        <p className="text-sm font-semibold text-slate-800" data-testid="follow-up-slot">
          {formatLongDateTime(proposal.proposedStart)}
          <span className="ml-2 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-sky-800">
            Held for you
          </span>
        </p>
      )}

      <div className="space-y-2">
        <button
          type="button"
          onClick={() => setPicking((v) => !v)}
          disabled={disabled}
          aria-expanded={picking}
          className="text-xs font-semibold text-sky-700 underline hover:text-sky-900 disabled:opacity-50"
        >
          {picking ? 'Keep this time' : 'Change time'}
        </button>

        {picking && (
          <div className="space-y-2 rounded-xl border border-slate-200 p-3">
            <label className="block text-xs font-semibold text-slate-700" htmlFor="follow-up-date">
              Date
            </label>
            <input
              id="follow-up-date"
              type="date"
              value={date}
              disabled={disabled}
              onChange={(e) => setDate(e.target.value)}
              className="rounded-lg border border-slate-200 px-2 py-1 text-sm"
            />
            {slotsLoading ? (
              <p className="text-xs text-slate-500">Looking for open times…</p>
            ) : slots.length === 0 ? (
              <p className="text-xs text-slate-500">Nothing open on this date. Try another day.</p>
            ) : (
              <ul className="flex flex-wrap gap-2" aria-label="Open times">
                {slots.map((slot) => (
                  <li key={slot.start}>
                    <button
                      type="button"
                      data-testid="follow-up-slot-option"
                      disabled={disabled || moveMutation.isPending}
                      aria-pressed={slot.start === proposal.proposedStart}
                      onClick={() =>
                        moveMutation.mutate({ startTime: slot.start, endTime: slot.end })
                      }
                      className="rounded-full border border-slate-200 px-3 py-1 text-xs font-semibold text-slate-700 hover:border-sky-300 hover:bg-sky-50 aria-pressed:border-sky-400 aria-pressed:bg-sky-50 disabled:opacity-50"
                    >
                      {formatClockShort(slot.start)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-rose-700">
          {error}
        </p>
      )}

      <div className="border-t border-slate-100 pt-3">
        <label className="flex items-start gap-2 text-sm font-medium text-slate-800">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 rounded border-slate-300"
            checked={acknowledged}
            disabled={disabled || noSlot}
            onChange={(e) => setAcknowledged(e.target.checked)}
          />
          Book this follow-up and tell the patient
        </label>
        {noSlot && (
          <p className="mt-1 text-xs text-slate-500">
            Pick a time above before this can be booked, or remove the follow-up.
          </p>
        )}
      </div>
    </section>
  )
}

/** The payload for "Approve & send", or why it cannot be sent yet. */
export function followUpApproval(
  selection: FollowUpSelection | null
):
  | { ok: true; followUpConfirmation?: { proposalId: string; acknowledged: true } }
  | { ok: false; reason: string } {
  if (!selection) return { ok: true }
  if (!selection.acknowledged) {
    return { ok: false, reason: 'Confirm or remove the follow-up before approving' }
  }
  return {
    ok: true,
    followUpConfirmation: { proposalId: selection.proposalId, acknowledged: true },
  }
}
