'use client'

/**
 * F1: on the patient's portal, a nudge while their clinic's onboarding form
 * is still to do. Says nothing when it's done, or when there is no form.
 */
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ClipboardList } from 'lucide-react'
import { getMyOnboarding } from '@/lib/formsApi'
import { AppCard, AppCardContent } from '@/components/ui-system'

export function OnboardingBanner() {
  const { data } = useQuery({
    queryKey: ['myOnboarding'],
    queryFn: () => getMyOnboarding(),
    retry: false,
  })
  if (!data || data.completed) return null
  return (
    <AppCard className="border-amber-200 bg-amber-50/60" data-testid="onboarding-banner">
      <AppCardContent className="flex flex-col gap-4 p-6 md:flex-row md:items-center md:justify-between">
        <div className="flex items-start gap-3">
          <ClipboardList className="mt-0.5 h-5 w-5 text-amber-700" aria-hidden />
          <div>
            <p className="text-sm font-semibold text-slate-900">Complete your registration form</p>
            <p className="mt-1 text-sm text-slate-600">
              {data.clinicName} asks every patient to fill it in once, before their first
              consultation. It takes a few minutes.
            </p>
          </div>
        </div>
        <Link
          href={`/account/onboarding?clinicId=${encodeURIComponent(data.clinicId)}`}
          className="inline-flex items-center gap-2 rounded-full bg-amber-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-amber-700"
        >
          Fill it in
          <ArrowRight className="h-4 w-4" />
        </Link>
      </AppCardContent>
    </AppCard>
  )
}
