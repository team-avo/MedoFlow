'use client'

import React from 'react'
import { cn } from '@/lib/utils'
import {
  formatClockShort,
  formatDateKey,
  formatShortDateTime,
  formatTimeRange,
  isTodayKey,
  zonedParts,
} from '@/lib/timezone'
import {
  getTimeSlots,
  getAppointmentPosition,
  layoutOverlaps,
  WORKING_END_HOUR,
  WORKING_START_HOUR,
} from '@/lib/calendarUtils'
import { calendarProviderLabel, type CalendarAppointment } from '@/lib/calendarApi'
import { FollowUpBadge, FOLLOW_UP_LABEL, isFollowUp } from '@/components/appointments/FollowUpBadge'

/**
 * Row height for one HOUR.
 *
 * 96 is not a free choice, it is the number that keeps a 30-minute block
 * exactly as readable as it was when the grid covered a third of the day:
 *
 *     30-min block = 96/2 - 4px gap = 44px;  minus p-1.5 (12px) = 32px of text
 *
 * which is the same 32px the previous geometry gave (56px per half hour, an
 * 8px gap and p-2). That 32px is load-bearing: at 24px the clinician's name,
 * the third line, was clipped out of existence by the block's own
 * overflow-hidden, which is the defect that raised the old constant from 48 to
 * 56. Covering twice the hours in a third more height comes from rows being
 * hourly, not from squeezing the text. Shrink this and the name goes first.
 */
export const ROW_HEIGHT_PX = 96

/** One minute of the day, in pixels. The grid's only unit conversion. */
export const PX_PER_MINUTE = ROW_HEIGHT_PX / 60

/** The column-header row, which sits above the first hour. */
export const GRID_HEADER_PX = 60

/** Vertical gap around a block, and the padding inside it. */
const BLOCK_GAP_PX = 4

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
/**
 * Minutes since midnight in the CLINIC's zone, ticking each minute.
 *
 * Null until after mount, deliberately: the server has no "now", so rendering
 * the line during hydration would mismatch. It is also why this cannot read
 * the browser's clock fields -- the line has to sit in the same zone as the
 * rows it crosses, or it points at the wrong hour for any viewer outside the
 * clinic's zone, which is the whole family of bugs this grid was rebuilt for.
 */
function useNowMinutes(): number | null {
  const [minutes, setMinutes] = React.useState<number | null>(null)
  React.useEffect(() => {
    const read = () => {
      const { hour, minute } = zonedParts(new Date())
      setMinutes(hour * 60 + minute)
    }
    read()
    const timer = setInterval(read, 60_000)
    return () => clearInterval(timer)
  }, [])
  return minutes
}

/** Outside the shaded "working day". Presentation only; see calendarUtils. */
const offHours = (hour: number) => hour < WORKING_START_HOUR || hour >= WORKING_END_HOUR

