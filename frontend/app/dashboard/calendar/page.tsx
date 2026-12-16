'use client'

import React, { useState, useMemo, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { useAuth } from '@/contexts/AuthContext'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  getCalendarAppointments,
  calendarProviderLabel,
  type CalendarAppointment,
} from '@/lib/calendarApi'
import { getStaffProviders, canBookAppointments } from '@/lib/staffBookingApi'
import {
  getWeekRange,
  getDayRange,
  formatWeekLabel,
  formatDayLabel,
  getWeekDateKeys,
} from '@/lib/calendarUtils'
import { addDaysToDateKey, dateKeyInZone } from '@/lib/timezone'
import { Card, CardContent, CardHeader } from '@/components/ui/Card'
import { PageContainer } from '@/components/layout'
import { AppButton } from '@/components/ui-system'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { AppointmentSheet } from '@/components/calendar/AppointmentSheet'
import {
  ScheduleGrid,
  STATUS_LEGEND,
  type ScheduleColumn,
} from '@/components/calendar/ScheduleGrid'
import { ScheduleScroller } from '@/components/calendar/ScheduleScroller'
import { format } from 'date-fns'
import { cn } from '@/lib/utils'
import { MedoflowLoader } from '@/components/common/MedoflowLoader'

type ViewMode = 'day' | 'week'

/** Every doctor in the clinic, rather than one. */
const ALL_PROVIDERS = 'all'

/**
 * The clinic calendar (F2).
 *
 * One route for every role. A doctor sees their own day or week; an admin or
 * front desk sees every doctor's, or filters to one. The API pins a doctor to
 * their own appointments regardless of what this page asks for, so the
 * selector is a convenience, never the access control.
 */
