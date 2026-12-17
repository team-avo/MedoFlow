'use client'

/**
 * F12: one AI summary of a patient's history, with every appointment listed
 * and labelled under it.
 *
 * This is the user's replacement for F10's "click the follow-up badge to
 * reach the visit it came from": the modal opens from a button on every
 * appointment page and from the patient's name in the appointments list, and
 * the labelled list under the summary is the route to any visit.
 *
 * Three things it must not do, all of which are easy to get wrong:
 *
 *  - it must not present an empty box as a summary. A patient with no
 *    approved notes has no history to summarise, and a blank panel reads as
 *    "nothing is wrong with this person";
 *  - with no AI provider configured, which is the hosted app's state today,
 *    it must say so plainly and still show the appointments. An error screen
 *    would hide a list that is perfectly true;
 *  - it must say which visits the text covers. A rolling summary is a
 *    clinical artefact and the provenance is what makes it checkable.
 *
 * There is no patient-facing version. `GET /patients/:id/collective-summary`
 * requires an active provider row in the clinic, so a patient asking for
 * their own summary is refused by design (decision 6). A portal version
 * needs its own endpoint and its own judgement about showing a patient an
 * AI-written account of their own history; it is recorded as a known limit
 * rather than half-built here.
 */

import React from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, FileText, Sparkles } from 'lucide-react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { AppBadge } from '@/components/ui-system'
import { StatusBadge } from '@/components/common/StatusBadge'
import { VisitMarkers } from '@/components/appointments/FollowUpBadge'
import { getPatientCollectiveSummary, type PatientSummaryAppointment } from '@/lib/patientApi'
import { formatDate, formatDateTime } from '@/lib/timezone'

export interface PatientSummaryModalProps {
  patientId: string
  /** Shown while the summary loads, so the sheet has a title straight away. */
  patientName?: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function PatientSummaryModal({
  patientId,
  patientName,
  open,
  onOpenChange,
}: PatientSummaryModalProps) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['patient-collective-summary', patientId],
    queryFn: () => getPatientCollectiveSummary(patientId),
    enabled: open && !!patientId,
    staleTime: 60 * 1000,
  })

  const summary = data?.summary ?? null
  const appointments = data?.appointments ?? []
  const notConfigured = summary?.status === 'FAILED' && summary.errorMessage === 'ai_not_configured'

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{data?.patient.name ?? patientName ?? 'Patient summary'}</SheetTitle>
          <SheetDescription>
            A written history of this patient&apos;s approved visits, and every appointment on
            record.
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="mt-6 h-[calc(100vh-8rem)] pr-4">
          <div className="space-y-6">
            <section aria-labelledby="summary-heading" className="space-y-2">
              <h3
                id="summary-heading"
                className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-slate-500"
              >
                <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" />
                History
              </h3>

              {isLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-11/12" />
                  <Skeleton className="h-4 w-9/12" />
                </div>
              ) : isError ? (
                <p role="alert" className="text-sm font-semibold text-danger">
                  This summary could not be loaded. The visits below are unaffected.
                </p>
              ) : notConfigured ? (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                  Written summaries are not switched on for this clinic yet. The visits below are
                  the full record.
                </p>
              ) : summary?.summary ? (
                <>
                  {/* Paragraphs as written: the model is asked for prose. */}
                  <div className="space-y-3 text-sm leading-relaxed text-slate-700">
                    {summary.summary.split(/\n{2,}/).map((para, i) => (
                      <p key={i}>{para}</p>
                    ))}
                  </div>
                  <Provenance summary={summary} />
                </>
              ) : summary && summary.visitCount === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                  No approved notes yet, so there is nothing to summarise. Any booked visits are
                  listed below.
                </p>
              ) : summary?.status === 'FAILED' ? (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                  The summary could not be written last time. It is retried whenever a note is
                  approved. The visits below are unaffected.
                </p>
              ) : (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                  A summary has not been written yet. It is rebuilt whenever a note is approved.
                </p>
              )}
            </section>

            <section aria-labelledby="visits-heading" className="space-y-2">
              <h3
                id="visits-heading"
                className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-slate-500"
              >
                <CalendarClock className="h-4 w-4 text-slate-400" aria-hidden="true" />
                Appointments
              </h3>
              {isLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : appointments.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
                  No appointments on record.
                </p>
              ) : (
                <ul className="space-y-2">
                  {appointments.map((apt) => (
                    <VisitRow key={apt.id} appointment={apt} />
                  ))}
                </ul>
              )}
            </section>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}

/**
 * Which visits the text above was built from. Not decoration: it is what
 * makes a rolling summary checkable against its sources, and it is written
 * from the list that was actually sent to the model, in the same call.
 */
function Provenance({
  summary,
}: {
  summary: { visitCount: number; coveredFrom: string | null; coveredTo: string | null }
}) {
  const range =
    summary.coveredFrom && summary.coveredTo
      ? `, ${formatDate(summary.coveredFrom)} to ${formatDate(summary.coveredTo)}`
      : ''
  return (
    <p className="text-[11px] font-bold uppercase tracking-tight text-slate-400">
      Covering {summary.visitCount} approved visit{summary.visitCount === 1 ? '' : 's'}
      {range}
    </p>
  )
}

function VisitRow({ appointment }: { appointment: PatientSummaryAppointment }) {
  const href = `/dashboard/provider/appointments/${appointment.id}`

  return (
    <li className="rounded-xl border border-slate-100 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Link
            href={href}
            className="text-sm font-bold text-slate-900 underline decoration-dotted underline-offset-4 hover:text-accent"
          >
            {formatDateTime(appointment.startTime)}
          </Link>
          <p className="mt-0.5 truncate text-xs text-slate-500">
            {appointment.service?.name ?? 'Visit'}
            {appointment.provider ? ` · Dr. ${appointment.provider.lastName}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <VisitMarkers appointment={appointment} />
          <StatusBadge status={appointment.status} variant="appointment" />
          {appointment.hasApprovedNote && (
            <AppBadge variant="neutral" className="inline-flex items-center gap-1">
              <FileText className="h-3 w-3" aria-hidden="true" />
              Note
            </AppBadge>
          )}
        </div>
      </div>
    </li>
  )
}
