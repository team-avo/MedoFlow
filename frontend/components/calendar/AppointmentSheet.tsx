'use client'

import React, { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import { StatusBadge } from '@/components/common/StatusBadge'
import {
  contactLabel,
  getAppointmentById,
  type AppointmentStatus,
  type VisitType,
} from '@/lib/patientApi'
import { AppBadge } from '@/components/ui-system'
import { Repeat } from 'lucide-react'
import { VisitMarkers } from '@/components/appointments/FollowUpBadge'
import { cancellationTerms, describeCancellationPolicy } from '@/lib/cancellationPolicy'
import { CancelAppointmentDialog } from '@/components/appointments/CancelAppointmentDialog'
import { CancelSeriesDialog } from '@/components/appointments/CancelSeriesDialog'
import { RescheduleDialog, type ReschedulableAppointment } from './RescheduleDialog'
import { useAppToast } from '@/hooks/useAppToast'
import { formatDate, formatTime } from '@/lib/timezone'
import { providerLabel } from '@/lib/providerLabel'

/**
 * What the sheet needs, satisfied by both the appointment lists
 * (`ProviderAppointment`) and the leaner calendar payload
 * (`CalendarAppointment`), which carries no patient e-mail or price. Same
 * trick as `ReschedulableAppointment` below it in this folder: the sheet
 * fetches the full detail by id anyway, so it should not demand fields the
 * calendar has no reason to ship.
 */
export interface SheetAppointment extends ReschedulableAppointment {
  status: AppointmentStatus
  priceAtBooking?: string
  recurringSeriesId?: string | null
  /** F18/F10. */
  visitType?: VisitType
  followUpForId?: string | null
  service: { id: string; name: string }
  patient: { id: string; name: string; email?: string }
  /**
   * Optional so both callers still satisfy the type unchanged: the calendar
   * payload carries `provider`, the provider list leaves it off, and the detail
   * fetch below supplies it either way.
   */
  provider?: { id: string; firstName: string; lastName: string } | null
}

interface AppointmentSheetProps {
  appointment: SheetAppointment | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
  /** Front desk / admin may cancel a whole recurring series. */
  canManageSeries?: boolean
}

export function AppointmentSheet({
  appointment,
  open,
  onOpenChange,
  onSuccess,
  canManageSeries = false,
}: AppointmentSheetProps) {
  const toast = useAppToast()
  const [rescheduleOpen, setRescheduleOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [seriesOpen, setSeriesOpen] = useState(false)

  // The list view carries no policy fields; the detail does (F1.3).
  const { data: detail } = useQuery({
    queryKey: ['appointment-detail', appointment?.id],
    queryFn: () => getAppointmentById(appointment!.id),
    enabled: open && !!appointment?.id,
  })

  const isLive =
    !!appointment &&
    appointment.status !== 'CANCELLED' &&
    appointment.status !== 'RESCHEDULED' &&
    appointment.status !== 'COMPLETED' &&
    appointment.status !== 'NO_SHOW'
  const canReschedule = isLive
  const canCancel = isLive
  const seriesId = appointment?.recurringSeriesId ?? detail?.recurringSeriesId ?? null

  const handleRescheduleSuccess = () => {
    setRescheduleOpen(false)
    onSuccess()
    toast.success('Appointment rescheduled')
  }

  if (!appointment) return null

  const cancellable = {
    id: appointment.id,
    startTime: appointment.startTime,
    priceAtBooking: appointment.priceAtBooking,
    service: { ...appointment.service, ...(detail?.service ?? {}) },
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Appointment Details</SheetTitle>
          </SheetHeader>
          <div className="mt-6 space-y-4">
            <div>
              <p className="text-sm font-medium text-muted-foreground">Patient</p>
              <p className="mt-1 font-medium">{appointment.patient.name}</p>
              {contactLabel(appointment.patient.email) && (
                <p className="text-sm text-muted-foreground">
                  {contactLabel(appointment.patient.email)}
                </p>
              )}
            </div>
            <div>
              <p className="text-sm font-medium text-muted-foreground">Service</p>
              <p className="mt-1">{appointment.service.name}</p>
              {/* F18/F10: what kind of visit, and whether it came out of an
                  earlier one. The series note below was prose; both are
                  badges now, so the two facts read alike. */}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <VisitMarkers
                  appointment={{
                    visitType: appointment.visitType ?? detail?.visitType,
                    followUpForId: appointment.followUpForId ?? detail?.followUpForId,
                  }}
                />
                {seriesId && (
                  <AppBadge variant="neutral" className="inline-flex items-center gap-1">
                    <Repeat className="h-3 w-3" aria-hidden="true" />
                    Weekly series
                  </AppBadge>
                )}
              </div>
            </div>
            <div>
              {/* F3.1: the sheet named the patient, the service, the time and the
                  status, but never the clinician -- so clicking a block to find
                  out whose visit it was answered every question except that one. */}
              <p className="text-sm font-medium text-muted-foreground">Clinician</p>
              <p className="mt-1">{providerLabel(appointment.provider ?? detail?.provider)}</p>
            </div>
            <div>
              <p className="text-sm font-medium text-muted-foreground">Date & Time</p>
              <p className="mt-1">
                {formatDate(appointment.startTime)} · {formatTime(appointment.startTime)}
              </p>
            </div>
            <div>
              <p className="text-sm font-medium text-muted-foreground">Status</p>
              <StatusBadge status={appointment.status} variant="appointment" className="mt-1" />
            </div>
            {isLive && detail && (
              <p className="text-xs text-muted-foreground">
                {describeCancellationPolicy(cancellationTerms(detail.service, cancellable))}
              </p>
            )}
          </div>
          <SheetFooter className="mt-8 flex-wrap gap-2">
            {canReschedule && (
              <Button variant="outline" onClick={() => setRescheduleOpen(true)}>
                Reschedule
              </Button>
            )}
            {canCancel && (
              <Button variant="destructive" onClick={() => setCancelOpen(true)}>
                Cancel
              </Button>
            )}
            {canManageSeries && seriesId && (
              <Button variant="outline" onClick={() => setSeriesOpen(true)}>
                Cancel series
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {rescheduleOpen && (
        <RescheduleDialog
          appointment={appointment}
          open={rescheduleOpen}
          onOpenChange={setRescheduleOpen}
          onSuccess={handleRescheduleSuccess}
        />
      )}

      <CancelAppointmentDialog
        appointment={cancellable}
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        forLabel={appointment.patient.name}
        onCancelled={() => {
          onSuccess()
          onOpenChange(false)
        }}
      />

      {seriesId && (
        <CancelSeriesDialog
          seriesId={seriesId}
          open={seriesOpen}
          onOpenChange={setSeriesOpen}
          onCancelled={() => {
            onSuccess()
            onOpenChange(false)
          }}
        />
      )}
    </>
  )
}
