'use client'

/**
 * F2: "View calendar" inside the scribe screen.
 *
 * Khush asked for this where the doctor already is: mid-consultation, the
 * question is "what does the rest of my day look like", and leaving the
 * review screen to answer it loses the draft in progress. So it is a
 * disclosure in the right rail, read-only — clicking a visit here would take
 * the doctor away from the note they are writing, which is the opposite of
 * what this is for.
 *
 * Reuses ScheduleGrid with no `onSelect`, which is what makes the blocks
 * non-interactive.
 */
import React from 'react'
import { useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'
import { CalendarDays, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react'
import Link from 'next/link'
import { getCalendarAppointments } from '@/lib/calendarApi'
import { getDayRange, getNextDay, getPrevDay, formatDayLabel } from '@/lib/calendarUtils'
import { ScheduleGrid } from './ScheduleGrid'
import { AppCard, AppCardContent } from '@/components/ui-system'

interface Props {
  /** Open on this date (the proposed follow-up, say). Defaults to today. */
  initialDate?: Date
}

export function DayPeekCard({ initialDate }: Props) {
  const [open, setOpen] = React.useState(false)
  const [date, setDate] = React.useState(() => initialDate ?? new Date())

  const range = React.useMemo(() => getDayRange(date), [date])
  const { data: appointments = [], isLoading } = useQuery({
    queryKey: ['calendar', 'peek', range.start.toISOString()],
    queryFn: () => getCalendarAppointments({ start: range.start, end: range.end }),
    enabled: open,
  })

  const columns = React.useMemo(
    () => [{ key: format(date, 'yyyy-MM-dd'), date, appointments }],
    [date, appointments]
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
                onClick={() => setDate((d) => getPrevDay(d))}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 hover:bg-slate-50"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-xs font-semibold text-slate-700">{formatDayLabel(date)}</span>
              <button
                type="button"
                aria-label="Next day"
                onClick={() => setDate((d) => getNextDay(d))}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 hover:bg-slate-50"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-80 overflow-auto rounded-xl border border-slate-200">
              {isLoading ? (
                <p className="p-4 text-xs text-slate-500">Loading your day…</p>
              ) : (
                <ScheduleGrid columns={columns} headerFormat="short" />
              )}
            </div>
          </>
        )}
      </AppCardContent>
    </AppCard>
  )
}
