'use client'

/**
 * F11: Remind patient, on a visit that has not been paid for.
 *
 * Shown only when there is something to remind them about: an unpaid visit at
 * a clinic that takes payment before the visit. The server refuses the same
 * cases from the same predicate the payment itself uses, so the button is
 * never offered where it would only fail.
 *
 * Pressing it again deliberately does send again: chasing a patient is the
 * point, and the patient's own notification is resurfaced rather than
 * duplicated. Copied from SendOnboardingButton, including the copy-link
 * fallback for a clinic with no SMS or e-mail configured.
 */
import * as React from 'react'
import { BellRing, Check, Copy } from 'lucide-react'
import { AppButton } from '@/components/ui-system'
import { apiErrorOf } from '@/lib/apiError'
import { remindToPay, type PaymentReminderResult } from '@/lib/paymentApi'

const CHANNEL_LABEL: Record<string, string> = {
  sms: 'by text message',
  email: 'by e-mail',
}

export function RemindToPayButton({
  appointmentId,
  variant = 'outline',
}: {
  appointmentId: string
  variant?: 'primary' | 'outline'
}) {
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState<PaymentReminderResult | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)

  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(await remindToPay(appointmentId))
    } catch (err) {
      setError(apiErrorOf(err).message)
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    if (!result?.link) return
    try {
      await navigator.clipboard.writeText(result.link)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="space-y-2">
      <AppButton variant={variant} onClick={send} disabled={busy}>
        <BellRing className="mr-2 h-4 w-4" />
        {busy ? 'Sending...' : result ? 'Remind again' : 'Remind patient'}
      </AppButton>
      {result?.sent && (
        <p className="text-sm text-emerald-700" role="status">
          Sent {CHANNEL_LABEL[result.channel] ?? ''}. It is in their portal too.
        </p>
      )}
      {result && !result.sent && result.link && (
        <div className="space-y-1 text-left" role="status">
          <p className="text-sm text-amber-800">
            No text or e-mail is set up, so nothing was sent. It is in the patient&apos;s portal,
            and you can give them this link:
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label="Payment link"
              value={result.link}
              className="w-full rounded-md border border-slate-300 bg-slate-50 px-2 py-1 font-mono text-xs"
              onFocus={(e) => e.currentTarget.select()}
            />
            <AppButton size="sm" variant="outline" onClick={copy} aria-label="Copy link">
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            </AppButton>
          </div>
        </div>
      )}
      {error && (
        <p className="text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
