'use client'

/**
 * F2: "View calendar" inside the scribe screen.
 *
 * Khush asked for this where the doctor already is: mid-consultation, the
 * question is "what does the rest of my day look like", and leaving the
 * review screen to answer it loses the draft in progress. So it is a
 * disclosure in the right rail, read-only; clicking a visit here would take
 * the doctor away from the note they are writing, which is the opposite of
 * what this is for.
 *
 * Reuses ScheduleGrid with no `onSelect`, which is what makes the blocks
 * non-interactive.
 */
import React from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react'
import Link from 'next/link'
import { getCalendarAppointments } from '@/lib/calendarApi'
import { getDayRange, formatDayLabel } from '@/lib/calendarUtils'
import { addDaysToDateKey, dateKeyInZone } from '@/lib/timezone'
import { ScheduleGrid } from './ScheduleGrid'
import { ScheduleScroller } from './ScheduleScroller'
import { AppCard, AppCardContent } from '@/components/ui-system'

interface Props {
  /** Open on this date (the proposed follow-up, say). Defaults to today. */
  initialDate?: Date | string
}

export function DayPeekCard({ initialDate }: Props) {
  const [open, setOpen] = React.useState(false)
  // A calendar date in the clinic's display zone, like the full calendar page.
  const [dayKey, setDayKey] = React.useState(() => dateKeyInZone(initialDate ?? new Date()))

  const range = React.useMemo(() => getDayRange(dayKey), [dayKey])
  const { data: appointments = [], isLoading } = useQuery({
    queryKey: ['calendar', 'peek', dayKey],
    queryFn: () => getCalendarAppointments({ start: range.start, end: range.end }),
    enabled: open,
  })

  const columns = React.useMemo(
    () => [
      {
        key: dayKey,
        // The half-open window also returns a visit that ran past midnight from
        // the previous clinic day; it belongs to that day, not this one.
        appointments: appointments.filter((a) => dateKeyInZone(a.startTime) === dayKey),
      },
    ],
    [dayKey, appointments]
  )

  return (
    <AppCard className="overflow-hidden rounded-3xl border-slate-200 bg-white">
      <AppCardContent className="space-y-3 p-5">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="inline-flex items-center gap-2 text-sm font-bold text-slate-900"
          >
            <CalendarDays className="h-4 w-4 text-sky-700" />
            View calendar
          </button>
          <Link
            href="/dashboard/calendar"
            className="inline-flex items-center gap-1 text-xs font-semibold text-sky-700 hover:text-sky-900"
          >
            Open full calendar
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>

        {open && (
          <>
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Previous day"
                onClick={() => setDayKey((k) => addDaysToDateKey(k, -1))}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 hover:bg-slate-50"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-xs font-semibold text-slate-700">{formatDayLabel(dayKey)}</span>
              <button
                type="button"
                aria-label="Next day"
                onClick={() => setDayKey((k) => addDaysToDateKey(k, 1))}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 hover:bg-slate-50"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            {isLoading ? (
              <div className="rounded-xl border border-slate-200">
                <p className="p-4 text-xs text-slate-500">Loading your day…</p>
              </div>
            ) : (
              // This 320px window now looks onto a full day rather than a
              // third of one, so without the shared opening position it would
              // land on midnight: five hours of empty rows above the first
              // visit, which is worse than what it replaced.
              <ScheduleScroller
                columns={columns}
                className="max-h-80 rounded-xl border border-slate-200"
              >
                <ScheduleGrid columns={columns} headerFormat="short" />
              </ScheduleScroller>
            )}
          </>
        )}
      </AppCardContent>
    </AppCard>
  )
}
