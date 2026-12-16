'use client'

/**
 * F1: the patient's own onboarding (registration) form for a clinic. Linked
 * from the portal banner and from sign-up on a clinic's site.
 */
import * as React from 'react'
import { Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import { getMyOnboarding } from '@/lib/formsApi'
import { useAuth } from '@/contexts/AuthContext'
import { apiErrorOf } from '@/lib/apiError'
import { DynamicFormRenderer } from '@/components/forms/DynamicFormRenderer'
import { LoadingSkeleton } from '@/components/ui-system'

function OnboardingForm() {
  const search = useSearchParams()
  const router = useRouter()
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const clinicId = search.get('clinicId') ?? undefined
  const { data, isLoading, error } = useQuery({
    queryKey: ['myOnboarding', clinicId ?? null],
    queryFn: () => getMyOnboarding(clinicId),
    enabled: !!user,
    retry: false,
  })

  if (isLoading || !user) return <LoadingSkeleton />

  if (error || !data)
    return (
      <div className="mx-auto max-w-md py-12 text-center" role="alert">
        <p className="text-sm text-slate-600">
          {error ? apiErrorOf(error).message : 'There is no registration form to fill in.'}
        </p>
        <Link href="/account" className="mt-4 inline-block text-sm font-medium text-indigo-600">
          Back to your account
        </Link>
      </div>
    )

  if (data.completed)
    return (
      <div className="mx-auto max-w-md py-12 text-center">
        <CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-emerald-600" aria-hidden />
        <h1 className="text-lg font-semibold text-slate-900">You&rsquo;re all set</h1>
        <p className="mt-2 text-sm text-slate-600">
          Your registration form for {data.clinicName} is done. Thank you.
        </p>
        <Link href="/account" className="mt-4 inline-block text-sm font-medium text-indigo-600">
          Back to your account
        </Link>
      </div>
    )

  return (
    <div className="flex flex-col items-center py-6">
      <p className="mb-4 text-sm text-slate-600">{data.clinicName}</p>
      <DynamicFormRenderer
        template={data.template}
        patientId={user.id}
        showTermsAgreement
        onComplete={async () => {
          await queryClient.invalidateQueries({ queryKey: ['myOnboarding'] })
          router.push('/account')
        }}
      />
    </div>
  )
}

export default function AccountOnboardingPage() {
  return (
    <Suspense fallback={<LoadingSkeleton />}>
      <OnboardingForm />
    </Suspense>
  )
}
