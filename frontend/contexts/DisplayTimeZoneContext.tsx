'use client'

/**
 * F20: which zone every staff screen prints its times in.
 *
 * The problem, as Khush found it: `getDisplayTimeZone()` read
 * NEXT_PUBLIC_DISPLAY_TIMEZONE and, unset (which it is), fell back to the
 * zone of the laptop reading the page. So a clinic's own schedule was printed
 * in the reader's zone with nothing saying so, and the only hint anywhere was
 * the booking modal's "(your time)".
 *
 * Now: the clinic's own zone is the default, the viewer may switch to another
 * for their own reading, and every screen says which zone it is showing.
 *
 * Three things here are deliberate and worth knowing before changing them.
 *
 * 1. The active zone is module-level state in lib/timezone, not a value read
 *    through this context. 33 files make about 55 calls into those
 *    formatters; turning each into a hook would be a far bigger change than
 *    the feature asks for, and every one of them would have to be found.
 *
 * 2. Because those call sites do not subscribe to anything, a zone change
 *    cannot re-render them by itself: `children` is the same element whatever
 *    this provider's state does, so React bails out of the subtree. The zone
 *    is therefore also used as a `key` by the dashboard layout, which
 *    remounts the page under the header when the choice changes. That costs
 *    the open page its local state, which is why the control is a deliberate
 *    switch in the header and not something a stray click can nudge.
 *
 * 3. The zone is applied after mount, never during the first render. The
 *    server cannot hold a per-viewer zone in a module (concurrent requests
 *    would print one clinic's times in another's), so the server renders with
 *    the env-or-system zone; matching that on the first client render is what
 *    keeps hydration consistent.
 *
 * The viewer's own choice is kept in a cookie rather than localStorage so the
 * server and the client agree about it if a screen is ever rendered server
 * side.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useAuth } from '@/contexts/AuthContext'
import { displayTimeZoneLabel, setActiveDisplayTimeZone, systemTimeZone } from '@/lib/timezone'

const COOKIE_NAME = 'mf_display_tz'
const COOKIE_MAX_AGE_DAYS = 365

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const match = document.cookie.split('; ').find((row) => row.startsWith(`${name}=`))
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null
}

function writeCookie(name: string, value: string | null) {
  if (typeof document === 'undefined') return
  const base = `${name}=${value ? encodeURIComponent(value) : ''}; path=/; samesite=lax`
  document.cookie = value
    ? `${base}; max-age=${COOKIE_MAX_AGE_DAYS * 24 * 60 * 60}`
    : `${base}; max-age=0`
}

interface DisplayTimeZoneValue {
  /** The zone times are being printed in right now. */
  timeZone: string
  /** The clinic's own zone, which is the default. Null when the clinic has not set one. */
  clinicTimeZone: string | null
  /** True while the viewer is reading in a zone other than the clinic's. */
  isOverridden: boolean
  /** Switch zone, or pass null to go back to the clinic's. */
  setTimeZone: (tz: string | null) => void
  /** "Central Standard Time", for a label near the top of a screen. */
  label: string
}

const DisplayTimeZoneContext = createContext<DisplayTimeZoneValue | null>(null)

export function DisplayTimeZoneProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  // The clinic's chosen zone, else its launch location's, else nothing: a
  // clinic that has set neither keeps exactly the behaviour it had.
  const clinicTimeZone = user?.clinic?.timezone ?? user?.clinic?.locations?.[0]?.timezone ?? null

  const [override, setOverride] = useState<string | null>(null)
  const [mounted, setMounted] = useState(false)

  useEffect(() => {
    setOverride(readCookie(COOKIE_NAME))
    setMounted(true)
  }, [])

  const effective = override ?? clinicTimeZone

  // Applied during render, deliberately, and only once `mounted` is true.
  //
  // An effect would be the tidier choice but it is wrong here: the dashboard
  // layout keys its content on the zone, so the page remounts in the same
  // commit that this provider re-renders, and children render before a parent
  // effect runs. The page would then read the previous zone from the module
  // and, with nothing left to re-render it, keep printing times in it.
  //
  // `mounted` is false on the first client render, which is the one that has
  // to match the server's HTML, so hydration still sees identical output; by
  // the time this line does anything, hydration is done.
  if (mounted) setActiveDisplayTimeZone(effective)

  const setTimeZone = useCallback((tz: string | null) => {
    setOverride(tz)
    writeCookie(COOKIE_NAME, tz)
    setActiveDisplayTimeZone(tz)
  }, [])

  const value = useMemo<DisplayTimeZoneValue>(() => {
    const timeZone = (mounted ? effective : null) ?? systemTimeZone()
    return {
      timeZone,
      clinicTimeZone,
      isOverridden: !!override && override !== clinicTimeZone,
      setTimeZone,
      label: displayTimeZoneLabel(),
    }
    // `mounted` and `effective` are what move the zone; label is derived from
    // the module state those two set.
  }, [mounted, effective, clinicTimeZone, override, setTimeZone])

  return <DisplayTimeZoneContext.Provider value={value}>{children}</DisplayTimeZoneContext.Provider>
}

/**
 * The active display zone. Returns a usable value outside the provider too,
 * so a component shared with the patient portal (which has no clinic zone to
 * default to) does not have to care whether it is inside one.
 */
export function useDisplayTimeZone(): DisplayTimeZoneValue {
  const ctx = useContext(DisplayTimeZoneContext)
  return (
    ctx ?? {
      timeZone: systemTimeZone(),
      clinicTimeZone: null,
      isOverridden: false,
      setTimeZone: () => {},
      label: displayTimeZoneLabel(),
    }
  )
}
