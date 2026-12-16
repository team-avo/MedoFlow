'use client'

import React, { useState } from 'react'

import Link from 'next/link'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/contexts/AuthContext'
import {
  getMyAppointments,
  getProviderAppointments,
  getClinicAppointments,
  type PatientAppointment,
  type ProviderAppointment,
} from '@/lib/patientApi'
import { formatDateTime } from '@/lib/timezone'
import {
  AppCard,
  AppCardHeader,
  AppCardTitle,
  AppCardContent,
  AppButton,
  AppPageHeader,
  AppEmptyState,
  AppErrorState,
  AppTable,
  KPIStatCard,
  DateRangeFilter,
  LoadingSkeleton,
} from '@/components/ui-system'
import type { DateRangeOption, DateRange } from '@/components/ui-system/DateRangeFilter'
import { PageContainer } from '@/components/layout'
import { StatusBadge } from '@/components/common/StatusBadge'
import { VisitMarkers } from '@/components/appointments/FollowUpBadge'
import { ClinicianPopover } from '@/components/appointments/ClinicianPopover'
import { PatientSummaryModal } from '@/components/patient/PatientSummaryModal'
import {
  CancelAppointmentDialog,
  type CancellableAppointment,
} from '@/components/appointments/CancelAppointmentDialog'
import { RecurringSeriesDialog } from '@/components/appointments/RecurringSeriesDialog'
import { NewAppointmentDialog } from '@/components/appointments/NewAppointmentDialog'
import { canBookAppointments } from '@/lib/staffBookingApi'
import { isCancellable } from '@/lib/cancellationPolicy'
import { scribeHref } from '@/components/dashboard/TodayAppointmentsCard'
import { canStartScribe, scribeBlockedReason } from '@/lib/consultationAccess'
import { useRouter, useSearchParams } from 'next/navigation'
import { CancelSeriesDialog } from '@/components/appointments/CancelSeriesDialog'
import { Calendar, User, Clock, CheckCircle2, AlertCircle, Repeat, Plus, Mic } from 'lucide-react'
import { cn } from '@/lib/utils'

