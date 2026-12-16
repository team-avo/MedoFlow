'use client'

import * as React from 'react'
import type { TimeSlot } from '@/lib/types/booking'
import { formatSlotTime, zonedParts } from '@/lib/timezone'
import { cn } from '@/lib/utils'

/**
 * A day's open times, grouped so it can be scanned rather than read.
 *
 * It replaces three near-identical grids (New appointment, Recurring series,
 * Reschedule) that rendered every slot the server returned in one flat block,
 * with no grouping and no height cap. A provider on 30-minute steps across an
 * eight-hour shift is sixteen buttons; "any clinician" multiplies that by the
 * number of clinicians, because slots are per-provider and are not
 * de-duplicated by start time. The reported symptom was simply "cluttered".
 *
 * Two things here look like bugs and are not:
 *
 *  - **A band can hold another date's slots.** Grouping reads each slot's hour
 *    in the DISPLAY zone, so a New York 19:00 slot seen from India is 05:30 the
 *    next morning IST and files under Morning, carrying the "· Wed 17 Dec"
 *    suffix `formatSlotTime` adds. That is correct: the list is requested per
 *    clinic day, and a genuinely bookable evening slot must not be hidden from
 *    a remote viewer just because their calendar has turned over.
 *  - **Past times never appear.** They are dropped server-side, in
 *    `computeProviderDaySlots`, so there is no filtering here to find.
 */

/** Where the day is cut. Presentation only: this is not a booking rule. */
const AFTERNOON_START_HOUR = 12
const EVENING_START_HOUR = 17

export interface SlotBand {
  key: 'morning' | 'afternoon' | 'evening'
  label: string
  slots: TimeSlot[]
}

/**
 * Splits slots into parts of the day, in order, omitting empty bands.
 *
 * The hour is read with `zonedParts` (an `h23` hour in the display zone) and
 * never `Date.getHours()`, which would group by whatever zone the browser's
 * machine happens to sit in rather than the one the clinic is being viewed in.
 *
 * 17:00 rather than 18:00 is the evening boundary because in a clinic the 5pm
 * slot is the archetypal after-work appointment; cutting at 18:00 would file
 * the whole after-work run under "Afternoon", which is the one grouping a
 * receptionist would read as wrong.
 */
export function groupSlotsByPartOfDay(slots: TimeSlot[], tz?: string): SlotBand[] {
  const bands: SlotBand[] = [
    { key: 'morning', label: 'Morning', slots: [] },
    { key: 'afternoon', label: 'Afternoon', slots: [] },
    { key: 'evening', label: 'Evening', slots: [] },
  ]
  for (const slot of slots) {
    const { hour } = zonedParts(slot.start, tz)
    const band =
      hour >= EVENING_START_HOUR ? bands[2] : hour >= AFTERNOON_START_HOUR ? bands[1] : bands[0]
    band!.slots.push(slot)
  }
  // An empty band renders nothing: a bare heading over no buttons is noise,
  // and the whole point here is less of it.
  return bands.filter((band) => band.slots.length > 0)
}

/**
 * Tailwind's scanner only emits classes it can see as literal strings, so the
 * column counts are a lookup rather than `grid-cols-${columns}`. A class that
 * never reaches the stylesheet fails silently, which is how a layout quietly
 * loses its grid.
 */
const COLUMN_CLASS: Record<2 | 3 | 4, string> = {
  2: 'grid-cols-2',
  3: 'grid-cols-2 sm:grid-cols-3',
  4: 'grid-cols-3 sm:grid-cols-4',
}

export interface SlotPickerProps {
  /** Open slots, already filtered and sorted by the server. */
  slots: TimeSlot[]
  /**
   * The clinic day these were requested for (yyyy-MM-dd). Passed to
   * `formatSlotTime`, which appends the date only when a slot lands on another
   * one in the display zone.
   */
  date: string
  /** ISO start of the chosen slot, or null. */
  selectedStart?: string | null
  onSelect: (slot: TimeSlot) => void
  columns?: 2 | 3 | 4
  /**
   * A CSS length for the scroll cap, e.g. `min(40vh, 320px)`. Applied inline,
   * not as an arbitrary class, for the same reason as `COLUMN_CLASS`: a cap
   * that silently fails to apply hands back the unbounded list it exists to
   * prevent.
   */
  maxHeight?: string
  disabled?: boolean
  className?: string
  /**
   * Read the slots in this zone instead of the active display zone. Both the
   * banding and each button's label follow it, so a slot cannot be filed
   * under Afternoon while its label reads 9:00 PM.
   *
   * Only the New appointment dialog passes it, so a receptionist can read a
   * day in the patient's zone without moving every other screen. Left out,
   * the component behaves exactly as before.
   */
  timeZone?: string
}

export function SlotPicker({
  slots,
  date,
  selectedStart = null,
  onSelect,
  columns = 4,
  maxHeight,
  disabled,
  className,
  timeZone,
}: SlotPickerProps) {
  const bands = React.useMemo(() => groupSlotsByPartOfDay(slots, timeZone), [slots, timeZone])

  return (
    <div
      style={maxHeight ? { maxHeight } : undefined}
      className={cn('space-y-3', maxHeight && 'overflow-y-auto overscroll-contain pr-1', className)}
    >
      {bands.map((band) => (
        <div key={band.key} role="group" aria-label={band.label} className="space-y-1.5">
          {/*
            A sibling <p>, never a child of a button, and not a heading: three
            e2e specs find slots with `getByRole('button', { name: '10:00 AM',
            exact: true })`, so anything extra inside a button changes its
            accessible name and fails them. `aria-label` on the group carries
            the band to assistive tech instead, which also leaves the callers'
            own <legend>Time</legend> as the field's label and keeps axe's
            heading-order rule out of it.
          */}
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {band.label}
          </p>
          <div className={cn('grid gap-2', COLUMN_CLASS[columns])}>
            {band.slots.map((slot) => (
              <button
                // Two clinicians can offer the same start under "any
                // clinician", so the start alone is not unique.
                key={`${slot.providerId}-${slot.start}`}
                type="button"
                data-testid="slot-option"
                aria-pressed={selectedStart === slot.start}
                disabled={disabled}
                onClick={() => onSelect(slot)}
                className={cn(
                  'rounded-md border px-2 py-1.5 text-sm transition-colors disabled:opacity-50',
                  selectedStart === slot.start
                    ? 'border-brand bg-brand-soft text-brand-strong'
                    : 'border-border hover:bg-muted'
                )}
              >
                {formatSlotTime(slot.start, date, timeZone)}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
