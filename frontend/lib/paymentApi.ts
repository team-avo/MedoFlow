import api from './api'

export interface PaymentResponse {
  id: string
  status: 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED'
  amount: string
}

export const getOrCreatePaymentIntent = async (
  appointmentId: string
): Promise<{
  payment: PaymentResponse | null
  clientSecret: string | null
  reused: boolean
}> => {
  const { data } = await api.post<{
    success: boolean
    data: {
      payment: PaymentResponse | null
      clientSecret: string | null
      reused: boolean
    }
  }>(`/payments/${appointmentId}/intent`)
  return data.data
}

export const confirmPayment = async (
  appointmentId: string
): Promise<{ payment: PaymentResponse }> => {
  const { data } = await api.post<{
    success: boolean
    data: { payment: PaymentResponse }
  }>(`/payments/${appointmentId}/confirm`)
  return { payment: data.data.payment }
}

export const demoConfirmPayment = async (
  appointmentId: string
): Promise<{ payment: PaymentResponse }> => {
  const { data } = await api.post<{
    success: boolean
    data: { payment: PaymentResponse }
  }>(`/payments/${appointmentId}/demo-confirm`)
  return { payment: data.data.payment }
}

export const failPayment = async (appointmentId: string): Promise<{ payment: PaymentResponse }> => {
  const { data } = await api.post<{
    success: boolean
    data: { payment: PaymentResponse }
  }>(`/payments/${appointmentId}/fail`)
  return { payment: data.data.payment }
}

/**
 * F11: Remind patient. Sends the payment link for a visit that has not been
 * paid for, and resurfaces the patient's in-portal notification.
 *
 * `link` comes back only when nothing could be sent, so a clinic with no SMS
 * or e-mail configured can still read it off the screen and hand it over.
 */
export interface PaymentReminderResult {
  channel: string
  sent: boolean
  expiresAt: string
  link?: string
}

export const remindToPay = async (appointmentId: string): Promise<PaymentReminderResult> => {
  const { data } = await api.post<{
    success: boolean
    data: PaymentReminderResult
  }>(`/appointments/${appointmentId}/remind`)
  return data.data
}

/**
 * F11: may staff offer "Remind patient" on this visit?
 *
 * The server refuses the same cases from `canTakePaymentNow`, so this exists
 * only to avoid showing a button that could only fail. It deliberately mirrors
 * the cheap half of that predicate: a clinic that takes payment before the
 * visit, something to pay, and not already paid.
 *
 * A follow-up booked from a consultation reads `paymentStatus: 'NONE'`, so the
 * unpaid test is `!== 'PAID'` and never `=== 'PENDING'`.
 */
export const canRemindToPay = (appointment: {
  status: string
  paymentStatus?: string
  priceAtBooking: string
  clinic?: { collectPaymentBeforeVisit?: boolean }
}): boolean => {
  if (appointment.clinic?.collectPaymentBeforeVisit !== true) return false
  if (appointment.paymentStatus === 'PAID') return false
  if (appointment.status === 'CANCELLED' || appointment.status === 'NO_SHOW') return false
  return Number(appointment.priceAtBooking) > 0
}
