'use client'

/**
 * F20: which zone this screen's times are in, and a way to read them in
 * another one.
 *
 * Khush's report was that the times on a staff screen were not the clinic's
 * times and nothing said so. Half the fix is the default (the clinic's own
 * zone); this is the other half: the zone is named in the header of every
 * dashboard screen, so nobody has to deduce it.
 *
 * Switching zone remounts the page below the header, which is why this is a
 * considered control in the header rather than a casual toggle. See
 * contexts/DisplayTimeZoneContext.
 */

import React from 'react'
import { Globe } from 'lucide-react'
import { useDisplayTimeZone } from '@/contexts/DisplayTimeZoneContext'
import { US_TIMEZONES } from '@/lib/constants/timezones'
import { displayTimeZoneAbbreviation, systemTimeZone } from '@/lib/timezone'

export function TimeZoneSwitcher({ className }: { className?: string }) {
  const { timeZone, clinicTimeZone, isOverridden, setTimeZone } = useDisplayTimeZone()
  const viewerZone = systemTimeZone()

  // The clinic's zone, the seven US zones, and the viewer's own if it is
  // none of those. A zone the clinic actually uses must be offerable even
  // when it is outside the list the rest of the product offers.
  const options = React.useMemo(() => {
    const seen = new Set<string>()
    const list: { value: string; label: string }[] = []
    const add = (value: string, label: string) => {
      if (!value || seen.has(value)) return
      seen.add(value)
      list.push({ value, label })
    }
    if (clinicTimeZone) add(clinicTimeZone, `Clinic time (${clinicTimeZone})`)
    for (const tz of US_TIMEZONES) add(tz.value, tz.label)
    add(viewerZone, `Your device (${viewerZone})`)
    return list
  }, [clinicTimeZone, viewerZone])

  const id = React.useId()

  return (
    <div className={className}>
      <label htmlFor={id} className="sr-only">
        Show times in
      </label>
      {/* Below lg the header has room for the bell and the avatar and little
          else, so the control collapses to the zone's name. The point of F20
          is that no screen prints a time without saying which zone it is in,
          and that has to hold on a phone too; what a narrow screen loses is
          the ability to switch, not the ability to know. */}
      <span
        title={`Times are shown in ${timeZone}`}
        className="rounded-full border border-slate-200 bg-white px-2 py-1 text-[10px] font-black uppercase tracking-wide text-slate-500 lg:hidden"
      >
        {displayTimeZoneAbbreviation()}
      </span>
      <div className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 lg:flex">
        <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
        <select
          id={id}
          value={timeZone}
          onChange={(e) => {
            const next = e.target.value
            // Picking the clinic's own zone clears the override rather than
            // pinning the same value, so a clinic that later changes its zone
            // moves this viewer with it.
            setTimeZone(next === clinicTimeZone ? null : next)
          }}
          className="cursor-pointer border-0 bg-transparent py-0 pl-0 pr-5 text-xs font-bold text-slate-600 outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span
          className={
            isOverridden
              ? 'rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-black uppercase text-amber-700'
              : 'text-[10px] font-black uppercase tracking-wide text-slate-400'
          }
        >
          {isOverridden ? 'Not clinic time' : displayTimeZoneAbbreviation()}
        </span>
      </div>
    </div>
  )
}
