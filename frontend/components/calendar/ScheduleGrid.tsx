'use client'

import React from 'react'
import { cn } from '@/lib/utils'
import {
  formatClockShort,
  formatDateKey,
  formatShortDateTime,
  formatTimeRange,
  isTodayKey,
} from '@/lib/timezone'
import { getTimeSlots, getAppointmentPosition, layoutOverlaps } from '@/lib/calendarUtils'
import { calendarProviderLabel, type CalendarAppointment } from '@/lib/calendarApi'

/**
 * Row height for one 30-minute slot.
 *
 * 56 rather than 48 because at 48 a 30-minute block was 40px tall, and `p-2`
 * left 24px for three lines of text -- so the clinician's name, the third line,
 * was clipped out of existence by the block's own `overflow-hidden`. At 56 the
 * content box is 32px, which fits the patient and the clinician; see `compact`
 * below for the line that gives way instead.
 */
export const SLOT_HEIGHT_PX = 56

export const STATUS_COLORS: Record<string, string> = {
  CONFIRMED: 'border-l-4 border-l-blue-500 bg-blue-50/50',
  COMPLETED: 'border-l-4 border-l-emerald-500 bg-emerald-50/50',
  CANCELLED: 'opacity-50 grayscale bg-slate-100',
  PENDING_PROVIDER_APPROVAL: 'border-l-4 border-l-purple-500 bg-purple-50/50',
  PENDING_PAYMENT: 'border-l-4 border-l-amber-500 bg-amber-50/50',
}

export const STATUS_LEGEND: Array<{ label: string; dotClass: string }> = [
  { label: 'Confirmed', dotClass: 'bg-blue-500' },
  { label: 'Completed', dotClass: 'bg-emerald-500' },
  { label: 'Pending', dotClass: 'bg-amber-500' },
  { label: 'Approval', dotClass: 'bg-purple-500' },
]

/** One day of the grid. The caller groups appointments, so the grid stays presentational. */
export interface ScheduleColumn {
  /**
   * The day this column is, as yyyy-MM-dd in the DISPLAY zone, and its React key.
   *
   * Deliberately the only representation of the day: when the header was
   * formatted from a separate `Date` it could disagree with the blocks beneath
   * it, which is how visits came to be drawn under the wrong heading. Header and
   * contents now both derive from this one key.
   */
  key: string
  appointments: CalendarAppointment[]
}

interface ScheduleGridProps {
  columns: ScheduleColumn[]
  onSelect?: (appointment: CalendarAppointment) => void
  /** Name the doctor on each block, for the all-doctors view. */
  showProvider?: boolean
  /** Column header format. The day view has room for more than "Mon 14". */
  headerFormat?: 'short' | 'long'
}

/**
 * The shared day/week schedule grid (F2).
 *
 * Appointments are NOT rendered into the slot cell they start in. They sit in
 * one absolutely-positioned overlay per day, which fixes two bugs the old
 * per-cell rendering had:
 *
 *  - only one appointment per slot was drawn (`dayApts.find(...)`), so a
 *    double-booked slot hid a real visit;
 *  - a visit that did not start exactly on a 30-minute boundary matched no
 *    cell at all (`top === rowIdx` compares a float), so a 09:15 appointment
 *    was invisible.
 *
 * `layoutOverlaps` assigns each visit a lane, so overlaps sit side by side.
 */
