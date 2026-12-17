'use client'

/**
 * F1: the link a patient gets by text or e-mail: /forms/open?t=<token>.
 *
 * Their onboarding form (once per clinic) or their doctor's intake form
 * (before a visit). Sign-in is required to see or answer it:
 *
 *  1. A preview, before sign-in, says only which clinic, what kind of form
 *     and whether the link is still open.
 *  2. A patient the front desk added (no password yet) sets up their account
 *     here first: an e-mail if they have none, and a password. The page greets
 *     them by name. Then they are signed in.
 *  3. Anyone else signs in as usual and comes back here.
 *  4. The form, answered once, for the link's own patient only.
 */
import * as React from 'react'
import { Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { CheckCircle2, Clock } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import {
  activateFromFormLink,
  openFormLink,
  previewFormLink,
  submitFormLink,
  type FormLinkPreview,
  type OpenedFormLink,
} from '@/lib/formsApi'
import { apiErrorOf } from '@/lib/apiError'
import { DynamicFormRenderer } from '@/components/forms/DynamicFormRenderer'
import { LoadingSkeleton } from '@/components/ui-system'
import { AppButton } from '@/components/ui-system/AppButton'
import { AppInput } from '@/components/ui-system/AppInput'
import { AppFormField } from '@/components/ui-system/AppFormField'
import { PasswordInput } from '@/components/ui-system/PasswordInput'

const TOKEN_RE = /^[0-9a-f]{64}$/

function kindLabel(kind: FormLinkPreview['kind']) {
  return kind === 'ONBOARDING' ? 'registration form' : 'form'
}

function visitTime(startsAt: string | null, timezone: string | null) {
  if (!startsAt) return null
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(new Date(startsAt))
  } catch {
    return null
  }
}

function Panel({
  title,
  children,
  icon,
}: {
  title: string
  children: React.ReactNode
  icon?: React.ReactNode
}) {
  return (
    <div className="mx-auto max-w-md px-4 py-16 text-center">
      {icon}
      <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
      <div className="mt-3 text-sm text-slate-600">{children}</div>
    </div>
  )
}

function AccountSetup({
  token,
  preview,
  onReady,
}: {
  token: string
  preview: FormLinkPreview
  onReady: () => void
}) {
  const { login } = useAuth()
  const [email, setEmail] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [confirm, setConfirm] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (preview.needsEmail && !/^\S+@\S+\.\S+$/.test(email.trim())) {
      setError('Enter the e-mail address you will sign in with.')
      return
    }
    if (password.length < 8) {
      setError('Choose a password of at least 8 characters.')
      return
    }
    if (password !== confirm) {
      setError('The passwords do not match.')
      return
    }
    setBusy(true)
    try {
      const { email: signInEmail } = await activateFromFormLink({
        token,
        ...(preview.needsEmail ? { email: email.trim() } : {}),
        password,
      })
      const result = await login(signInEmail, password)
      if (result.mfaRequired) {
        setError('Your account is ready. Please sign in to continue.')
        return
      }
      onReady()
    } catch (err) {
      const info = apiErrorOf(err)
      setError(
        info.code === 'email_taken'
          ? 'That e-mail address already has an account. Use another, or ask the clinic.'
          : info.code === 'account_ready'
            ? 'Your account is already set up. Please sign in.'
            : info.message
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-12">
      <h1 className="text-xl font-semibold text-slate-900">
        {preview.name ? `Hi ${preview.name}` : 'Welcome'}
      </h1>
      <p className="mt-2 text-sm text-slate-600" data-testid="account-setup-intro">
        {preview.clinicName} has a {kindLabel(preview.kind)} for you. First, set up your account so
        your answers stay private to you and the clinic.
      </p>
      <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
        {error && (
          <div
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </div>
        )}
        {preview.needsEmail && (
          <AppFormField label="Your e-mail" htmlFor="setup-email">
            <AppInput
              id="setup-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </AppFormField>
        )}
        <AppFormField label="Choose a password" htmlFor="setup-password">
          <PasswordInput
            as={AppInput}
            id="setup-password"
            autoComplete="new-password"
            value={password}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setPassword(e.target.value)}
          />
        </AppFormField>
        <AppFormField label="Confirm password" htmlFor="setup-confirm">
          <PasswordInput
            as={AppInput}
            id="setup-confirm"
            autoComplete="new-password"
            value={confirm}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setConfirm(e.target.value)}
          />
        </AppFormField>
        <AppButton type="submit" className="w-full" disabled={busy}>
          {busy ? 'Setting up...' : 'Set up my account'}
        </AppButton>
      </form>
    </div>
  )
}

type Stage =
  | { name: 'loading' }
  | { name: 'bad-link' }
  | { name: 'preview-error'; message: string }
  | { name: 'preview'; preview: FormLinkPreview }
  | { name: 'form'; form: OpenedFormLink }
  | { name: 'not-yours'; message: string }
  | { name: 'done'; clinicName: string }

