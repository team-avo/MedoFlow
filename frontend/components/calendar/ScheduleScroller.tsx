'use client'

import React from 'react'
import { cn } from '@/lib/utils'
import { GRID_HEADER_PX, PX_PER_MINUTE, type ScheduleColumn } from './ScheduleGrid'
import { getAppointmentPosition, WORKING_START_HOUR } from '@/lib/calendarUtils'
import { isTodayKey, zonedParts } from '@/lib/timezone'

interface ScheduleScrollerProps {
  /** The same columns handed to ScheduleGrid; read only to find the first visit. */
  columns: ScheduleColumn[]
  className?: string
  /**
   * Viewport height. An inline style rather than an arbitrary Tailwind class,
   * because a value like `min(68vh,760px)` only reaches the stylesheet if the
   * scanner emits it, and a height that silently fails to apply would give
   * back the unbounded page this component exists to cap.
   */
  height?: string
  children: React.ReactNode
}

/**
 * Which minute of the day the pane should open on.
 *
 * The grid covers all twenty-four hours, so left alone it would open at
 * midnight and show nothing but empty rows. It opens instead on the earlier of
 * the working day and the first visit on screen, with a short lead-in, so an
 * early-morning visit is never the thing you have to go looking for. When the
 * period includes today, "now" counts as something worth being able to see.
 *
 * Exported for the test: this is a pure function of the columns and the clock.
 */
export function openAtMinutes(columns: ScheduleColumn[], now: Date = new Date()): number {
  const starts = columns.flatMap((col) =>
    col.appointments.map((a) => getAppointmentPosition(a.startTime, a.endTime).topMinutes)
  )
  const candidates = [WORKING_START_HOUR * 60, ...starts]
  if (columns.some((col) => isTodayKey(col.key, now))) {
    const { hour, minute } = zonedParts(now)
    candidates.push(hour * 60 + minute)
  }
  // Half an hour of lead-in, so the earliest thing is not flush with the top.
  return Math.max(0, Math.min(...candidates) - 30)
}

/**
 * The viewport a full-day grid lives in.
 *
 * A plain overflow div rather than the themed ScrollArea, because this needs
 * to set scrollTop on mount and Radix keeps its viewport element to itself.
 * It scrolls both ways, so the week's horizontal swipe still works.
 */
export function ScheduleScroller({ columns, className, height, children }: ScheduleScrollerProps) {
  const ref = React.useRef<HTMLDivElement>(null)
  const positionedFor = React.useRef<string | null>(null)

  // Position twice at most per day on screen: once on arrival, and once when
  // the visits turn up, since they are fetched and land a tick after mount --
  // key this on the day alone and the only run happens while the columns are
  // still empty, so "open on the first visit" never fires. Refetches of a day
  // that already had visits leave the token alone, so a poll cannot yank the
  // pane back from wherever the user has scrolled to.
  const anchor = columns.map((c) => c.key).join(',')
  const hasAppointments = columns.some((c) => c.appointments.length > 0)
  const token = `${anchor}|${hasAppointments}`

  React.useEffect(() => {
    const el = ref.current
    if (!el || positionedFor.current === token) return
    positionedFor.current = token
    el.scrollTop = GRID_HEADER_PX + openAtMinutes(columns) * PX_PER_MINUTE
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  return (
    <div
      ref={ref}
      style={height ? { height } : undefined}
      className={cn('overflow-auto overscroll-contain', className)}
    >
      {children}
    </div>
  )
}
