'use client'

/**
 * F11: when the clinic takes the money.
 *
 * It sits on the Services screen, beside the prices it governs, because that is
 * where this codebase keeps a setting: next to the thing it changes, not in a
 * settings drawer nobody opens. The owner-only gate is the caller's job.
 *
 * Nothing here can stop a patient coming to their appointment. Asking for
 * payment before the visit only decides whether a link is sent and when; the
 * visit stays confirmed either way, which is what the copy says out loud.
 */
import React, { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CreditCard } from 'lucide-react'
import { getCurrentClinic, updateClinic } from '@/lib/clinicAdminApi'
import { useAppToast } from '@/hooks/useAppToast'
import { apiErrorOf } from '@/lib/apiError'
import { AppButton, AppCard, AppCardContent, AppInput } from '@/components/ui-system'
import { Checkbox } from '@/components/ui/checkbox'

const MIN_LEAD_HOURS = 1
const MAX_LEAD_HOURS = 336

type Timing = 'AT_BOOKING' | 'BEFORE_VISIT'

export function PaymentsSettingsCard() {
  const toast = useAppToast()
  const queryClient = useQueryClient()

  const { data: clinic } = useQuery({
    queryKey: ['currentClinic'],
    queryFn: getCurrentClinic,
  })

  const collect = clinic?.collectPaymentBeforeVisit === true
  const storedLead = clinic?.paymentLinkLeadHours ?? null

  const [timing, setTiming] = useState<Timing>('AT_BOOKING')
  const [leadHours, setLeadHours] = useState('24')

  // Follow the server once it has answered, and again after every save, so the
  // form never shows a value the clinic does not actually have.
  useEffect(() => {
    if (!clinic) return
    setTiming(storedLead === null ? 'AT_BOOKING' : 'BEFORE_VISIT')
    if (storedLead !== null) setLeadHours(String(storedLead))
  }, [clinic, storedLead])

  const save = useMutation({
    mutationFn: updateClinic,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['currentClinic'] })
      toast.success('Payment settings saved')
    },
    onError: (err) => toast.error(apiErrorOf(err).message || 'Could not save the setting'),
  })

  if (!clinic) return null

  const leadNumber = Number(leadHours)
  const leadInvalid =
    timing === 'BEFORE_VISIT' &&
    (!/^\d+$/.test(leadHours.trim()) || leadNumber < MIN_LEAD_HOURS || leadNumber > MAX_LEAD_HOURS)

  const timingChanged = timing !== (storedLead === null ? 'AT_BOOKING' : 'BEFORE_VISIT')
  const leadChanged = timing === 'BEFORE_VISIT' && !leadInvalid && leadNumber !== storedLead
  const dirty = timingChanged || leadChanged

  const saveTiming = (event: React.FormEvent) => {
    event.preventDefault()
    if (leadInvalid) return
    save.mutate({ paymentLinkLeadHours: timing === 'AT_BOOKING' ? null : leadNumber })
  }

  return (
    <AppCard className="border-none shadow-sm overflow-hidden">
      <AppCardContent className="space-y-5 p-8">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
            <CreditCard className="h-5 w-5" />
          </span>
          <div>
            <h3 className="text-base font-bold text-slate-900">Payments</h3>
            <p className="text-sm text-slate-600">
              When a follow-up is booked at a consultation, whether the patient is asked to pay
              before they come in.
            </p>
          </div>
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm text-slate-700">
          <Checkbox
            aria-label="Ask patients to pay before the visit"
            checked={collect}
            disabled={save.isPending}
            onCheckedChange={(checked) =>
              save.mutate({ collectPaymentBeforeVisit: checked === true })
            }
          />
          <span>
            <span className="font-medium text-slate-900">Ask patients to pay before the visit</span>
            <span className="block text-xs text-slate-500">
              Off by default, which means you take payment at the desk. On, the patient gets a
              payment link they can use any time up to 12 hours after the appointment. Their
              appointment stays confirmed whether or not they pay.
            </span>
          </span>
        </label>

        {collect && (
          <form onSubmit={saveTiming} className="space-y-3 rounded-lg border border-slate-200 p-3">
            <p className="text-sm font-medium text-slate-900">When to send the link</p>
            <label className="flex cursor-pointer items-center gap-3 text-sm text-slate-700">
              <input
                type="radio"
                name="payment-link-timing"
                value="AT_BOOKING"
                checked={timing === 'AT_BOOKING'}
                onChange={() => setTiming('AT_BOOKING')}
                className="h-4 w-4"
              />
              <span>As soon as the follow-up is booked</span>
            </label>
            <label className="flex cursor-pointer items-center gap-3 text-sm text-slate-700">
              <input
                type="radio"
                name="payment-link-timing"
                value="BEFORE_VISIT"
                checked={timing === 'BEFORE_VISIT'}
                onChange={() => setTiming('BEFORE_VISIT')}
                className="h-4 w-4"
              />
              <span>A set number of hours before the visit</span>
            </label>
            {timing === 'BEFORE_VISIT' && (
              <div className="space-y-1 pl-7">
                <label
                  htmlFor="payment-link-lead-hours"
                  className="block text-xs font-medium text-slate-600"
                >
                  Hours before the visit
                </label>
                <AppInput
                  id="payment-link-lead-hours"
                  inputMode="numeric"
                  value={leadHours}
                  aria-invalid={leadInvalid}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setLeadHours(e.target.value)}
                  className="w-32"
                />
                {leadInvalid && (
                  <p className="text-xs text-red-700" role="alert">
                    Give a whole number of hours between {MIN_LEAD_HOURS} and {MAX_LEAD_HOURS}.
                  </p>
                )}
              </div>
            )}
            <AppButton
              type="submit"
              variant="outline"
              disabled={!dirty || leadInvalid || save.isPending}
            >
              {save.isPending ? 'Saving...' : 'Save timing'}
            </AppButton>
          </form>
        )}
      </AppCardContent>
    </AppCard>
  )
}