export default function AppointmentsPage() {
  const { user } = useAuth()
  const isProvider = user?.role === 'PROVIDER'
  const isPatient = user?.role === 'PATIENT'
  const isStaffOrAdmin =
    user?.role === 'FRONT_DESK' || user?.role === 'SUPER_ADMIN' || user?.role === 'STAFF'

  // F1.2: front desk / admin book and cancel weekly recurring series.
  const canManageSeries = user?.role === 'FRONT_DESK' || user?.role === 'SUPER_ADMIN'
  // CTO-24: the owner, front desk and permitted custom roles book directly.
  const canBook = canBookAppointments(user)
  // The clinician's own provider (a provider, or the owner-doctor, CTO-14).
  const myProviderId = user?.provider?.isActive ? user.provider.id : null
  const router = useRouter()
  const searchParams = useSearchParams()
  const [newDialogOpen, setNewDialogOpen] = useState(false)
  React.useEffect(() => {
    // /dashboard/appointments?new=1 (from the Command Center) opens the dialog.
    if (canBook && searchParams?.get('new') === '1') {
      setNewDialogOpen(true)
      router.replace('/dashboard/appointments')
    }
  }, [canBook, searchParams, router])
  const queryClient = useQueryClient()
  const [seriesDialogOpen, setSeriesDialogOpen] = useState(false)
  const [cancelSeriesId, setCancelSeriesId] = useState<string | null>(null)
  // F12: which patient's summary modal is open, with the name to show in its
  // header while the summary loads.
  const [summaryTarget, setSummaryTarget] = useState<{
    patientId: string
    patientName: string
  } | null>(null)
  const [cancelTarget, setCancelTarget] = useState<
    (PatientAppointment | ProviderAppointment) | null
  >(null)
  const refreshAppointments = () =>
    void queryClient.invalidateQueries({ queryKey: ['appointments'] })

  const [dateRangeOption, setDateRangeOption] = useState<DateRangeOption>('ALL_TIME')
  const [dateRangeValues, setDateRangeValues] = useState<DateRange>({})

  const {
    data: appointments = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['appointments', user?.role, dateRangeOption],
    queryFn: async () => {
      const { startDate, endDate } = dateRangeValues
      if (isPatient) return getMyAppointments(startDate, endDate)
      if (isProvider) return getProviderAppointments(startDate, endDate)
      if (isStaffOrAdmin) return getClinicAppointments(startDate, endDate)
      return [] as (PatientAppointment | ProviderAppointment)[]
    },
    enabled: isPatient || isProvider || (isStaffOrAdmin && !!user?.clinicId),
  })

  const subtitle = isPatient
    ? 'View and manage your upcoming visits and care history.'
    : 'Clinical schedule and appointment management console.'

  const totalCount = appointments.length
  const completedCount = appointments.filter((a) => a.status === 'COMPLETED').length
  const pendingCount = appointments.filter((a) => a.status.includes('PENDING')).length

  return (
    <PageContainer className="space-y-8">
      {/* Hero */}
      <div className="relative overflow-clip rounded-3xl border border-[#E5E7EB] bg-gradient-to-br from-[#1E3A5F] via-[#23436B] to-[#0F766E] text-white">
        <div className="relative flex flex-col gap-6 p-8 lg:flex-row lg:items-end lg:justify-between lg:p-10">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-white/80">
              <span className="h-1.5 w-1.5 rounded-full bg-[#14B8A6]" />
              Schedule
            </div>
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Appointments</h1>
            <p className="max-w-xl text-sm leading-relaxed text-white/70 sm:text-base">
              {subtitle}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {canBook && user?.clinicId && (
              <AppButton
                onClick={() => setNewDialogOpen(true)}
                className="rounded-full bg-white font-semibold text-[#1E3A5F] hover:bg-white/90"
              >
                <Plus className="mr-2 h-4 w-4" /> New appointment
              </AppButton>
            )}
            {canManageSeries && user?.clinicId && (
              <AppButton
                onClick={() => setSeriesDialogOpen(true)}
                className="rounded-full bg-white font-semibold text-[#1E3A5F] hover:bg-white/90"
              >
                <Repeat className="mr-2 h-4 w-4" /> New recurring series
              </AppButton>
            )}
            <DateRangeFilter
              value={dateRangeOption}
              onChange={(opt, range) => {
                setDateRangeOption(opt)
                setDateRangeValues(range)
              }}
            />
          </div>
        </div>
      </div>

      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <KPIStatCard
          label="Total Bookings"
          value={totalCount}
          icon={Calendar}
          iconClassName="text-[#6366F1] bg-[#EEF2FF]"
        />
        <KPIStatCard
          label="Completed Visits"
          value={completedCount}
          icon={CheckCircle2}
          iconClassName="text-[#0D9488] bg-[#F0FDFA]"
        />
        <KPIStatCard
          label="Pending Items"
          value={pendingCount}
          icon={AlertCircle}
          iconClassName="text-[#F59E0B] bg-[#FFFBEB]"
        />
      </div>

      <AppCard className="overflow-hidden border border-[#E5E7EB] bg-white shadow-none">
        <AppCardHeader className="flex flex-row items-center justify-between border-b border-[#E5E7EB] bg-gradient-to-r from-white via-[#F8FAFC] to-[#F0FDFA] py-5">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#1E3A5F] to-[#0F766E] text-white shadow-sm">
              <Calendar className="h-4 w-4" />
            </span>
            <div>
              <AppCardTitle className="text-base font-bold">Appointment Registry</AppCardTitle>
              <p className="text-xs font-medium text-slate-500">
                {totalCount === 0
                  ? 'No visits in range'
                  : `${totalCount} visit${totalCount > 1 ? 's' : ''} · ${completedCount} completed`}
              </p>
            </div>
          </div>
        </AppCardHeader>
        <AppCardContent className="p-0">
          {isLoading ? (
            <div className="p-6">
              <LoadingSkeleton variant="table" />
            </div>
          ) : error ? (
            <div className="p-12">
              <AppErrorState
                description="We couldn't load the appointment registry. Please try again."
                onRetry={() => void refetch()}
              />
            </div>
          ) : appointments.length === 0 ? (
            <div className="p-12">
              <AppEmptyState
                title="No appointments found"
                description={
                  isPatient
                    ? 'Book your first visit to get started.'
                    : 'The clinical schedule is currently empty.'
                }
                actionLabel={isPatient ? 'Book Appointment' : undefined}
                onAction={isPatient ? () => window.location.assign('/') : undefined}
              />
            </div>
          ) : (
            <AppTable
              mobileCardMode
              // F17: the row itself opens the visit, so the View details
              // column is gone. AppTable had onRowClick from the start and no
              // caller had ever used it; wiring it up is what turned up its
              // missing keyboard handling, which is fixed in AppTable itself.
              onRowClick={(apt) =>
                router.push(
                  isPatient
                    ? `/account/appointments/${apt.id}`
                    : `/dashboard/provider/appointments/${apt.id}`
                )
              }
              // Without this the row would answer to the name of everything
              // inside it. See AppTable's rowLabel.
              rowLabel={(apt) =>
                isPatient
                  ? `Open the visit on ${formatDateTime(apt.startTime)}`
                  : `Open ${(apt as ProviderAppointment).patient?.name ?? 'this patient'}'s visit on ${formatDateTime(apt.startTime)}`
              }
              columns={[
                {
                  key: 'patient',
                  header: isPatient ? 'Clinician' : 'Patient',
                  mobilePrimary: true,
                  render: (apt) => (
                    <div className="flex items-center gap-3">
                      <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-xs font-black text-slate-500">
                        {(isPatient
                          ? (apt as PatientAppointment).provider?.lastName
                          : (apt as ProviderAppointment).patient?.name)?.[0] ?? '?'}
                      </div>
                      <div className="min-w-0">
                        {/*
                          F17 + F12: the patient's name opens the summary
                          modal. It is a real <button>, which AppTable's
                          interactive-child guard excludes from the row click,
                          so clicking the name does not also navigate to the
                          visit.
                        */}
                        {isPatient ? (
                          <p className="truncate font-bold text-slate-900">
                            {`Dr. ${(apt as PatientAppointment).provider?.lastName ?? ''}`.trim()}
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setSummaryTarget({
                                patientId: (apt as ProviderAppointment).patientId,
                                patientName:
                                  (apt as ProviderAppointment).patient?.name ?? 'Unknown patient',
                              })
                            }
                            className="max-w-full truncate rounded font-bold text-slate-900 underline decoration-dotted underline-offset-4 hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          >
                            {(apt as ProviderAppointment).patient?.name ?? 'Unknown patient'}
                          </button>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <VisitMarkers appointment={apt} />
                          {apt.recurringSeriesId && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                              <Repeat className="h-3 w-3" aria-hidden="true" /> Weekly series
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  ),
                },
                {
                  key: 'when',
                  header: 'When',
                  render: (apt) => (
                    <div>
                      <p className="flex items-center gap-1 text-sm font-medium text-slate-700">
                        <Clock className="h-3 w-3 text-slate-400" aria-hidden="true" />
                        {formatDateTime(apt.startTime)}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500">{apt.service.name}</p>
                    </div>
                  ),
                },
                // The clinician, for everyone but a patient, whose own
                // clinician is already the first column.
                ...(isPatient
                  ? []
                  : [
                      {
                        key: 'clinician',
                        header: 'Clinician',
                        render: (apt: (typeof appointments)[number]) => {
                          const provider = (apt as ProviderAppointment).provider
                          if (!provider?.id) {
                            return <p className="text-sm text-slate-400">Unassigned</p>
                          }
                          return (
                            <ClinicianPopover
                              providerId={provider.id}
                              name={`Dr. ${provider.lastName}`}
                              canManage={user?.role === 'SUPER_ADMIN'}
                            />
                          )
                        },
                      },
                    ]),
                {
                  key: 'status',
                  header: 'Status',
                  render: (apt) =>
                    isCancellable(apt) ? (
                      // F17: the status is where a single visit gets
                      // cancelled. There was no way to cancel one appointment
                      // from this list at all before; only a whole weekly
                      // series. The dialog is the shared one, so the
                      // cancellation window and any fee are stated before
                      // anything happens.
                      <button
                        type="button"
                        onClick={() => setCancelTarget(apt)}
                        aria-label={`Status ${apt.status.toLowerCase().replace(/_/g, ' ')}. Cancel this appointment`}
                        className="group inline-flex items-center gap-1 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                      >
                        <StatusBadge status={apt.status} variant="appointment" />
                        <span className="text-[11px] font-bold text-slate-400 underline decoration-dotted underline-offset-2 group-hover:text-destructive">
                          Cancel
                        </span>
                      </button>
                    ) : (
                      <StatusBadge status={apt.status} variant="appointment" />
                    ),
                },
                {
                  key: 'actions',
                  header: '',
                  className: 'text-right',
                  render: (apt) => {
                    const scribeable = apt as ProviderAppointment
                    // This list spans any date range the user picks, so unlike the
                    // Command Center card it really can show a visit from last
                    // month. The affordance stays and is disabled with the reason,
                    // rather than vanishing -- same idiom as the visit page's
                    // "Consultation closed" hero button.
                    const canScribe = !isPatient && canStartScribe(scribeable, myProviderId)
                    const scribeBlocked = isPatient
                      ? null
                      : scribeBlockedReason(scribeable, myProviderId)
                    return (
                      <div className="flex justify-end gap-1 pr-4">
                        {/* CTO-30: straight into the scribe for the clinician's own visits. */}
                        {canScribe && (
                          <AppButton
                            size="sm"
                            className="rounded-full bg-brand font-bold text-brand-foreground hover:bg-brand-strong"
                            asChild
                          >
                            <Link href={scribeHref(apt.id, 'appointments_list')}>
                              <Mic className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                              Start scribe
                            </Link>
                          </AppButton>
                        )}
                        {!canScribe && scribeBlocked && (
                          // A plain disabled button, deliberately NOT asChild+Link:
                          // a disabled anchor is still clickable.
                          <AppButton
                            size="sm"
                            disabled
                            title={scribeBlocked}
                            className="rounded-full font-bold"
                          >
                            <Mic className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                            Start scribe
                          </AppButton>
                        )}
                        {canManageSeries &&
                          apt.recurringSeriesId &&
                          apt.status !== 'CANCELLED' &&
                          apt.status !== 'RESCHEDULED' && (
                            <AppButton
                              variant="ghost"
                              size="sm"
                              className="rounded-full font-bold text-destructive"
                              onClick={() => setCancelSeriesId(apt.recurringSeriesId ?? null)}
                            >
                              Cancel series
                            </AppButton>
                          )}
                      </div>
                    )
                  },
                },
              ]}
              data={[...appointments].sort(
                (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime()
              )}
              keyExtractor={(apt) => apt.id}
            />
          )}
        </AppCardContent>
      </AppCard>

      {canBook && user?.clinicId && (
        <NewAppointmentDialog
          open={newDialogOpen}
          onOpenChange={setNewDialogOpen}
          onBooked={refreshAppointments}
          defaultProviderId={user.provider?.isActive ? user.provider.id : null}
        />
      )}
      {canManageSeries && user?.clinicId && (
        <RecurringSeriesDialog
          clinicId={user.clinicId}
          open={seriesDialogOpen}
          onOpenChange={setSeriesDialogOpen}
          onChanged={refreshAppointments}
        />
      )}
      {summaryTarget && (
        <PatientSummaryModal
          patientId={summaryTarget.patientId}
          patientName={summaryTarget.patientName}
          open={!!summaryTarget}
          onOpenChange={(open) => {
            if (!open) setSummaryTarget(null)
          }}
        />
      )}

      {cancelTarget && (
        <CancelAppointmentDialog
          appointment={cancelTarget as CancellableAppointment}
          open={!!cancelTarget}
          onOpenChange={(o) => !o && setCancelTarget(null)}
          onCancelled={() => {
            setCancelTarget(null)
            refreshAppointments()
          }}
          forLabel={
            isPatient
              ? undefined
              : ((cancelTarget as ProviderAppointment).patient?.name ?? undefined)
          }
        />
      )}
      {cancelSeriesId && (
        <CancelSeriesDialog
          seriesId={cancelSeriesId}
          open={!!cancelSeriesId}
          onOpenChange={(o) => !o && setCancelSeriesId(null)}
          onCancelled={refreshAppointments}
        />
      )}
    </PageContainer>
  )
}