export function ScheduleGrid({
  columns,
  onSelect,
  showProvider = false,
  headerFormat = 'short',
}: ScheduleGridProps) {
  const timeSlots = getTimeSlots()
  const isWeek = columns.length > 1

  return (
    <div className={cn('bg-white', isWeek && 'min-w-[1000px]')}>
      <div
        className="grid"
        style={{
          gridTemplateColumns: `80px repeat(${columns.length}, minmax(120px, 1fr))`,
          gridTemplateRows: `60px repeat(${timeSlots.length}, ${SLOT_HEIGHT_PX}px)`,
        }}
      >
        {/* Header row: a spacer over the time gutter, then one cell per day.
            Every cell below is placed EXPLICITLY. The appointment overlay is
            an explicitly-placed item covering column 2.. for all the slot
            rows, and CSS grid reserves an explicitly-placed area whatever the
            DOM order, so any auto-placed cell was pushed past it, staggering
            the hour rail away from the blocks it labels. */}
        <div
          className="sticky left-0 z-30 border-b border-r border-slate-50 bg-white"
          style={{ gridColumn: 1, gridRow: 1 }}
        />
        {columns.map((col, colIdx) => (
          <div
            key={`head-${col.key}`}
            style={{ gridColumn: colIdx + 2, gridRow: 1 }}
            className={cn(
              'sticky top-0 z-20 flex flex-col items-center justify-center border-b border-slate-50 bg-white transition-colors',
              isTodayKey(col.key) &&
                'after:absolute after:bottom-0 after:left-0 after:right-0 after:h-1 after:bg-primary-600'
            )}
          >
            <span
              className={cn(
                'text-[10px] font-black uppercase tracking-[0.2em]',
                isTodayKey(col.key) ? 'text-primary-600' : 'text-slate-400'
              )}
            >
              {formatDateKey(col.key, { weekday: headerFormat === 'long' ? 'long' : 'short' })}
            </span>
            <span
              className={cn(
                'mt-0.5 text-xl font-black',
                isTodayKey(col.key) ? 'text-primary-600' : 'text-slate-900'
              )}
            >
              {formatDateKey(
                col.key,
                headerFormat === 'long' ? { month: 'short', day: 'numeric' } : { day: 'numeric' }
              )}
            </span>
          </div>
        ))}

        {/* The time gutter and the empty slot cells behind the appointments. */}
        {timeSlots.map((slot, rowIdx) => (
          <React.Fragment key={`row-${rowIdx}`}>
            <div
              style={{ gridColumn: 1, gridRow: rowIdx + 2 }}
              className="sticky left-0 z-10 border-b border-r border-slate-50 bg-white py-1 pr-4 text-right"
            >
              {/* Only the top of each hour is labelled. The old grid labelled
                  every 30-minute row with 'h a', so the rail read
                  "6 AM, 6 AM, 7 AM, 7 AM, …". */}
              <span className="text-[10px] font-bold uppercase tracking-tighter text-slate-400">
                {slot.label}
              </span>
            </div>
            {columns.map((col, colIdx) => (
              <div
                key={`cell-${col.key}-${rowIdx}`}
                className={cn(
                  'border-b border-r border-slate-50',
                  isTodayKey(col.key) && 'bg-primary-50/10'
                )}
                style={{ gridColumn: colIdx + 2, gridRow: rowIdx + 2, minHeight: SLOT_HEIGHT_PX }}
              />
            ))}
          </React.Fragment>
        ))}

        {/* One overlay per day, spanning every slot row, holding that day's visits. */}
        {columns.map((col, colIdx) => (
          <div
            key={`overlay-${col.key}`}
            className="pointer-events-none relative overflow-hidden"
            style={{
              gridColumn: colIdx + 2,
              gridRow: `2 / span ${timeSlots.length}`,
            }}
          >
            {layoutOverlaps(col.appointments).map(({ item, lane, lanes }) => {
              const { top, height } = getAppointmentPosition(item.startTime, item.endTime)
              const statusColor = STATUS_COLORS[item.status] || 'bg-slate-50'
              const interactive = !!onSelect
              const providerLabel = calendarProviderLabel(item.provider)
              // A 30-minute block has 32px of content box, which fits two lines.
              // The service gives way rather than the clinician: "whose patient
              // is this" is the question a week of blocks has to answer, and the
              // service is still one hover or one click away.
              const compact = height <= 1

              return (
                <div
                  key={item.id}
                  role={interactive ? 'button' : undefined}
                  tabIndex={interactive ? 0 : undefined}
                  // The block itself shows a bare "4:30"; the column header and the
                  // hour rail supply the day and the half of the day. A screen reader
                  // has neither, so the label carries the date and the meridiem, and
                  // the clinician and service that a compact block may have dropped.
                  aria-label={`${item.patient.name} at ${formatShortDateTime(item.startTime)} · ${providerLabel} · ${item.service.name}`}
                  // Nothing a compact block leaves out is lost: hover recovers it.
                  title={`${item.patient.name} · ${item.service.name} · ${providerLabel} · ${formatTimeRange(item.startTime, item.endTime)}`}
                  className={cn(
                    'pointer-events-auto absolute z-10 overflow-hidden rounded-xl p-2 shadow-sm transition-colors hover:z-20 hover:shadow-md',
                    interactive && 'cursor-pointer',
                    statusColor
                  )}
                  style={{
                    top: `${top * SLOT_HEIGHT_PX + 4}px`,
                    height: `${Math.max(1, height) * SLOT_HEIGHT_PX - 8}px`,
                    // Lanes split the column so overlapping visits sit side by side.
                    left: `calc(${(lane / lanes) * 100}% + 4px)`,
                    width: `calc(${100 / lanes}% - 8px)`,
                  }}
                  onClick={interactive ? () => onSelect?.(item) : undefined}
                  onKeyDown={
                    interactive
                      ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            onSelect?.(item)
                          }
                        }
                      : undefined
                  }
                >
                  <div className="flex h-full flex-col">
                    <div className="flex items-center justify-between gap-1">
                      <p className="truncate text-xs font-black uppercase tracking-tight text-slate-900">
                        {item.patient.name}
                      </p>
                      <span className="rounded-md border border-slate-100 bg-white px-1 py-0.5 text-[9px] font-bold text-slate-400">
                        {formatClockShort(item.startTime)}
                      </span>
                    </div>
                    {!compact && (
                      <p className="mt-0.5 truncate text-[10px] font-bold text-slate-500">
                        {item.service.name}
                      </p>
                    )}
                    {showProvider && (
                      <p className="truncate text-[10px] font-semibold text-slate-400">
                        {providerLabel}
                      </p>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
