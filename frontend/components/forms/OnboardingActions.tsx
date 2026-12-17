'use client'

/**
 * F1: the two ways staff get a patient's onboarding form done.
 *
 *  - "Fill in now": the form in a dialog, answered with the patient at the
 *    desk or in the room (POST /forms/onboarding/patient/:id, audited as on
 *    the patient's behalf).
 *  - "Send to patient": a text or e-mail with a link to the form. When no
 *    channel is set up the API hands the link back and staff pass it on.
 */
import React from 'react'
import { Check, Copy, Send } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AppButton } from '@/components/ui-system/AppButton'
import { DynamicFormRenderer } from '@/components/forms/DynamicFormRenderer'
import {
  sendOnboardingToPatient,
  submitOnboardingForPatient,
  type FormTemplate,
  type SendFormResult,
} from '@/lib/formsApi'
import { apiErrorOf } from '@/lib/apiError'

export function OnboardingFillDialog({
  open,
  onOpenChange,
  patientId,
  template,
  onDone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  patientId: string
  template: FormTemplate
  onDone: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Fill in the onboarding form</DialogTitle>
          <DialogDescription>
            Go through it with the patient. Their answer to the recording question decides whether
            this visit can be recorded.
          </DialogDescription>
        </DialogHeader>
        <DynamicFormRenderer
          template={template}
          patientId={patientId}
          className="w-full border-0 shadow-none"
          submitLabel="Save the patient's answers"
          showTermsAgreement
          onSubmit={(responses) => submitOnboardingForPatient(patientId, responses)}
          onComplete={() => {
            onOpenChange(false)
            onDone()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

const CHANNEL_LABEL: Record<string, string> = {
  sms: 'by text message',
  email: 'by e-mail',
}

/** "Send to patient", then what happened: sent, or the link to pass on. */
export function SendOnboardingButton({
  patientId,
  variant = 'outline',
}: {
  patientId: string
  variant?: 'primary' | 'outline'
}) {
  const [busy, setBusy] = React.useState(false)
  const [result, setResult] = React.useState<SendFormResult | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)

  const send = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(await sendOnboardingToPatient(patientId))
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
        <Send className="mr-2 h-4 w-4" />
        {busy ? 'Sending...' : result ? 'Send again' : 'Send to patient'}
      </AppButton>
      {result?.sent && (
        <p className="text-sm text-emerald-700" role="status">
          Sent {CHANNEL_LABEL[result.channel] ?? ''}. The patient signs in to fill it in.
        </p>
      )}
      {result && !result.sent && result.link && (
        <div className="space-y-1 text-left" role="status">
          <p className="text-sm text-amber-800">
            No text or e-mail is set up, so nothing was sent. Give the patient this link:
          </p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label="Onboarding form link"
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