export function ScheduleGrid({
  columns,
  onSelect,
  showProvider = false,
  headerFormat = 'short',
}: ScheduleGridProps) {
  const timeSlots = getTimeSlots()
  const isWeek = columns.length > 1
  const nowMinutes = useNowMinutes()

  return (
    // 150px per day rather than 120: two visits at one time split the column
    // between them, and at 120 each lane had under 60px, which truncated
    // "Petunia" to "PETU" and a clinician to two letters.
    <div className={cn('bg-white', isWeek && 'min-w-[1120px]')}>
      <div
        className="grid"
        style={{
          gridTemplateColumns: `72px repeat(${columns.length}, minmax(150px, 1fr))`,
          gridTemplateRows: `${GRID_HEADER_PX}px repeat(${timeSlots.length}, ${ROW_HEIGHT_PX}px)`,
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
              className={cn(
                'sticky left-0 z-10 border-b border-r border-slate-50 bg-white py-1 pr-3 text-right',
                offHours(slot.hour) ? 'text-slate-300' : 'text-slate-400'
              )}
            >
              {/* One row is one hour now, so every row carries its label. */}
              <span className="text-[10px] font-bold uppercase tracking-tighter">{slot.label}</span>
            </div>
            {columns.map((col, colIdx) => (
              <div
                key={`cell-${col.key}-${rowIdx}`}
                className={cn(
                  'relative border-b border-r border-slate-50',
                  // Presentation only: a hint at where the working day is,
                  // never a rule. Visits outside it draw exactly as normal.
                  offHours(slot.hour) && 'bg-slate-50/70',
                  isTodayKey(col.key) && 'bg-primary-50/10'
                )}
                style={{ gridColumn: colIdx + 2, gridRow: rowIdx + 2, minHeight: ROW_HEIGHT_PX }}
              >
                {/* The half hour, as a hairline inside the row rather than a
                    row of its own: a reading aid that costs no height. */}
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-slate-100"
                />
              </div>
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
            {/* The current time, on today's column only. It lives INSIDE the
                overlay, never as a direct child of the grid: every grid child
                is placed explicitly, and an auto-placed one is pushed past the
                explicitly-placed overlay, which staggers the hour rail away
                from the blocks it labels. */}
            {isTodayKey(col.key) && nowMinutes !== null && (
              <div
                aria-hidden
                className="absolute inset-x-0 z-20 border-t-2 border-rose-500"
                style={{ top: `${nowMinutes * PX_PER_MINUTE}px` }}
              >
                <span className="absolute -left-1 -top-[5px] h-2 w-2 rounded-full bg-rose-500" />
              </div>
            )}
            {layoutOverlaps(col.appointments).map(({ item, lane, lanes }) => {
              const { topMinutes, durationMinutes } = getAppointmentPosition(
                item.startTime,
                item.endTime
              )
              const statusColor = STATUS_COLORS[item.status] || 'bg-slate-50'
              const interactive = !!onSelect
              const providerLabel = calendarProviderLabel(item.provider)
              // A 30-minute block has 32px of content box, which fits two lines.
              // The service gives way rather than the clinician: "whose patient
              // is this" is the question a week of blocks has to answer, and the
              // service is still one hover or one click away.
              const compact = durationMinutes <= 30
              // Two visits at one time halve the column, and the clock badge
              // was taking the half of THAT which the name needed: "Petunia"
              // came out as "P..". The badge goes instead. Nothing is lost
              // that the grid does not already say -- the row IS the time --
              // and the exact minute is still on the block's own tooltip, in
              // its aria-label, and in the sheet a click away.
              const narrow = lanes > 1
              const followUp = isFollowUp(item)

              return (
                <div
                  key={item.id}
                  role={interactive ? 'button' : undefined}
                  tabIndex={interactive ? 0 : undefined}
                  // The block itself shows a bare "4:30"; the column header and the
                  // hour rail supply the day and the half of the day. A screen reader
                  // has neither, so the label carries the date and the meridiem, and
                  // the clinician and service that a compact block may have dropped.
                  // F10: the marker on a block is an icon, because there is
                  // no room for a word. The word goes here and in the title
                  // instead, which is where everything a compact block drops
                  // is recovered.
                  aria-label={`${item.patient.name} at ${formatShortDateTime(item.startTime)} · ${providerLabel} · ${item.service.name}${followUp ? ` · ${FOLLOW_UP_LABEL}` : ''}`}
                  // Nothing a compact block leaves out is lost: hover recovers it.
                  title={`${item.patient.name} · ${item.service.name} · ${providerLabel} · ${formatTimeRange(item.startTime, item.endTime)}${followUp ? ` · ${FOLLOW_UP_LABEL}` : ''}`}
                  className={cn(
                    'pointer-events-auto absolute z-10 overflow-hidden rounded-xl p-1.5 shadow-sm transition-colors hover:z-20 hover:shadow-md',
                    interactive && 'cursor-pointer',
                    statusColor
                  )}
                  style={{
                    top: `${topMinutes * PX_PER_MINUTE + BLOCK_GAP_PX / 2}px`,
                    height: `${durationMinutes * PX_PER_MINUTE - BLOCK_GAP_PX}px`,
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
                      {followUp && <FollowUpBadge appointment={item} iconOnly />}
                      <p
                        className={cn(
                          'truncate font-black uppercase tracking-tight text-slate-900',
                          // A split lane is about 70px wide on a laptop, where
                          // 12px bold uppercase fits four characters. Ten beats
                          // four for telling two patients apart at a glance.
                          narrow ? 'text-[10px]' : 'text-xs'
                        )}
                      >
                        {item.patient.name}
                      </p>
                      {!narrow && (
                        <span className="shrink-0 rounded-md border border-slate-100 bg-white px-1 py-0.5 text-[9px] font-bold text-slate-400">
                          {formatClockShort(item.startTime)}
                        </span>
                      )}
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
