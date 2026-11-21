'use client'

/**
 * CTO-37: where Google's consent screen sends the doctor back.
 *
 * This is a static segment beside CTO-40's dynamic [slug] route. A static
 * segment wins over a dynamic sibling in the App Router, so "google-calendar"
 * resolves here and never reaches the store-connection page, whose provider
 * map does not contain it.
 *
 * The code and state go to the API once and the address is replaced, so a
 * reload cannot replay a spent code. Where to go next comes from
 * sessionStorage, not from `state`: `state` is the backend's CSRF check and
 * must not double as a routing carrier.
 *
 * Returning from Google is a FULL page load, so the access token is restored
 * from the refresh cookie asynchronously. The exchange has to wait for that,
 * or it goes out unauthenticated and 401s on a connection that was fine.
 */
import { useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { AppButton } from '@/components/ui-system'
import { PageContainer } from '@/components/layout'
import { apiErrorOf } from '@/lib/apiError'
import { connectGoogleCalendar } from '@/lib/googleCalendarApi'
import { GOOGLE_STATUS_QUERY_KEY } from '@/components/calendar/GoogleCalendarConnectCard'
import { DEFAULT_GOOGLE_RETURN, takeGoogleReturn } from '@/lib/googleCalendarReturn'
import { useAppToast } from '@/hooks/useAppToast'
import { useAuth } from '@/contexts/AuthContext'

export default function GoogleCalendarCallbackPage() {
  const params = useSearchParams()
  const router = useRouter()
  const toast = useAppToast()
  const queryClient = useQueryClient()
  const { isLoading, isAuthenticated } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const ran = useRef(false)

  useEffect(() => {
    if (isLoading || ran.current) return
    ran.current = true

    const code = params.get('code')
    const state = params.get('state')
    const denied = params.get('error')
    const back = takeGoogleReturn() ?? DEFAULT_GOOGLE_RETURN

    // The doctor pressed Cancel, or Google refused (an unverified app only
    // allows its listed test users). Not an error state to sit in.
    if (denied || !code || !state) {
      toast.error('Google Calendar was not connected. You can connect it any time from Settings.')
      router.replace(back)
      return
    }

    if (!isAuthenticated) {
      // The session went while they were at Google: sign in, then retry.
      router.replace(`/login?returnUrl=${encodeURIComponent(back)}`)
      return
    }

    connectGoogleCalendar(code, state)
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: GOOGLE_STATUS_QUERY_KEY })
        // The owner's Quick setup step is derived from this.
        void queryClient.invalidateQueries({ queryKey: ['onboarding', 'status'] })
        toast.success('Google Calendar connected.')
        router.replace(back)
      })
      .catch((err) => setError(apiErrorOf(err).message))
  }, [params, router, toast, queryClient, isLoading, isAuthenticated])

  if (error) {
    return (
      <PageContainer>
        <div className="mx-auto max-w-md rounded-2xl border border-slate-100 bg-white p-6 text-center shadow-sm">
          <h1 className="text-base font-semibold text-slate-900">
            Google Calendar was not connected
          </h1>
          <p className="mt-2 text-sm text-slate-600">{error}</p>
          <AppButton className="mt-4" onClick={() => router.replace(DEFAULT_GOOGLE_RETURN)}>
            Back to Integrations
          </AppButton>
        </div>
      </PageContainer>
    )
  }

  return (
    <PageContainer>
      <div
        className="flex items-center justify-center gap-2 py-16 text-sm text-slate-600"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" />
        Finishing the Google Calendar connection...
      </div>
    </PageContainer>
  )
}
