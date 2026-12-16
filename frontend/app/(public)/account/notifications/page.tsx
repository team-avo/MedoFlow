'use client'

/**
 * F11: the patient's own notifications.
 *
 * Staff have had the bell since CTO-30; patients had nowhere at all for a
 * message from the clinic to land, which is why F11's payment link needed a
 * surface inside the portal rather than only an SMS. One list, under the
 * account nav, deliberately not a bell in the public header: a patient reads
 * this when they come to deal with something, not while browsing a clinic site.
 *
 * Everything here is PHI-free by the same rule as the messages themselves: a
 * clinic, a time, a link. No amount, no service, no clinician.
 */
import * as React from 'react'
import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell } from 'lucide-react'
import {
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type AppNotification,
} from '@/lib/notificationsApi'
import { NOTIFICATIONS_QUERY_KEY } from '@/components/layout/NotificationBell'
import { formatDateTime } from '@/lib/timezone'
import { apiErrorOf } from '@/lib/apiError'
import {
  AppButton,
  AppCard,
  AppCardContent,
  AppEmptyState,
  AppErrorState,
} from '@/components/ui-system'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

const PAGE_SIZE = 50

export default function PatientNotificationsPage() {
  const queryClient = useQueryClient()

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [...NOTIFICATIONS_QUERY_KEY, PAGE_SIZE],
    queryFn: () => getNotifications(PAGE_SIZE),
  })

  const refresh = () => void queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY })

  const markOne = useMutation({
    mutationFn: (id: string) => markNotificationRead(id),
    onSuccess: refresh,
  })
  const markAll = useMutation({
    mutationFn: () => markAllNotificationsRead(),
    onSuccess: refresh,
  })

  const items: AppNotification[] = data?.notifications ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Notifications</h1>
          <p className="mt-1 text-sm text-slate-600">
            Messages from your clinic about your appointments.
          </p>
        </div>
        {(data?.unread ?? 0) > 0 && (
          <AppButton variant="ghost" onClick={() => markAll.mutate()} disabled={markAll.isPending}>
            Mark all as read
          </AppButton>
        )}
      </div>

      {isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      ) : error ? (
        <AppErrorState description={apiErrorOf(error).message} onRetry={() => void refetch()} />
      ) : items.length === 0 ? (
        <AppEmptyState
          title="Nothing to read"
          description="When your clinic sends you something about an appointment, it will appear here."
        />
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const unread = item.readAt === null
            const body = (
              <div className="flex items-start gap-3">
                <span
                  className={cn(
                    'mt-0.5 rounded-full p-2',
                    unread ? 'bg-primary-50 text-primary-700' : 'bg-slate-100 text-slate-400'
                  )}
                  aria-hidden
                >
                  <Bell className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p
                    className={cn(
                      'text-sm',
                      unread ? 'font-semibold text-slate-900' : 'text-slate-700'
                    )}
                  >
                    {item.title}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {formatDateTime(item.createdAt)}
                    {unread && <span className="ml-2 font-semibold text-primary-700">New</span>}
                  </p>
                </div>
              </div>
            )
            return (
              <li key={item.id}>
                <AppCard className={cn(unread && 'border-primary-100')}>
                  <AppCardContent className="py-4">
                    {item.link ? (
                      <Link
                        href={item.link}
                        className="block rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
                        // Reading it is what marks it read: the patient has
                        // seen it, and the row should not keep shouting.
                        onClick={() => {
                          if (unread) markOne.mutate(item.id)
                        }}
                      >
                        {body}
                      </Link>
                    ) : (
                      body
                    )}
                  </AppCardContent>
                </AppCard>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
