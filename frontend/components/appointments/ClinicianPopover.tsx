'use client'

/**
 * F17: the clinician's name in the appointments list opens their details.
 *
 * There is no clinician detail view anywhere in the app for a front-desk user
 * (/dashboard/providers/[id]/availability is owner-only), so this is the only
 * place that answers "who is Dr Patel, and where are they today" without
 * leaving the schedule. A popover rather than a page: the question is asked
 * while reading a row and answered without losing the row.
 *
 * It fetches on first open and caches per clinician, so a list of twenty
 * appointments with the same doctor costs one request, and none at all until
 * somebody asks.
 */

import React, { useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { Mail, MapPin, Clock, ChevronRight } from 'lucide-react'
import api from '@/lib/api'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { WEEKDAY_NAMES } from '@/components/availability/AvailabilityEditor'

interface ClinicianDetails {
  id: string
  firstName: string
  lastName: string
  isActive?: boolean
  user?: { id: string; name: string; email: string } | null
  disciplines?: { discipline: { id: string; name: string } }[]
  discipline?: { id: string; name: string } | null
  locationAssignments?: {
    id: string
    isPrimary: boolean
    location: { id: string; name: string; timezone: string }
  }[]
  providerAvailability?: { id: string; weekday: number; startTime: string; endTime: string }[]
}

const getClinician = async (providerId: string): Promise<ClinicianDetails> => {
  const { data } = await api.get<{ success: boolean; data: { provider: ClinicianDetails } }>(
    `/providers/${providerId}`
  )
  return data.data.provider
}

export function ClinicianPopover({
  providerId,
  name,
  canManage = false,
}: {
  providerId: string
  /** What the row already shows, so the trigger reads the same open or closed. */
  name: string
  /** Owners get a link through to the full hours screen. */
  canManage?: boolean
}) {
  const [open, setOpen] = useState(false)
  const { data, isLoading, isError } = useQuery({
    queryKey: ['clinician-card', providerId],
    queryFn: () => getClinician(providerId),
    enabled: open,
    staleTime: 5 * 60 * 1000,
  })

  const disciplines =
    data?.disciplines?.map((d) => d.discipline.name).filter(Boolean) ??
    (data?.discipline ? [data.discipline.name] : [])
  const primaryLocation =
    data?.locationAssignments?.find((a) => a.isPrimary)?.location ??
    data?.locationAssignments?.[0]?.location
  const todayWeekday = new Date().getDay()
  const todayHours = (data?.providerAvailability ?? []).filter((a) => a.weekday === todayWeekday)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="rounded text-left text-sm font-medium text-slate-700 underline decoration-dotted underline-offset-4 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          {name}
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={`About ${name}`}>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : isError || !data ? (
          <p role="alert" className="text-sm font-semibold text-danger">
            Those details could not be loaded.
          </p>
        ) : (
          <div className="space-y-3">
            <div>
              <p className="text-sm font-black">
                {data.firstName} {data.lastName}
              </p>
              <p className="text-xs text-muted-foreground">
                {disciplines.length ? disciplines.join(' · ') : 'Clinical staff'}
                {data.isActive === false ? ' · Deactivated' : ''}
              </p>
            </div>

            <dl className="space-y-1.5 text-xs text-slate-600">
              {data.user?.email && (
                <div className="flex items-center gap-2">
                  <dt className="sr-only">Email</dt>
                  <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  <dd className="truncate">{data.user.email}</dd>
                </div>
              )}
              {primaryLocation && (
                <div className="flex items-center gap-2">
                  <dt className="sr-only">Location</dt>
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                  <dd className="truncate">{primaryLocation.name}</dd>
                </div>
              )}
              <div className="flex items-center gap-2">
                <dt className="sr-only">Hours today</dt>
                <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                <dd>
                  {todayHours.length
                    ? `${WEEKDAY_NAMES[todayWeekday]}: ${todayHours
                        .map((h) => `${h.startTime} to ${h.endTime}`)
                        .join(', ')}`
                    : `Not working ${WEEKDAY_NAMES[todayWeekday]}`}
                </dd>
              </div>
            </dl>

            {canManage && (
              <Link
                href={`/dashboard/providers/${providerId}/availability`}
                className="inline-flex items-center gap-1 text-xs font-bold text-accent hover:text-accent/80"
              >
                Hours and services
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
