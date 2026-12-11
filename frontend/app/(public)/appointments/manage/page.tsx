'use client'

/**
 * F2: the patient's cancel / rebook link: /appointments/manage?t=<token>.
 *
 * The link is a shortcut, never a bypass. The patient signs in as the
 * appointment's own patient, the token is checked server-side, and they land
 * on the appointment page they already have, with its existing cancel and
 * reschedule controls. No new self-service surface is invented here.
 */
import * as React from 'react'
import { Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import api from '@/lib/api'
import { useAuth } from '@/contexts/AuthContext'
import { apiErrorOf } from '@/lib/apiError'
import { LoadingSkeleton } from '@/components/ui-system'

function AppointmentLink() {
  const router = useRouter()
  const search = useSearchParams()
  const { user, isLoading } = useAuth()
  const token = search.get('t') ?? ''
  const [error, setError] = React.useState<string | null>(null)
  const ran = React.useRef(false)

  React.useEffect(() => {
    if (isLoading || ran.current) return
    const here = `/appointments/manage?t=${encodeURIComponent(token)}`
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
      .post<{ data: { appointmentId: string } }>('/appointment-links/open', { token })
      .then(({ data }) => router.replace(`/account/appointments/${data.data.appointmentId}`))
      .catch((err) =>
        setError(
          apiErrorOf(err).status === 404
            ? 'This link has expired or belongs to another account. Call the clinic to change your appointment.'
            : apiErrorOf(err).message
        )
      )
  }, [isLoading, user, token, router])

  if (error) {
    return (
      <div className="mx-auto max-w-md px-4 py-16 text-center" role="alert">
        <h1 className="text-lg font-semibold text-slate-900">Your appointment</h1>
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

export default function AppointmentLinkPage() {
  return (
    <Suspense fallback={null}>
      <AppointmentLink />
    </Suspense>
  )
}