export default function CalendarPage() {
  const router = useRouter()
  const { user } = useAuth()

  const [view, setView] = useState<ViewMode>('week')
  // The anchor is a calendar date in the CLINIC's display zone, not an instant.
  // It used to be the browser's local midnight, which is what put visits in the
  // wrong column for any viewer outside the clinic's zone: the fetch window was
  // built from the browser's day while blocks were placed by their clock time in
  // the display zone.
  const [anchorKey, setAnchorKey] = useState(() => dateKeyInZone())
  const [selected, setSelected] = useState<CalendarAppointment | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [locationFilter, setLocationFilter] = useState<string>('all')
  const [providerFilter, setProviderFilter] = useState<string>(ALL_PROVIDERS)

  // The owner-doctor (SUPER_ADMIN with their own Provider row, CTO-14) treats
  // patients too, so they are both a clinician and an admin here.
  const isClinician = user?.role === 'PROVIDER' || !!user?.provider?.isActive
  const seesEveryDoctor = canBookAppointments(user)
  const mayOpen = isClinician || seesEveryDoctor

  const weekKeys = useMemo(() => getWeekDateKeys(anchorKey), [anchorKey])

  const { start, end } = useMemo(
    () => (view === 'week' ? getWeekRange(anchorKey) : getDayRange(anchorKey)),
    [view, anchorKey]
  )

  // Doctors for the selector; only fetched for the roles that may filter.
  const { data: providers = [] } = useQuery({
    queryKey: ['calendar-providers'],
    queryFn: getStaffProviders,
    enabled: mayOpen && seesEveryDoctor && !!user?.clinicId,
  })

  const {
    data: appointments = [],
    refetch,
    isLoading,
    isError,
    error,
  } = useQuery({
    // Keyed on the day rather than the two instants: it changes exactly when the
    // window does, and it is legible in devtools.
    queryKey: ['calendar', view, anchorKey, providerFilter],
    queryFn: () =>
      getCalendarAppointments({
        start,
        end,
        // A doctor never sends a providerId: the API resolves their own.
        providerId:
          seesEveryDoctor && providerFilter !== ALL_PROVIDERS ? providerFilter : undefined,
      }),
    enabled: mayOpen && !!user?.clinicId,
  })

  const locations = useMemo(() => {
    const seen = new Map<string, string>()
    appointments.forEach((a) => {
      if (a.location?.id) seen.set(a.location.id, a.location.name)
    })
    return Array.from(seen, ([id, name]) => ({ id, name }))
  }, [appointments])

  const visible = useMemo(
    () =>
      locationFilter === 'all'
        ? appointments
        : appointments.filter((a) => a.location?.id === locationFilter),
    [appointments, locationFilter]
  )

  const columns = useMemo<ScheduleColumn[]>(() => {
    if (view === 'day') {
      // The window is half-open on the server (startTime < end AND endTime >
      // start), so it also returns a visit that began on the previous clinic day
      // and ran past midnight. Such a visit belongs to that previous day, not to
      // this column, so it is dropped rather than clamped to the top row.
      return [
        {
          key: anchorKey,
          appointments: visible.filter((a) => dateKeyInZone(a.startTime) === anchorKey),
        },
      ]
    }
    const buckets = new Map<string, CalendarAppointment[]>(weekKeys.map((k) => [k, []]))
    visible.forEach((apt) => {
      // Bucketed by the visit's calendar date in the display zone, so a column
      // and the blocks inside it can never be computed from different clocks.
      buckets.get(dateKeyInZone(apt.startTime))?.push(apt)
    })
    return weekKeys.map((key) => ({ key, appointments: buckets.get(key) ?? [] }))
  }, [view, anchorKey, weekKeys, visible])

  const step = view === 'week' ? 7 : 1
  const goPrev = () => setAnchorKey((k) => addDaysToDateKey(k, -step))
  const goNext = () => setAnchorKey((k) => addDaysToDateKey(k, step))
  const goToday = () => setAnchorKey(dateKeyInZone())

  useEffect(() => {
    if (user && !mayOpen) router.replace('/dashboard')
  }, [user, mayOpen, router])

  if (!user) return null
  if (!mayOpen) return null

  // Showing every doctor's visits means each block must say whose it is.
  const showProvider = seesEveryDoctor && providerFilter === ALL_PROVIDERS

  return (
    <PageContainer className="space-y-8">
      <div className="relative overflow-clip rounded-3xl border border-[#E5E7EB] bg-gradient-to-br from-[#1E3A5F] via-[#23436B] to-[#1C8B81] text-white">
        <div className="relative flex flex-col gap-6 p-8 lg:flex-row lg:items-end lg:justify-between lg:p-10">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-white/80">
              <span className="h-1.5 w-1.5 rounded-full bg-[#14B8A6]" />
              {view === 'week' ? 'Weekly view' : 'Daily view'}
            </div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Calendar</h1>
            <p className="max-w-xl text-sm leading-relaxed text-white/70 sm:text-base">
              {seesEveryDoctor
                ? 'Every clinician’s schedule. Switch doctor or see them all, and click any block to drill in.'
                : 'Your consultation timeline and availability. Click any block to drill in.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/15 bg-white/10 p-3">
            {STATUS_LEGEND.map((s) => (
              <div
                key={s.label}
                className="flex items-center gap-1.5 text-[11px] font-semibold text-white/80"
              >
                <span className={cn('h-2 w-2 rounded-full', s.dotClass)} />
                {s.label}
              </div>
            ))}
          </div>
        </div>
      </div>

      <Card className="overflow-hidden rounded-3xl border-none shadow-xl">
        <CardHeader className="border-b border-slate-100 bg-white p-4 sm:p-6 lg:p-8">
          <div className="flex flex-col gap-4 sm:gap-6 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-3 sm:gap-6">
              {/* Day / Week switcher */}
              <div
                className="flex items-center rounded-xl bg-slate-100 p-1"
                role="group"
                aria-label="Calendar view"
              >
                {(['day', 'week'] as ViewMode[]).map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => setView(v)}
                    className={cn(
                      'rounded-lg px-3 py-1.5 text-xs font-black uppercase tracking-widest transition-colors',
                      view === v
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-500 hover:text-slate-700'
                    )}
                  >
                    {v === 'day' ? 'Day' : 'Week'}
                  </button>
                ))}
              </div>

              <div className="flex items-center rounded-xl bg-slate-100 p-1">
                <AppButton
                  variant="ghost"
                  size="icon"
                  aria-label={view === 'week' ? 'Previous week' : 'Previous day'}
                  onClick={goPrev}
                  className="h-8 w-8 rounded-lg hover:bg-white hover:shadow-sm"
                >
                  <ChevronLeft className="h-4 w-4" />
                </AppButton>
                <div className="min-w-[160px] px-4 text-center text-xs font-black uppercase tracking-widest text-slate-500">
                  {view === 'week'
                    ? formatWeekLabel(weekKeys[0]!, weekKeys[6]!)
                    : formatDayLabel(anchorKey)}
                </div>
                <AppButton
                  variant="ghost"
                  size="icon"
                  aria-label={view === 'week' ? 'Next week' : 'Next day'}
                  onClick={goNext}
                  className="h-8 w-8 rounded-lg hover:bg-white hover:shadow-sm"
                >
                  <ChevronRight className="h-4 w-4" />
                </AppButton>
              </div>
              <AppButton
                variant="outline"
                size="sm"
                className="rounded-full border-slate-200 text-xs font-bold"
                onClick={goToday}
              >
                Today
              </AppButton>
            </div>

            <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-4">
              {seesEveryDoctor && (
                <Select value={providerFilter} onValueChange={setProviderFilter}>
                  <SelectTrigger
                    aria-label="Doctor"
                    className="h-11 w-full rounded-xl border-slate-100 bg-slate-50 font-medium sm:w-[200px]"
                  >
                    <SelectValue placeholder="All doctors" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl border-slate-100">
                    <SelectItem value={ALL_PROVIDERS}>All doctors</SelectItem>
                    {providers.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {calendarProviderLabel(p)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {locations.length > 1 && (
                <Select value={locationFilter} onValueChange={setLocationFilter}>
                  <SelectTrigger
                    aria-label="Facility"
                    className="h-11 w-full rounded-xl border-slate-100 bg-slate-50 font-medium sm:w-[200px]"
                  >
                    <SelectValue placeholder="All facilities" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl border-slate-100">
                    <SelectItem value="all">All facilities</SelectItem>
                    {locations.map((loc) => (
                      <SelectItem key={loc.id} value={loc.id}>
                        {loc.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading && (
            <p className="flex items-center gap-2 border-b border-slate-100 px-4 py-2 text-xs font-medium text-slate-500">
              <MedoflowLoader size="sm" label="Loading appointments" />
              Loading appointments…
            </p>
          )}
          {isError && (
            <p
              role="alert"
              className="border-b border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700"
            >
              {error instanceof Error ? error.message : 'The calendar could not be loaded.'}
            </p>
          )}
          {view === 'week' && (
            <p className="flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2 text-[11.5px] font-medium text-slate-500 md:hidden">
              <ChevronLeft className="h-3 w-3" aria-hidden />
              Swipe to see the whole week
              <ChevronRight className="h-3 w-3" aria-hidden />
            </p>
          )}
          {/* A bounded viewport over a full-day grid. Before this the grid
              had no height cap, so the PAGE grew to the height of the whole
              schedule and the last visit of the day sat against the bottom of
              the card. */}
          <ScheduleScroller
            columns={columns}
            height="min(68vh, 760px)"
            className="w-full border-t border-slate-100"
          >
            <ScheduleGrid
              columns={columns}
              showProvider={showProvider}
              headerFormat={view === 'day' ? 'long' : 'short'}
              onSelect={(apt) => {
                setSelected(apt)
                setSheetOpen(true)
              }}
            />
          </ScheduleScroller>
        </CardContent>
      </Card>

      <AppointmentSheet
        appointment={selected}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        onSuccess={refetch}
        canManageSeries={user.role === 'FRONT_DESK' || user.role === 'SUPER_ADMIN'}
      />
    </PageContainer>
  )
}
