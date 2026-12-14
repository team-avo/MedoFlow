'use client'

/**
 * F1: a doctor's own intake form. Texted to the patient before each visit
 * with this doctor, from their second visit at the clinic on (the first has
 * the clinic's onboarding form instead). The doctor picks the questions,
 * how long before the visit it goes out, and can switch it off.
 */
import React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getMyIntake, updateMyIntake, type FormFieldDefinition } from '@/lib/formsApi'
import { DEFAULT_INTAKE_LEAD_MINUTES, myIntakePayloadSchema } from '@/lib/schemas/clinicalRecords'
import { apiErrorOf } from '@/lib/apiError'
import { useAppToast } from '@/hooks/useAppToast'
import { PageContainer } from '@/components/layout'
import { AppButton, AppCard, AppCardContent, AppInput, AppPageHeader } from '@/components/ui-system'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { FormFieldsEditor } from '@/components/forms/FormFieldsEditor'

const LEAD_CHOICES = [15, 30, 45, 60, 90, 120]

export default function MyIntakeFormPage() {
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const {
    data: template,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['myIntake'],
    queryFn: getMyIntake,
    retry: false,
  })

  const [name, setName] = React.useState('')
  const [fields, setFields] = React.useState<FormFieldDefinition[]>([])
  const [leadMinutes, setLeadMinutes] = React.useState(DEFAULT_INTAKE_LEAD_MINUTES)
  const [isActive, setIsActive] = React.useState(true)

  React.useEffect(() => {
    if (!template) return
    setName(template.name)
    setFields(template.fields)
    setLeadMinutes(template.leadMinutes ?? DEFAULT_INTAKE_LEAD_MINUTES)
    setIsActive(template.isActive)
  }, [template])

  const save = useMutation({
    mutationFn: updateMyIntake,
    onSuccess: (saved) => {
      queryClient.setQueryData(['myIntake'], saved)
      toast.success('Intake form saved')
    },
    onError: (err) => toast.error(apiErrorOf(err).message || 'Could not save the intake form'),
  })

  const onSave = () => {
    const payload = { name, fields, leadMinutes, isActive }
    const checked = myIntakePayloadSchema.safeParse(payload)
    if (!checked.success) {
      toast.error(checked.error.issues[0]?.message ?? 'Please check the questions')
      return
    }
    save.mutate(payload)
  }

  const loadError = error ? apiErrorOf(error) : null
  const choices = LEAD_CHOICES.includes(leadMinutes)
    ? LEAD_CHOICES
    : [...LEAD_CHOICES, leadMinutes].sort((a, b) => a - b)

  return (
    <PageContainer className="space-y-6">
      <AppPageHeader
        title="My intake form"
        description="Sent to your patients before each visit with you, from their second visit on. Their answers appear on the visit."
      />

      {isLoading && <Skeleton className="h-64 w-full rounded-xl" />}

      {loadError && (
        <div className="rounded-2xl border border-danger/20 bg-danger/5 p-6 text-sm text-danger">
          {loadError.code === 'no_provider_profile'
            ? 'Only doctors have an intake form. Ask the clinic owner to add you as a doctor.'
            : loadError.message}
        </div>
      )}

      {template && (
        <AppCard className="border-none shadow-sm">
          <AppCardContent className="space-y-6 p-6">
            <label className="flex cursor-pointer items-start gap-3 text-sm text-slate-700">
              <Checkbox
                aria-label="Send before visits"
                checked={isActive}
                onCheckedChange={(checked) => setIsActive(checked === true)}
              />
              <span>
                <span className="font-medium text-slate-900">Send before visits</span>
                <span className="block text-xs text-slate-500">
                  Off: nothing is sent. Patients can still be asked at the visit.
                </span>
              </span>
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="intake-name"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Form name
                </label>
                <AppInput id="intake-name" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div>
                <span className="mb-1 block text-sm font-medium text-slate-700">
                  Send it before the visit
                </span>
                <Select
                  value={String(leadMinutes)}
                  onValueChange={(v) => setLeadMinutes(Number(v))}
                  disabled={!isActive}
                >
                  <SelectTrigger className="h-9" aria-label="How long before the visit">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`} before
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <FormFieldsEditor fields={fields} onChange={setFields} />

            <p className="text-xs text-slate-500">
              The text message says only the clinic&rsquo;s name, the time and a link. Your
              questions are shown after the patient signs in.
            </p>

            <div className="flex justify-end border-t pt-4">
              <AppButton onClick={onSave} disabled={save.isPending}>
                {save.isPending ? 'Saving...' : 'Save'}
              </AppButton>
            </div>
          </AppCardContent>
        </AppCard>
      )}
    </PageContainer>
  )
}
