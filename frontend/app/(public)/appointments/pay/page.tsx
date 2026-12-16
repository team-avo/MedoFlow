'use client'

/**
 * F11: the patient's payment link: /appointments/pay?t=<token>.
 *
 * Same shape as the cancel / rebook link next door, and the same rule: the
 * link is a shortcut, never a bypass. The patient signs in as the
 * appointment's own patient, the token is checked server-side against its
 * kind, and they land on the payment page for the visit they already have.
 *
 * The amount is only ever shown past this point, behind sign-in. It is
 * deliberately absent from the message that carried this link.
 */
import * as React from 'react'
import { Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import api from '@/lib/api'
import { useAuth } from '@/contexts/AuthContext'
import { apiErrorOf } from '@/lib/apiError'
import { LoadingSkeleton } from '@/components/ui-system'

function PaymentLink() {
  const router = useRouter()
  const search = useSearchParams()
  const { user, isLoading } = useAuth()
  const token = search.get('t') ?? ''
  const [error, setError] = React.useState<string | null>(null)
  const ran = React.useRef(false)

  React.useEffect(() => {
    if (isLoading || ran.current) return
    const here = `/appointments/pay?t=${encodeURIComponent(token)}`
    if (!user) {
      ran.current = true
      router.replace(`/?auth=login&returnUrl=${encodeURIComponent(here)}`)
      return
    }
    if (user.role !== 'PATIENT') {
      ran.current = true
      setError('This link is for the patient. Sign in with the patient account to use it.')
      return
    }
    ran.current = true
    api
      .post<{ data: { appointmentId: string } }>('/appointment-links/open', { token, kind: 'PAY' })
      .then(({ data }) => router.replace(`/account/appointments/${data.data.appointmentId}/pay`))
      .catch((err) =>
        setError(
          apiErrorOf(err).status === 404
            ? 'This payment link has expired or belongs to another account. Your appointment is still booked; call the clinic to pay.'
            : apiErrorOf(err).message
        )
      )
  }, [isLoading, user, token, router])

  if (error) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center" role="alert">
        <h1 className="text-lg font-semibold text-slate-900">Pay for your appointment</h1>
        <p className="mt-2 text-sm text-slate-600">{error}</p>
      </div>
    )
  }
  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <LoadingSkeleton variant="card" />
    </div>
  )
}

export default function PaymentLinkPage() {
  return (
    <Suspense fallback={null}>
      <PaymentLink />
    </Suspense>
  )
}
