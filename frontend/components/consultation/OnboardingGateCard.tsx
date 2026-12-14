'use client'

/**
 * F1: what the doctor sees instead of the room while the patient's onboarding
 * form isn't done (the API's 403 onboarding_incomplete). Two ways on: send
 * the form to the patient, or fill it in with them now. Once it's in, the
 * room retries by itself.
 */
import React from 'react'
import Link from 'next/link'
import { ClipboardList } from 'lucide-react'
import { AppCard, AppCardContent } from '@/components/ui-system/AppCard'
import { AppButton } from '@/components/ui-system/AppButton'
import { OnboardingFillDialog, SendOnboardingButton } from '@/components/forms/OnboardingActions'
import { getOnboardingForAppointment, type AppointmentOnboarding } from '@/lib/formsApi'
import { apiErrorOf } from '@/lib/apiError'

export function OnboardingGateCard({
  appointmentId,
  onCompleted,
}: {
  appointmentId: string
  onCompleted: () => void
}) {
  const [data, setData] = React.useState<AppointmentOnboarding | null>(null)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [filling, setFilling] = React.useState(false)

  const load = React.useCallback(async () => {
    setLoadError(null)
    try {
      const d = await getOnboardingForAppointment(appointmentId)
      setData(d)
      // Done elsewhere in the meantime (the patient, or another tab).
      if (d.status.completed || !d.status.required) onCompleted()
    } catch (err) {
      setLoadError(apiErrorOf(err).message)
    }
  }, [appointmentId, onCompleted])

  React.useEffect(() => {
    load()
  }, [load])

  return (
    <AppCard className="mx-auto max-w-2xl border-amber-200" data-testid="onboarding-gate">
      <AppCardContent className="p-8 text-center">
        <ClipboardList className="mx-auto mb-3 h-8 w-8 text-amber-600" aria-hidden />
        <h2 className="mb-2 text-lg font-semibold text-slate-900">Onboarding form not completed</h2>
        <p className="mb-6 text-slate-600">
          The patient needs to fill in the clinic&rsquo;s onboarding form before the consultation.
          It includes whether they agree to the visit being recorded.
        </p>
        {loadError && (
          <p className="mb-4 text-sm text-red-700" role="alert">
            {loadError}
          </p>
        )}
        <div className="flex flex-wrap items-start justify-center gap-3">
          {data && (
            <>
              <SendOnboardingButton patientId={data.patientId} />
              <AppButton onClick={() => setFilling(true)}>Fill in now</AppButton>
            </>
          )}
          <AppButton variant="ghost" onClick={load}>
            Check again
          </AppButton>
        </div>
        <p className="mt-6 text-sm">
          <Link
            href={`/dashboard/provider/appointments/${appointmentId}`}
            className="text-slate-600 underline"
          >
            View visit details
          </Link>
        </p>
        {data && (
          <OnboardingFillDialog
            open={filling}
            onOpenChange={setFilling}
            patientId={data.patientId}
            template={data.template}
            onDone={onCompleted}
          />
        )}
      </AppCardContent>
    </AppCard>
  )
}