function FormLink() {
  const router = useRouter()
  const search = useSearchParams()
  const { user, isLoading, logout } = useAuth()
  const token = search.get('t') ?? ''
  const [stage, setStage] = React.useState<Stage>({ name: 'loading' })
  const here = `/forms/open?t=${encodeURIComponent(token)}`

  // 1. The preview.
  React.useEffect(() => {
    if (!TOKEN_RE.test(token)) {
      setStage({ name: 'bad-link' })
      return
    }
    let cancelled = false
    previewFormLink(token)
      .then((preview) => !cancelled && setStage({ name: 'preview', preview }))
      .catch((err) => {
        if (cancelled) return
        const info = apiErrorOf(err)
        if (info.status === 404) setStage({ name: 'bad-link' })
        else setStage({ name: 'preview-error', message: info.message })
      })
    return () => {
      cancelled = true
    }
  }, [token])

  // 4. Signed in as a patient and the link is open: the form.
  const openForm = React.useCallback(async () => {
    try {
      const form = await openFormLink(token)
      setStage({ name: 'form', form })
    } catch (err) {
      const info = apiErrorOf(err)
      if (info.status === 404)
        setStage({
          name: 'not-yours',
          message:
            'This form was sent to someone else. Sign out, then sign in with the account it was sent to.',
        })
      else if (info.code === 'already_completed') setStage({ name: 'done', clinicName: '' })
      else if (info.code === 'link_expired') setStage({ name: 'bad-link' })
      else setStage({ name: 'preview-error', message: info.message })
    }
  }, [token])

  const preview = stage.name === 'preview' ? stage.preview : null
  const ready =
    !isLoading &&
    !!preview &&
    preview.status === 'open' &&
    !preview.needsAccountSetup &&
    user?.role === 'PATIENT'
  React.useEffect(() => {
    if (ready) void openForm()
  }, [ready, openForm])

  // Each stage starts at the top: after a long form, "Thank you" would
  // otherwise sit above the fold.
  React.useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [stage.name])

  if (stage.name === 'loading' || (preview && isLoading)) return <LoadingSkeleton />

  if (stage.name === 'bad-link')
    return (
      <Panel
        title="This link has expired"
        icon={<Clock className="mx-auto mb-3 h-8 w-8 text-slate-400" aria-hidden />}
      >
        The link is no longer valid. Ask the clinic to send you a new one.
      </Panel>
    )

  if (stage.name === 'preview-error')
    return (
      <Panel title="Something went wrong">
        <p role="alert">{stage.message}</p>
      </Panel>
    )

  if (stage.name === 'not-yours')
    return (
      <Panel title="This form is for another account">
        <p>{stage.message}</p>
        <AppButton
          className="mt-4"
          variant="outline"
          onClick={async () => {
            await logout('user')
            router.replace(`/?auth=login&returnUrl=${encodeURIComponent(here)}`)
          }}
        >
          Sign out
        </AppButton>
      </Panel>
    )

  if (stage.name === 'done')
    return (
      <Panel
        title="Thank you"
        icon={<CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-emerald-600" aria-hidden />}
      >
        Your answers are with {stage.clinicName || 'the clinic'}. You can close this page.
      </Panel>
    )

  if (stage.name === 'form') {
    const { form } = stage
    const when = visitTime(form.startsAt, form.timezone)
    return (
      <div className="mx-auto flex max-w-2xl flex-col items-center px-4 py-10">
        <p className="mb-4 text-center text-sm text-slate-600">
          {form.clinicName}
          {when ? ` · your appointment on ${when}` : ''}
        </p>
        <DynamicFormRenderer
          template={form.template}
          patientId={user!.id}
          showTermsAgreement={form.kind === 'ONBOARDING'}
          onSubmit={(responses) => submitFormLink(token, responses)}
          onComplete={() => setStage({ name: 'done', clinicName: form.clinicName })}
        />
      </div>
    )
  }

  // stage.name === 'preview'
  const p = stage.preview
  if (p.status === 'completed')
    return (
      <Panel
        title="Already done"
        icon={<CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-emerald-600" aria-hidden />}
      >
        This {kindLabel(p.kind)} for {p.clinicName} has been filled in. Thank you.
      </Panel>
    )
  if (p.status === 'expired')
    return (
      <Panel
        title="This link has expired"
        icon={<Clock className="mx-auto mb-3 h-8 w-8 text-slate-400" aria-hidden />}
      >
        Ask {p.clinicName} to send you a new one.
      </Panel>
    )

  if (p.needsAccountSetup) {
    if (user)
      return (
        <Panel title="Please sign out first">
          <p>This link sets up a new patient account. Sign out, then open the link again.</p>
          <AppButton
            className="mt-4"
            variant="outline"
            onClick={async () => {
              // Back to this link, not the home page: it is what they open next.
              await logout('user')
              router.replace(here)
            }}
          >
            Sign out
          </AppButton>
        </Panel>
      )
    return (
      <AccountSetup
        token={token}
        preview={p}
        onReady={() =>
          setStage({
            name: 'preview',
            preview: { ...p, needsAccountSetup: false, name: undefined },
          })
        }
      />
    )
  }

  if (!user)
    return (
      <Panel title={`Your ${kindLabel(p.kind)} for ${p.clinicName}`}>
        <p>Sign in to your patient account to fill it in.</p>
        <AppButton
          className="mt-4"
          onClick={() => router.push(`/?auth=login&returnUrl=${encodeURIComponent(here)}`)}
        >
          Sign in
        </AppButton>
      </Panel>
    )

  if (user.role !== 'PATIENT')
    return (
      <Panel title="This link is for the patient">
        <p>Sign in with the patient&rsquo;s own account to fill in this form.</p>
      </Panel>
    )

  return <LoadingSkeleton />
}

export default function FormLinkPage() {
  return (
    <Suspense fallback={<LoadingSkeleton />}>
      <FormLink />
    </Suspense>
  )
}
