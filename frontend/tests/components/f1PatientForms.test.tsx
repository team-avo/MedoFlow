/**
 * F1: patient forms in the UI.
 *
 *  - The question builder keeps the onboarding form's consent question locked.
 *  - The form renderer can send its answers somewhere other than /forms/respond.
 *  - The consultation room's "Onboarding form not completed" card: send the
 *    form (sent, or the link to pass on), or fill it in now.
 *  - The form-link page: expired, done, account set-up greeting the person by
 *    name, sign-in, and the form itself.
 *  - The set-password page greets the person by name.
 *  - The doctor sees the onboarding answers with the visit's own forms.
 *  - Manual test round fixes: a new question goes above the locked consent
 *    question and is focused; "Thank you" starts at the top; signing out on
 *    the link comes back to it; the pre-visit forms end on a thank-you and
 *    lead to the patient's own appointments.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RECORDING_CONSENT_FIELD } from '@/lib/schemas/clinicalRecords'
import type { FormTemplate } from '@/lib/formsApi'

const nav = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  params: new URLSearchParams(),
  routeParams: {} as Record<string, string>,
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push, refresh: vi.fn() }),
  useSearchParams: () => nav.params,
  usePathname: () => '/',
  useParams: () => nav.routeParams,
}))
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const auth = vi.hoisted(() => ({
  user: null as null | { id: string; role: string },
  isLoading: false,
  login: vi.fn(),
  logout: vi.fn(),
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }))

const formsApi = vi.hoisted(() => ({
  submitFormResponse: vi.fn(),
  getOnboardingForAppointment: vi.fn(),
  sendOnboardingToPatient: vi.fn(),
  submitOnboardingForPatient: vi.fn(),
  previewFormLink: vi.fn(),
  activateFromFormLink: vi.fn(),
  openFormLink: vi.fn(),
  submitFormLink: vi.fn(),
  getTemplatesForAppointment: vi.fn(),
}))
vi.mock('@/lib/formsApi', () => formsApi)

const patientApi = vi.hoisted(() => ({ getAppointmentById: vi.fn() }))
vi.mock('@/lib/patientApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/patientApi')>()),
  getAppointmentById: patientApi.getAppointmentById,
}))

const http = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('@/lib/api', () => ({ default: http }))

import { FormFieldsEditor } from '@/components/forms/FormFieldsEditor'
import { DynamicFormRenderer } from '@/components/forms/DynamicFormRenderer'
import { OnboardingGateCard } from '@/components/consultation/OnboardingGateCard'
import { IntakeFormsSection } from '@/components/intake/IntakeFormsSection'
import FormLinkPage from '@/app/(public)/forms/open/page'
import SetPasswordPage from '@/app/(auth)/set-password/page'
import IntakePage from '@/app/(public)/intake/[appointmentId]/page'

const TOKEN = 'a'.repeat(64)
const onboardingTemplate: FormTemplate = {
  id: 'tpl-onb',
  name: 'Patient registration',
  description: null,
  scope: 'CLINIC',
  kind: 'ONBOARDING',
  isActive: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  fields: [
    { id: 'allergies', type: 'text', label: 'Any allergies?' },
    RECORDING_CONSENT_FIELD as unknown as FormTemplate['fields'][number],
  ],
}
const apiError = (status: number, code: string, message = 'No') =>
  Object.assign(new Error(message), { response: { status, data: { code, message } } })

const wrap = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.clearAllMocks()
  auth.user = null
  auth.isLoading = false
  nav.params = new URLSearchParams()
  nav.routeParams = {}
  // jsdom has no scrolling; the pages call these after a stage changes.
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
  Element.prototype.scrollIntoView = vi.fn()
})

describe('FormFieldsEditor', () => {
  const renderEditor = (onChange = vi.fn()) => {
    render(
      <FormFieldsEditor
        fields={onboardingTemplate.fields}
        onChange={onChange}
        lockedFieldIds={['recordingConsent']}
      />
    )
    return onChange
  }

  it('shows the consent question as mandatory but rewordable; it can never be removed', () => {
    const onChange = renderEditor()
    const row = screen.getByTestId('locked-field-recordingConsent')
    expect(row).toHaveTextContent(/can’t be removed/)
    expect(row).toHaveTextContent(/reword the question and the two answers/)
    // One remove button: the allergies row's, never the consent row's.
    const remove = screen.getAllByRole('button', { name: 'Remove question' })
    expect(remove).toHaveLength(1)
    fireEvent.click(remove[0]!)
    expect(onChange).toHaveBeenCalledWith([RECORDING_CONSENT_FIELD])
  })

  it('F9: rewording the question keeps everything that carries meaning', () => {
    const onChange = renderEditor()
    fireEvent.change(screen.getByLabelText('Recording-consent question'), {
      target: { value: 'May we record your visit?' },
    })
    const [fields] = onChange.mock.calls.at(-1)!
    const consent = (fields as typeof onboardingTemplate.fields).find(
      (f) => f.id === 'recordingConsent'
    )!
    expect(consent.label).toBe('May we record your visit?')
    expect(consent.type).toBe('select')
    expect(consent.required).toBe(true)
    expect(consent.options).toEqual(RECORDING_CONSENT_FIELD.options)
  })

  it('F9: rewording an answer keeps its value and the pair in order', () => {
    const onChange = renderEditor()
    fireEvent.change(screen.getByLabelText('Yes answer'), { target: { value: 'Please do' } })
    const [fields] = onChange.mock.calls.at(-1)!
    const consent = (fields as typeof onboardingTemplate.fields).find(
      (f) => f.id === 'recordingConsent'
    )!
    expect(consent.options).toEqual([
      { value: 'yes', label: 'Please do' },
      { value: 'no', label: 'No, do not record' },
    ])
  })

  it('F9: the consent row offers no type, no Required box and no follow-up', () => {
    renderEditor()
    const row = screen.getByTestId('locked-field-recordingConsent')
    expect(row.querySelector('[role="combobox"]')).toBeNull()
    expect(row.querySelectorAll('[role="checkbox"]')).toHaveLength(0)
    expect(row).not.toHaveTextContent(/Required$/m)
  })

  it('adds a question above the locked consent question, scrolls to it and focuses it', async () => {
    function Editor() {
      const [fields, setFields] = React.useState(onboardingTemplate.fields)
      return (
        <FormFieldsEditor
          fields={fields}
          onChange={setFields}
          lockedFieldIds={['recordingConsent']}
        />
      )
    }
    const { container } = render(<Editor />)
    fireEvent.click(screen.getByRole('button', { name: 'Add question' }))
    const ids = [...container.querySelectorAll('[data-field-id]')].map((el) =>
      el.getAttribute('data-field-id')
    )
    expect(ids).toHaveLength(3)
    expect(ids[0]).toBe('allergies')
    expect(ids[2]).toBe('recordingConsent')
    const added = container.querySelector(`[data-field-id="${ids[1]}"]`)!
    await waitFor(() => expect(added.contains(document.activeElement)).toBe(true))
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
  })
})

describe('DynamicFormRenderer', () => {
  it('sends the answers to onSubmit when given, not to /forms/respond', async () => {
    const onSubmit = vi.fn(async () => undefined)
    const onComplete = vi.fn()
    render(
      <DynamicFormRenderer
        template={onboardingTemplate}
        patientId="pat-1"
        onSubmit={onSubmit}
        onComplete={onComplete}
        submitLabel="Save the patient's answers"
      />
    )
    fireEvent.change(screen.getByLabelText(/Do you agree/), { target: { value: 'yes' } })
    fireEvent.click(screen.getByRole('button', { name: "Save the patient's answers" }))
    await waitFor(() => expect(onComplete).toHaveBeenCalled())
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ recordingConsent: 'yes' }))
    expect(formsApi.submitFormResponse).not.toHaveBeenCalled()
  })

  it('keeps the consent question required', async () => {
    const onSubmit = vi.fn()
    render(
      <DynamicFormRenderer
        template={onboardingTemplate}
        patientId="pat-1"
        onSubmit={onSubmit}
        onComplete={() => undefined}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await waitFor(() => expect(screen.getByText(/required/i)).toBeInTheDocument())
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('OnboardingGateCard (consultation room)', () => {
  const pending = {
    appointmentId: 'apt-1',
    patientId: 'pat-1',
    status: {
      required: true,
      completed: false,
      completedAt: null,
      consent: null,
      responseId: null,
    },
    template: onboardingTemplate,
  }

  it('says the form is missing and sends it by text', async () => {
    formsApi.getOnboardingForAppointment.mockResolvedValue(pending)
    formsApi.sendOnboardingToPatient.mockResolvedValue({ channel: 'sms', sent: true })
    render(<OnboardingGateCard appointmentId="apt-1" onCompleted={vi.fn()} />)
    expect(screen.getByText('Onboarding form not completed')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Send to patient' }))
    expect(await screen.findByText(/Sent by text message/)).toBeInTheDocument()
    expect(formsApi.sendOnboardingToPatient).toHaveBeenCalledWith('pat-1')
  })

  it('with nothing set up to send, shows the link to pass on', async () => {
    formsApi.getOnboardingForAppointment.mockResolvedValue(pending)
    formsApi.sendOnboardingToPatient.mockResolvedValue({
      channel: 'log',
      sent: false,
      link: `https://app.example.test/forms/open?t=${TOKEN}`,
    })
    render(<OnboardingGateCard appointmentId="apt-1" onCompleted={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send to patient' }))
    expect(await screen.findByLabelText('Onboarding form link')).toHaveValue(
      `https://app.example.test/forms/open?t=${TOKEN}`
    )
    expect(screen.getByText(/nothing was sent/)).toBeInTheDocument()
  })

  it('"Fill in now" saves the answers for the patient, then the room retries', async () => {
    formsApi.getOnboardingForAppointment.mockResolvedValue(pending)
    formsApi.submitOnboardingForPatient.mockResolvedValue({ id: 'r1', createdAt: '' })
    const onCompleted = vi.fn()
    render(<OnboardingGateCard appointmentId="apt-1" onCompleted={onCompleted} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Fill in now' }))
    fireEvent.change(await screen.findByLabelText(/Do you agree/), { target: { value: 'no' } })
    fireEvent.click(screen.getByRole('button', { name: "Save the patient's answers" }))
    await waitFor(() => expect(onCompleted).toHaveBeenCalled())
    expect(formsApi.submitOnboardingForPatient).toHaveBeenCalledWith(
      'pat-1',
      expect.objectContaining({ recordingConsent: 'no' })
    )
  })

  it('opens the room by itself when the form was done in the meantime', async () => {
    formsApi.getOnboardingForAppointment.mockResolvedValue({
      ...pending,
      status: { ...pending.status, completed: true },
    })
    const onCompleted = vi.fn()
    render(<OnboardingGateCard appointmentId="apt-1" onCompleted={onCompleted} />)
    await waitFor(() => expect(onCompleted).toHaveBeenCalled())
  })
})

describe('the form-link page (/forms/open?t=...)', () => {
  const open = (over: Record<string, unknown> = {}) => ({
    clinicName: 'Synthetic Physio',
    kind: 'ONBOARDING',
    status: 'open',
    startsAt: null,
    timezone: null,
    needsAccountSetup: false,
    needsEmail: false,
    ...over,
  })

  it('a malformed link reads as expired, without asking the API', async () => {
    nav.params = new URLSearchParams('t=nope')
    render(<FormLinkPage />)
    expect(await screen.findByText('This link has expired')).toBeInTheDocument()
    expect(formsApi.previewFormLink).not.toHaveBeenCalled()
  })

  it('an expired or finished link says so', async () => {
    nav.params = new URLSearchParams(`t=${TOKEN}`)
    formsApi.previewFormLink.mockResolvedValueOnce(open({ status: 'expired' }))
    const { unmount } = render(<FormLinkPage />)
    expect(
      await screen.findByText(/Ask Synthetic Physio to send you a new one/)
    ).toBeInTheDocument()
    unmount()
    formsApi.previewFormLink.mockResolvedValueOnce(open({ status: 'completed' }))
    render(<FormLinkPage />)
    expect(await screen.findByText('Already done')).toBeInTheDocument()
  })

  it('a walk-in sets up their account first, greeted by name, then is signed in', async () => {
    nav.params = new URLSearchParams(`t=${TOKEN}`)
    formsApi.previewFormLink.mockResolvedValue(
      open({ needsAccountSetup: true, needsEmail: true, name: 'Sam Synthetic' })
    )
    formsApi.activateFromFormLink.mockResolvedValue({ email: 'sam@example.test' })
    auth.login.mockResolvedValue({ mfaRequired: false, user: { id: 'p1', role: 'PATIENT' } })
    render(<FormLinkPage />)
    expect(await screen.findByRole('heading', { name: 'Hi Sam Synthetic' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Your e-mail'), {
      target: { value: 'sam@example.test' },
    })
    fireEvent.change(screen.getByLabelText('Choose a password'), {
      target: { value: 'Synthetic-Pass-2026' },
    })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'Synthetic-Other-2026' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Set up my account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('do not match')
    expect(formsApi.activateFromFormLink).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'Synthetic-Pass-2026' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Set up my account' }))
    await waitFor(() =>
      expect(formsApi.activateFromFormLink).toHaveBeenCalledWith({
        token: TOKEN,
        email: 'sam@example.test',
        password: 'Synthetic-Pass-2026',
      })
    )
    expect(auth.login).toHaveBeenCalledWith('sam@example.test', 'Synthetic-Pass-2026')
  })

  it('an e-mail already in use is explained', async () => {
    nav.params = new URLSearchParams(`t=${TOKEN}`)
    formsApi.previewFormLink.mockResolvedValue(
      open({ needsAccountSetup: true, needsEmail: true, name: 'Sam Synthetic' })
    )
    formsApi.activateFromFormLink.mockRejectedValue(apiError(409, 'email_taken'))
    render(<FormLinkPage />)
    fireEvent.change(await screen.findByLabelText('Your e-mail'), {
      target: { value: 'taken@example.test' },
    })
    fireEvent.change(screen.getByLabelText('Choose a password'), {
      target: { value: 'Synthetic-Pass-2026' },
    })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'Synthetic-Pass-2026' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Set up my account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('already has an account')
  })

  it('signed out with an account: sign in and come back here', async () => {
    nav.params = new URLSearchParams(`t=${TOKEN}`)
    formsApi.previewFormLink.mockResolvedValue(open())
    render(<FormLinkPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
    expect(nav.push).toHaveBeenCalledWith(
      `/?auth=login&returnUrl=${encodeURIComponent(`/forms/open?t=${TOKEN}`)}`
    )
  })

  it('signed in as the patient: the form, answered through the link, then thanks', async () => {
    nav.params = new URLSearchParams(`t=${TOKEN}`)
    auth.user = { id: 'p1', role: 'PATIENT' }
    formsApi.previewFormLink.mockResolvedValue(open())
    formsApi.openFormLink.mockResolvedValue({
      clinicId: 'c1',
      clinicName: 'Synthetic Physio',
      kind: 'ONBOARDING',
      appointmentId: null,
      startsAt: null,
      timezone: null,
      template: onboardingTemplate,
    })
    formsApi.submitFormLink.mockResolvedValue({})
    render(<FormLinkPage />)
    fireEvent.change(await screen.findByLabelText(/Do you agree/), { target: { value: 'yes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(await screen.findByText('Thank you')).toBeInTheDocument()
    expect(formsApi.submitFormLink).toHaveBeenCalledWith(
      TOKEN,
      expect.objectContaining({ recordingConsent: 'yes' })
    )
    // After a long form, the thanks must not sit above the fold.
    expect(window.scrollTo).toHaveBeenLastCalledWith({ top: 0 })
  })

  it('signed in while the link still sets up an account: Sign out comes back to the link', async () => {
    nav.params = new URLSearchParams(`t=${TOKEN}`)
    auth.user = { id: 'staff-1', role: 'FRONT_DESK' }
    formsApi.previewFormLink.mockResolvedValue(
      open({ needsAccountSetup: true, needsEmail: true, name: 'Sam Synthetic' })
    )
    auth.logout.mockResolvedValue(undefined)
    render(<FormLinkPage />)
    expect(await screen.findByText('Please sign out first')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith(`/forms/open?t=${TOKEN}`))
    expect(auth.logout).toHaveBeenCalledWith('user')
  })

  it("someone else's link: says so and offers to sign out", async () => {
    nav.params = new URLSearchParams(`t=${TOKEN}`)
    auth.user = { id: 'p2', role: 'PATIENT' }
    formsApi.previewFormLink.mockResolvedValue(open())
    formsApi.openFormLink.mockRejectedValue(apiError(404, 'not_found'))
    render(<FormLinkPage />)
    expect(await screen.findByText('This form is for another account')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
  })
})

describe('the set-password page', () => {
  it('greets the person by name', async () => {
    nav.params = new URLSearchParams('token=abc123')
    http.post.mockResolvedValue({ data: { data: { name: 'Dana Synthetic' } } })
    render(<SetPasswordPage />)
    expect(
      await screen.findByRole('heading', { name: 'Hi Dana Synthetic, set your password' })
    ).toBeInTheDocument()
    expect(screen.getByTestId('set-password-for')).toHaveTextContent(
      'Create a password for your Medoflow account.'
    )
    expect(http.post).toHaveBeenCalledWith('/auth/set-password/preview', { token: 'abc123' })
  })

  it('an expired link says so before anything is typed', async () => {
    nav.params = new URLSearchParams('token=old')
    http.post.mockRejectedValue(apiError(400, 'bad_request'))
    render(<SetPasswordPage />)
    expect(await screen.findByText(/This link is invalid or has expired/)).toBeInTheDocument()
  })

  it('still works without the name when the preview is unreachable', async () => {
    nav.params = new URLSearchParams('token=abc123')
    http.post.mockRejectedValue(new Error('Network Error'))
    render(<SetPasswordPage />)
    expect(await screen.findByRole('heading', { name: 'Set your password' })).toBeInTheDocument()
  })
})

describe("the doctor's view of a patient's forms", () => {
  it("shows the onboarding answers (no visit) with this visit's forms, not other visits'", () => {
    wrap(
      <IntakeFormsSection
        appointmentId="apt-1"
        responses={[
          {
            id: 'r-onb',
            templateId: 'tpl-onb',
            appointmentId: null,
            responses: { recordingConsent: 'yes' },
            createdAt: '2026-12-01T10:00:00.000Z',
            template: {
              id: 'tpl-onb',
              name: 'Patient registration',
              scope: 'CLINIC',
              kind: 'ONBOARDING',
            },
          },
          {
            id: 'r-int',
            templateId: 'tpl-int',
            appointmentId: 'apt-1',
            responses: { reason: 'Synthetic' },
            createdAt: '2026-12-02T10:00:00.000Z',
            template: { id: 'tpl-int', name: 'Before your visit', scope: 'CLINIC', kind: 'INTAKE' },
          },
          {
            id: 'r-old',
            templateId: 'tpl-int',
            appointmentId: 'apt-0',
            responses: { reason: 'Older' },
            createdAt: '2026-11-02T10:00:00.000Z',
            template: {
              id: 'tpl-int',
              name: 'Earlier visit form',
              scope: 'CLINIC',
              kind: 'INTAKE',
            },
          },
        ]}
      />
    )
    expect(screen.getByText('Patient registration')).toBeInTheDocument()
    expect(screen.getByText('Onboarding')).toBeInTheDocument()
    expect(screen.getByText('Before your visit')).toBeInTheDocument()
    expect(screen.queryByText('Earlier visit form')).not.toBeInTheDocument()
  })
})

describe("the patient's pre-visit forms (/intake/<appointment>)", () => {
  const generalForm: FormTemplate = {
    id: 'tpl-gen',
    name: 'Before your visit',
    description: null,
    scope: 'CLINIC',
    kind: 'INTAKE',
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    fields: [{ id: 'reason', type: 'text', label: 'Reason for visit', required: true }],
  }

  beforeEach(() => {
    nav.routeParams = { appointmentId: 'appt-1' }
    auth.user = { id: 'p1', role: 'PATIENT' }
    patientApi.getAppointmentById.mockResolvedValue({
      id: 'appt-1',
      clinicId: 'c1',
      clinic: { id: 'c1', name: 'Synthetic Physio' },
    })
    formsApi.getTemplatesForAppointment.mockResolvedValue([generalForm])
    formsApi.submitFormResponse.mockResolvedValue({})
  })

  it('ends on a thank-you, not a silent redirect to the staff console', async () => {
    wrap(<IntakePage />)
    fireEvent.change(await screen.findByLabelText(/Reason for visit/), {
      target: { value: 'Synthetic: a follow-up' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    const done = await screen.findByTestId('intake-done')
    expect(done).toHaveTextContent('Thank you')
    expect(done).toHaveTextContent('Your answers are with Synthetic Physio')
    expect(screen.getByRole('link', { name: 'Go to my appointments' })).toHaveAttribute(
      'href',
      '/account/appointments'
    )
    expect(nav.push).not.toHaveBeenCalled()
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0 })
  })

  it("Skip leads to the patient's own appointments", async () => {
    wrap(<IntakePage />)
    expect(
      await screen.findByRole('link', { name: 'Skip and go to my appointments' })
    ).toHaveAttribute('href', '/account/appointments')
  })
})
