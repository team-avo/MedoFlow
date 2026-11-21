'use client'

/**
 * CTO-37: connect or disconnect a doctor's own Google Calendar.
 *
 * One card, used from Settings → Integrations, the provider profile and (in a
 * compact form) the dashboard prompt. The privacy promise is on the card
 * itself, not only in the docs: a doctor should read what leaves MedoFlow
 * before they reach Google's consent screen, not after.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays } from 'lucide-react'
import {
  disconnectGoogleCalendar,
  getGoogleAuthUrl,
  getGoogleConnectionStatus,
  type GoogleCalendarConnectionStatus,
} from '@/lib/googleCalendarApi'
import { rememberGoogleReturn, type GoogleReturnPath } from '@/lib/googleCalendarReturn'
import { useAppToast } from '@/hooks/useAppToast'
import { clientLog } from '@/lib/clientLog'

export const GOOGLE_STATUS_QUERY_KEY = ['google-calendar-status'] as const

/** What we add to a doctor's calendar. Shown everywhere we offer to connect. */
export const CALENDAR_PRIVACY_NOTE =
  'We add times only to your Google Calendar, never patient names.'

type Badge = { label: string; className: string }

export function connectionBadge(status?: GoogleCalendarConnectionStatus): Badge {
  if (!status?.connected) {
    return { label: 'Not connected', className: 'bg-slate-100 text-slate-600' }
  }
  // A missing or past expiry means Google stopped trusting the stored grant.
  const expiry = status.tokenExpiry ? new Date(status.tokenExpiry).getTime() : 0
  if (status.needsReconnect || !expiry || expiry < Date.now()) {
    return { label: 'Needs attention', className: 'bg-amber-100 text-amber-800' }
  }
  return { label: 'Connected', className: 'bg-emerald-100 text-emerald-800' }
}

export function useGoogleCalendarStatus() {
  return useQuery({
    queryKey: GOOGLE_STATUS_QUERY_KEY,
    queryFn: getGoogleConnectionStatus,
  })
}

/** Starts a consent, remembering where to come back to. */
export function useConnectGoogleCalendar(returnTo: GoogleReturnPath) {
  const toast = useAppToast()
  return useMutation({
    mutationFn: async () => {
      rememberGoogleReturn(returnTo)
      window.location.href = await getGoogleAuthUrl()
    },
    onError: (err) => {
      clientLog.error('Google Calendar connect failed', err)
      toast.error('Could not reach Google just now. Please try again.')
    },
  })
}

export function GoogleCalendarConnectCard({
  id,
  returnTo = '/dashboard/settings/integrations',
}: {
  id?: string
  returnTo?: GoogleReturnPath
}) {
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { data: status, isLoading } = useGoogleCalendarStatus()
  const connect = useConnectGoogleCalendar(returnTo)
  const disconnect = useMutation({
    mutationFn: disconnectGoogleCalendar,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: GOOGLE_STATUS_QUERY_KEY })
      void queryClient.invalidateQueries({ queryKey: ['onboarding', 'status'] })
      toast.success('Google Calendar disconnected.')
    },
    onError: () => toast.error('Could not disconnect just now. Please try again.'),
  })

  const connected = !!status?.connected
  const badge = connectionBadge(status)
  const notConfigured = status?.configured === false

  return (
    <section
      id={id}
      className="rounded-2xl border border-slate-100 bg-white p-5 shadow-sm"
      aria-labelledby="google-calendar-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100">
            <CalendarDays className="h-4 w-4 text-slate-600" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 id="google-calendar-heading" className="text-sm font-semibold text-slate-900">
                Google Calendar
              </h2>
              {!isLoading && (
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-semibold ${badge.className}`}
                  data-testid="google-calendar-badge"
                >
                  {badge.label}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500" aria-live="polite">
              {isLoading
                ? 'Checking the connection...'
                : notConfigured
                  ? 'Google Calendar is not set up on this server yet.'
                  : badge.label === 'Needs attention'
                    ? 'Google needs you to approve access again.'
                    : connected
                      ? `Connected as ${status?.email ?? 'your Google account'}. Your visits show in your calendar, and times you are busy elsewhere stop being bookable.`
                      : 'Your visits will show in your own calendar, and times you are busy elsewhere will stop being bookable.'}
            </p>
            <p className="mt-1 text-xs text-slate-600">{CALENDAR_PRIVACY_NOTE}</p>
          </div>
        </div>
        {connected ? (
          <div className="flex items-center gap-2">
            {badge.label === 'Needs attention' && (
              <button
                type="button"
                onClick={() => connect.mutate()}
                disabled={connect.isPending}
                className="rounded-lg bg-brand px-3 py-1.5 text-sm font-semibold text-brand-foreground hover:bg-brand-strong disabled:opacity-50"
              >
                Reconnect Google Calendar
              </button>
            )}
            <button
              type="button"
              onClick={() => disconnect.mutate()}
              disabled={disconnect.isPending}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Disconnect
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => connect.mutate()}
            disabled={connect.isPending || isLoading || notConfigured}
            className="rounded-lg bg-brand px-3 py-1.5 text-sm font-semibold text-brand-foreground hover:bg-brand-strong disabled:opacity-50"
          >
            Connect Google Calendar
          </button>
        )}
      </div>
    </section>
  )
}
