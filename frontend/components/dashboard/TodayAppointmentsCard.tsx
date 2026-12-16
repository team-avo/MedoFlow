'use client'

import * as React from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { CalendarCheck, Mic } from 'lucide-react'
import { getClinicAppointments } from '@/lib/patientApi'
import { useAuth } from '@/contexts/AuthContext'
import { canStartScribe } from '@/lib/consultationAccess'
import { providerLabel } from '@/lib/providerLabel'
import { addDaysToDateKey, dateKeyInZone, formatTime, startOfDayInZone } from '@/lib/timezone'
import { AppCard, AppCardContent, AppCardHeader, AppCardTitle } from '@/components/ui-system'
import { StatusBadge } from '@/components/common/StatusBadge'
import { FollowUpBadge } from '@/components/appointments/FollowUpBadge'
import { cn } from '@/lib/utils'

const ACTIVE = new Set(['CONFIRMED', 'PENDING_PAYMENT', 'PENDING_PROVIDER_APPROVAL'])

/**
 * Today, in the CLINIC's zone rather than the browser's.
 *
 * A card headed "Today's appointments" that fetched the viewer's today while
 * every other screen showed the clinic's day was the calendar's wrong-column bug
 * wearing a different hat.
 *
 * NOTE the end is inclusive-minus-a-millisecond, not the next midnight: unlike
 * the calendar endpoint, the clinic list endpoint filters `startTime` with
 * gte/lte rather than a half-open range, so a plain next-midnight would also
 * pull in a visit starting exactly at tomorrow 00:00.
 */
function todayWindow(todayKey: string) {
  const start = startOfDayInZone(todayKey)
  const end = new Date(startOfDayInZone(addDaysToDateKey(todayKey, 1)).getTime() - 1)
  return { start, end }
}

/** Where a scribe was started from; counted in usage analytics (CTO-39). */
export type ScribeOrigin = 'command_center' | 'appointments_list' | 'reminder'

/** The scribe entry point for a visit (CTO-30): straight into recording. */
export const scribeHref = (appointmentId: string, from: ScribeOrigin = 'command_center') =>
  `/dashboard/provider/appointments/${appointmentId}/consultation?autostart=1&from=${from}`

/**
 * Command Center: today's appointments (CTO-19), with a Start scribe action on
 * the owner-doctor's own visits (CTO-30).
 */
export function TodayAppointmentsCard({ className }: { className?: string }) {
  const { user } = useAuth()
  const providerId = user?.provider?.isActive ? user.provider.id : null
  const todayKey = dateKeyInZone()
  const { data, isLoading, isError } = useQuery({
    // todayKey in the key so the card re-fetches when the clinic day rolls over.
    queryKey: ['appointments', 'today', 'clinic', todayKey],
    queryFn: () => {
      const { start, end } = todayWindow(todayKey)
      return getClinicAppointments(start, end)
    },
    enabled: !!user?.clinicId,
    refetchInterval: 60_000,
  })
  const today = (data ?? [])
    .filter((a) => ACTIVE.has(a.status) || a.status === 'COMPLETED')
    .sort((a, b) => a.startTime.localeCompare(b.startTime))

  return (
    <AppCard className={className} data-testid="today-appointments">
      <AppCardHeader className="flex flex-row items-center justify-between pb-3">
        <AppCardTitle className="flex items-center gap-2 text-sm">
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-brand-soft">
            <CalendarCheck className="h-3.5 w-3.5 text-brand" />
          </span>
          Today&apos;s appointments
        </AppCardTitle>
        <Link
          href="/dashboard/appointments"
          className="text-xs font-semibold text-brand hover:underline"
        >
          All appointments
        </Link>
      </AppCardHeader>
      <AppCardContent>
        {isLoading ? (
          <p className="text-sm text-slate-500">Loading today&apos;s appointments…</p>
        ) : isError ? (
          <p className="text-sm text-slate-500">Today&apos;s appointments couldn&apos;t load.</p>
        ) : today.length === 0 ? (
          <p className="text-sm text-slate-500">
            No appointments today. Use{' '}
            <Link href="/dashboard/appointments?new=1" className="font-semibold text-brand">
              New appointment
            </Link>{' '}
            for a walk-in or phone booking.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {today.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <span className="w-16 shrink-0 text-sm font-semibold tabular-nums text-slate-900">
                  {formatTime(a.startTime)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 truncate text-sm font-medium text-slate-900">
                    {a.patient?.name ?? 'Patient'}
                    {/* F10. */}
                    <FollowUpBadge appointment={a} />
                  </p>
                  {/* F3.1: the clinician is always named, in the same words
                      the rest of the product uses, and is not reduced to grey
                      subtext that disappears when there is no provider. */}
                  <p className="truncate text-xs text-slate-500">{a.service?.name}</p>
                  <p className="truncate text-xs">
                    <span className="text-slate-400">Clinician</span>{' '}
                    <span className="font-semibold text-slate-700">
                      {providerLabel(a.provider)}
                    </span>
                  </p>
                </div>
                <StatusBadge variant="appointment" status={a.status} />
                {canStartScribe(a, providerId) && (
                  <Link
                    href={scribeHref(a.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground',
                      'hover:bg-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2'
                    )}
                  >
                    <Mic className="h-3.5 w-3.5" />
                    Start scribe
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
      </AppCardContent>
    </AppCard>
  )
}
