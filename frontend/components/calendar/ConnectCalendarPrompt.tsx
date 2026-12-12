'use client'

/**
 * CTO-37 AC1: the one-click Google Calendar step a doctor meets on their own
 * dashboard. Doctors are not tech-savvy, so the connection is offered at the
 * right moment instead of being left for them to find in Settings.
 *
 * Driven by state, not by detecting a first sign-in. It shows while the doctor
 * is not connected and has not snoozed it, so the first time that is true *is*
 * their first sign-in, and it stays correct if they sign in on a new device
 * later. (The only first-sign-in flag that exists, `hasSeenTour`, already
 * belongs to the product tour, and set-password does not even authenticate.)
 *
 * A section rather than a dialog: no focus trap, so it cannot fight the tour
 * overlay that auto-starts 1200 ms into the same screen.
 */
import { CalendarDays, X } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import api from '@/lib/api'
import { clientLog } from '@/lib/clientLog'
import {
  CALENDAR_PRIVACY_NOTE,
  useConnectGoogleCalendar,
  useGoogleCalendarStatus,
} from '@/components/calendar/GoogleCalendarConnectCard'

export const CALENDAR_PROMPT_PREF = 'googleCalendarPrompt'

/** Snooze for a week, and stop offering after this many dismissals. */
export const SNOOZE_DAYS = 7
export const MAX_DISMISSALS = 3

export interface CalendarPromptPref {
  snoozedUntil?: string
  dismissals?: number
}

export function readPromptPref(preferences: unknown): CalendarPromptPref {
  const prefs = (preferences ?? {}) as Record<string, unknown>
  const raw = prefs[CALENDAR_PROMPT_PREF]
  return raw && typeof raw === 'object' ? (raw as CalendarPromptPref) : {}
}

/**
 * Pure so the rule is testable: hidden while snoozed, and gone for good once
 * a doctor has said "not now" three times. That is a decision, not a nag to
 * keep repeating; Settings and Quick setup still offer it.
 */
export function shouldShowPrompt(pref: CalendarPromptPref, now: number = Date.now()): boolean {
  if ((pref.dismissals ?? 0) >= MAX_DISMISSALS) return false
  if (!pref.snoozedUntil) return true
  const until = new Date(pref.snoozedUntil).getTime()
  return !Number.isFinite(until) || until <= now
}

export function ConnectCalendarPrompt() {
  const { user, patchUser } = useAuth()
  const { data: status, isLoading } = useGoogleCalendarStatus()
  const connect = useConnectGoogleCalendar('/dashboard')

  const pref = readPromptPref(user?.preferences)

  // Only doctors: an owner gets the Quick setup row instead, so a doctor who
  // is also the owner is not asked twice.
  if (user?.role !== 'PROVIDER') return null
  if (isLoading || status?.connected || status?.configured === false) return null
  if (!shouldShowPrompt(pref)) return null

  const snooze = async () => {
    const next: CalendarPromptPref = {
      snoozedUntil: new Date(Date.now() + SNOOZE_DAYS * 24 * 3600_000).toISOString(),
      dismissals: (pref.dismissals ?? 0) + 1,
    }
    const preferences = {
      ...((user?.preferences ?? {}) as Record<string, unknown>),
      [CALENDAR_PROMPT_PREF]: next,
    }
    patchUser({ preferences })
    try {
      await api.patch('/auth/me', { preferences })
    } catch (err) {
      // Cosmetic: it stays hidden for this session either way.
      clientLog.warn('[ConnectCalendarPrompt] could not save the snooze', err)
    }
  }

  return (
    <section
      className="rounded-2xl border border-brand/20 bg-brand/5 p-4"
      aria-labelledby="connect-calendar-heading"
      data-tour-id="connect-calendar-prompt"
      data-testid="connect-calendar-prompt"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white">
            <CalendarDays className="h-4 w-4 text-brand" />
          </span>
          <div>
            <h2 id="connect-calendar-heading" className="text-sm font-semibold text-slate-900">
              Connect your Google Calendar
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Your MedoFlow visits will show in your own calendar, and times you are busy elsewhere
              will stop being offered to patients.
            </p>
            <p className="mt-1 text-xs text-slate-600">{CALENDAR_PRIVACY_NOTE}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => connect.mutate()}
            disabled={connect.isPending}
            className="rounded-lg bg-brand px-3 py-1.5 text-sm font-semibold text-brand-foreground hover:bg-brand-strong disabled:opacity-50"
          >
            Connect Google Calendar
          </button>
          <button
            type="button"
            onClick={() => void snooze()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            Not now
          </button>
        </div>
      </div>
    </section>
  )
}
