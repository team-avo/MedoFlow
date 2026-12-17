'use client'

/**
 * F11: the patient pays for a visit that is already booked.
 *
 * Inside the portal, so the existing sign-in gate and shell apply and no new
 * prefix is needed. It is where the payment link and the in-portal
 * notification both land, and the only place the amount is shown.
 *
 * The visit is confirmed whether or not they pay here. That is said on the
 * page, because a patient who cannot pay today must not read this as a
 * cancellation notice.
 */
import React from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, CheckCircle2 } from 'lucide-react'
import { getAppointmentById } from '@/lib/patientApi'
import { AppButton, AppCard, AppCardContent, AppErrorState } from '@/components/ui-system'
import { Skeleton } from '@/components/ui/skeleton'
import { AppointmentPayment } from '@/components/booking/AppointmentPayment'
import { apiErrorOf } from '@/lib/apiError'

export default function PatientAppointmentPayPage() {
  const params = useParams()
  const id = params.id as string
  const router = useRouter()
  const [paid, setPaid] = React.useState(false)

  const {
    data: appointment,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['patient', 'appointment', id],
    queryFn: () => getAppointmentById(id),
    enabled: !!id,
  })

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  if (error || !appointment) {
    return (
      <AppErrorState
        description={
          error
            ? apiErrorOf(error).message
            : 'We could not find that appointment. Call the clinic if you need help.'
        }
        onRetry={() => void refetch()}
      />
    )
  }

  const alreadyPaid = paid || appointment.paymentStatus === 'PAID'

  return (
    <div className="space-y-6">
      <Link
        href={`/account/appointments/${id}`}
        className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="h-4 w-4" /> Back to this appointment
      </Link>

      <h1 className="text-2xl font-bold text-slate-900">Pay for your appointment</h1>

      {alreadyPaid ? (
        <AppCard>
          <AppCardContent className="flex flex-col items-start gap-3 py-8">
            <p className="flex items-center gap-2 text-base font-semibold text-emerald-700">
              <CheckCircle2 className="h-5 w-5" /> This appointment has been paid for.
            </p>
            <p className="text-sm text-slate-600">
              A receipt is in your billing history. There is nothing else to do before your visit.
            </p>
            <div className="flex gap-3">
              <AppButton onClick={() => router.push(`/account/appointments/${id}`)}>
                Back to this appointment
              </AppButton>
              <AppButton variant="ghost" onClick={() => router.push('/account/billing')}>
                View billing
              </AppButton>
            </div>
          </AppCardContent>
        </AppCard>
      ) : (
        <AppCard>
          <AppCardContent className="py-6">
            <AppointmentPayment
              appointmentId={id}
              variant="due"
              onPaid={() => setPaid(true)}
              // Nothing to cancel: the appointment stands either way, so
              // leaving the page is the way out.
              onCancelled={() => router.push(`/account/appointments/${id}`)}
              secondaryAction={{
                label: 'Back to this appointment',
                onClick: () => router.push(`/account/appointments/${id}`),
              }}
            />
          </AppCardContent>
        </AppCard>
      )}
    </div>
  )
}
