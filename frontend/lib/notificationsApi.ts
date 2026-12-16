/** The signed-in user's notifications (CTO-30). PHI-free: a time, a title, a link. */
import api from './api'

export interface AppNotification {
  id: string
  kind: string
  title: string
  link: string | null
  appointmentId: string | null
  startsAt: string | null
  readAt: string | null
  createdAt: string
}

/**
 * F11: `limit` lets the patient's list page ask for more than the bell's 20.
 * The bell passes nothing and is unchanged. Both share the ['notifications']
 * query-key family, so one invalidation refreshes whichever is on screen.
 */
export async function getNotifications(limit?: number): Promise<{
  notifications: AppNotification[]
  unread: number
}> {
  const { data } = await api.get<{ data: { notifications: AppNotification[]; unread: number } }>(
    '/notifications',
    { params: limit ? { limit } : undefined }
  )
  return data.data
}

export async function markNotificationRead(id: string): Promise<void> {
  await api.post(`/notifications/${id}/read`, {})
}

export async function markAllNotificationsRead(): Promise<void> {
  await api.post('/notifications/read-all', {})
}

/** Starting-soon reminders that are still ahead (or just started). */
export const startingSoon = (items: AppNotification[], now = Date.now()) =>
  items.filter(
    (n) =>
      n.kind === 'APPOINTMENT_STARTING' &&
      !!n.startsAt &&
      new Date(n.startsAt).getTime() > now - 15 * 60_000
  )
