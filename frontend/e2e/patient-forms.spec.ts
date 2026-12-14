/**
 * F1: patient forms in the browser (mock API).
 *
 *  - The consultation room shows "Onboarding form not completed"; the doctor
 *    fills it in with the patient and the room opens.
 *  - "Send to patient" with nothing set up to send hands the link over.
 *  - The form link: a walk-in sets up their account (greeted by name), is
 *    signed in, answers the form once and is thanked. The token never leaves
 *    in a Referer, and no patient detail is in any URL.
 *  - A doctor's own intake form: questions and lead time.
 *  - The set-password page greets the person by name.
 *  - Manual test round: the link page has no marketing chrome and its
 *    "Thank you" is in view on a phone; the scribe console shows the
 *    onboarding card before "Start", not a toast after it.
 */
import { expect, test, type Page } from '@playwright/test'
import { fail, installMockApi, ok, STAFF_EMAIL, STAFF_PASSWORD } from './mockApi'
import { installScribeMock, JOIN_TOKEN, VISIT_ID } from './scribeMock'
import { expectNoSeriousA11yViolations } from './helpers'

test.use({ timezoneId: 'UTC', locale: 'en-US' })

const API = 'http://127.0.0.1:3999/api/v1'
const APPOINTMENT_ID = 'appt-f1-e2e'
const CONSULT_ID = 'consult-f1-e2e'
const PATIENT_ID = 'patient-f1-e2e'
const TOKEN = 'b'.repeat(64)
const VISIT_START = new Date(Date.now() + 5 * 60_000)

const CONSENT_FIELD = {
  id: 'recordingConsent',
  type: 'select',
  label:
    'Do you agree to your consultations being recorded so your clinician can write their notes?',
  required: true,
  options: [
    { value: 'yes', label: 'Yes, I agree' },
    { value: 'no', label: 'No, do not record' },
  ],
}
const ONBOARDING = {
  id: 'tpl-onb-e2e',
  name: 'Patient registration',
  description: 'Filled once, before your first visit.',
  scope: 'CLINIC',
  kind: 'ONBOARDING',
  isActive: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  fields: [{ id: 'allergies', type: 'text', label: 'Any allergies?' }, CONSENT_FIELD],
}

const session = (consentStatus: string) => ({
  id: CONSULT_ID,
  clinicId: 'clinic-e2e',
  appointmentId: APPOINTMENT_ID,
  providerId: 'prov-e2e-1',
  patientId: PATIENT_ID,
  status: 'READY',
  recordingStatus: 'NOT_STARTED',
  consentStatus,
  consentGrantedAt: null,
  joinToken: JOIN_TOKEN,
  recordingUrl: null,
  transcriptText: null,
  transcriptStatus: 'NONE',
  aiScribeSessionId: null,
  meetingRoomUrl: null,
  meetingRoomName: null,
  startedAt: null,
  endedAt: null,
  errorMessage: null,
  createdAt: VISIT_START.toISOString(),
  updatedAt: VISIT_START.toISOString(),
  appointment: {
    id: APPOINTMENT_ID,
    startTime: VISIT_START.toISOString(),
    endTime: new Date(VISIT_START.getTime() + 30 * 60_000).toISOString(),
    mode: 'IN_PERSON',
  },
  provider: { id: 'prov-e2e-1', firstName: 'Avery', lastName: 'Stone' },
  patient: { id: PATIENT_ID, name: 'Synthetic Patient' },
})

/** The room for a patient whose onboarding form isn't done yet. */
async function roomWithoutOnboarding(page: Page) {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true })
  await installScribeMock(page)
  const state = { onboarded: false, answers: null as unknown, sends: 0 }
  await page.route(`${API}/**`, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fallback()
    const key = `${req.method()} ${new URL(req.url()).pathname.replace(/^\/api\/v1/, '')}`
    if (key === `POST /appointments/${APPOINTMENT_ID}/consultation/start`)
      return state.onboarded
        ? ok(route, { session: session('GRANTED') })
        : fail(
            route,
            403,
            'onboarding_incomplete',
            'Onboarding form not completed. The patient needs to fill it in before the consultation.'
          )
    if (key === `GET /consultations/${CONSULT_ID}`)
      return ok(route, { session: session('GRANTED') })
    if (key === `GET /forms/onboarding/appointment/${APPOINTMENT_ID}`)
      return ok(route, {
        appointmentId: APPOINTMENT_ID,
        patientId: PATIENT_ID,
        status: {
          required: true,
          completed: state.onboarded,
          completedAt: null,
          consent: null,
          responseId: null,
        },
        template: ONBOARDING,
      })
    if (key === `POST /forms/onboarding/patient/${PATIENT_ID}`) {
      state.answers = req.postDataJSON()
      state.onboarded = true
      return ok(route, { response: { id: 'r1', createdAt: '' } })
    }
    if (key === `POST /forms/onboarding/patient/${PATIENT_ID}/send`) {
      state.sends += 1
      return ok(route, {
        channel: 'log',
        sent: false,
        link: `http://127.0.0.1:4310/forms/open?t=${TOKEN}`,
      })
    }
    if (key.startsWith('GET /forms/patient/')) return ok(route, { responses: [] })
    return route.fallback()
  })
  return state
}

test('the room waits for the onboarding form; "Fill in now" opens it', async ({ page }) => {
  const state = await roomWithoutOnboarding(page)
  await page.goto(`/dashboard/provider/appointments/${APPOINTMENT_ID}/consultation`)
  const gate = page.getByTestId('onboarding-gate')
  await expect(gate.getByText('Onboarding form not completed')).toBeVisible()
  await expectNoSeriousA11yViolations(page, '[data-testid="onboarding-gate"]')

  await gate.getByRole('button', { name: 'Fill in now' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel(/Do you agree/).selectOption('yes')
  await dialog.getByRole('button', { name: "Save the patient's answers" }).click()

  await expect(page.getByTestId('consult-controls')).toBeVisible()
  expect(state.answers).toMatchObject({ responses: { recordingConsent: 'yes' } })
})

test('"Send to patient" with no text or e-mail set up hands the link over', async ({ page }) => {
  const state = await roomWithoutOnboarding(page)
  await page.goto(`/dashboard/provider/appointments/${APPOINTMENT_ID}/consultation`)
  await page.getByRole('button', { name: 'Send to patient' }).click()
  await expect(page.getByLabel('Onboarding form link')).toHaveValue(
    `http://127.0.0.1:4310/forms/open?t=${TOKEN}`
  )
  await expect(page.getByText(/nothing was sent/)).toBeVisible()
  expect(state.sends).toBe(1)
})

test('a walk-in sets up their account from the link and answers the form once', async ({
  page,
}) => {
  await installMockApi(page, { role: 'PATIENT' })
  // A phone: where a long form pushed "Thank you" off-screen.
  await page.setViewportSize({ width: 375, height: 640 })
  const calls: string[] = []
  const referers: string[] = []
  const urls: string[] = []
  page.on('request', (r) => {
    urls.push(r.url())
    const ref = r.headers()['referer']
    if (ref) referers.push(ref)
  })
  let activated = false
  let submitted: unknown = null
  await page.route(`${API}/form-links/**`, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fallback()
    const path = new URL(req.url()).pathname.replace(/^\/api\/v1/, '')
    calls.push(path)
    const body = req.postDataJSON() as Record<string, string>
    expect(body.token).toBe(TOKEN)
    if (path === '/form-links/preview')
      return ok(route, {
        clinicName: 'Synthetic Physio',
        kind: 'ONBOARDING',
        status: submitted ? 'completed' : 'open',
        startsAt: null,
        timezone: null,
        needsAccountSetup: !activated,
        needsEmail: !activated,
        ...(activated ? {} : { name: 'Sam Synthetic' }),
      })
    if (path === '/form-links/activate') {
      expect(body.email).toBe(STAFF_EMAIL)
      activated = true
      return ok(route, { email: STAFF_EMAIL })
    }
    if (path === '/form-links/open')
      return ok(route, {
        clinicId: 'clinic-e2e',
        clinicName: 'Synthetic Physio',
        kind: 'ONBOARDING',
        appointmentId: null,
        startsAt: null,
        timezone: null,
        template: ONBOARDING,
      })
    if (path === '/form-links/submit') {
      submitted = body
      return ok(route, { responseId: 'r1', kind: 'ONBOARDING' })
    }
    return route.fallback()
  })

  await page.goto(`/forms/open?t=${TOKEN}`)
  await expect(page.getByRole('heading', { name: 'Hi Sam Synthetic' })).toBeVisible()
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer')
  // A private form, not the marketing site: no sign-up offers or store around it.
  for (const chrome of ['Start free trial', 'Clinic login', 'Pricing'])
    await expect(page.getByText(chrome, { exact: true })).toHaveCount(0)

  await page.getByLabel('Your e-mail').fill(STAFF_EMAIL)
  await page.getByLabel('Choose a password').fill(STAFF_PASSWORD)
  await page.getByLabel('Confirm password').fill(STAFF_PASSWORD)
  await page.getByRole('button', { name: 'Set up my account' }).click()

  await page.getByLabel(/Do you agree/).selectOption('no')
  await page.getByRole('button', { name: 'Submit' }).click()
  await expect(page.getByText('Thank you')).toBeVisible()
  await expect(page.getByText('Thank you')).toBeInViewport()
  expect(submitted).toMatchObject({ responses: { recordingConsent: 'no' } })
  expect(calls).toEqual([
    '/form-links/preview',
    '/form-links/activate',
    '/form-links/open',
    '/form-links/submit',
  ])

  // The token travels only in this page's own address and request bodies.
  expect(referers.filter((r) => r.includes(TOKEN))).toEqual([])
  for (const u of urls) {
    expect(u).not.toContain('Sam')
    expect(u).not.toContain('recordingConsent')
    if (!u.startsWith('http://127.0.0.1:4310/forms/open')) expect(u).not.toContain(TOKEN)
  }
})

test('an expired form link says so', async ({ page }) => {
  await installMockApi(page)
  await page.route(`${API}/form-links/preview`, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : ok(route, {
          clinicName: 'Synthetic Physio',
          kind: 'INTAKE',
          status: 'expired',
          startsAt: null,
          timezone: null,
          needsAccountSetup: false,
          needsEmail: false,
        })
  )
  await page.goto(`/forms/open?t=${TOKEN}`)
  await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible()
  await expect(page.getByText('Ask Synthetic Physio to send you a new one.')).toBeVisible()
})

test("a doctor sets their own intake form's questions and lead time", async ({ page }) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true })
  let saved: Record<string, unknown> | null = null
  const template = {
    id: 'tpl-int-e2e',
    name: 'Before your visit',
    description: null,
    scope: 'CLINIC',
    kind: 'INTAKE',
    providerId: 'prov-e2e-1',
    leadMinutes: 30,
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    fields: [
      {
        id: 'reason',
        type: 'textarea',
        label: 'What would you like to discuss at this visit?',
        required: true,
      },
    ],
  }
  await page.route(`${API}/forms/my-intake`, (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fallback()
    if (req.method() === 'PUT') {
      saved = req.postDataJSON()
      return ok(route, { template: { ...template, ...saved } })
    }
    return ok(route, { template })
  })
  await page.goto('/dashboard/provider/intake-form')
  await expect(page.getByRole('heading', { name: 'My intake form' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Intake form' })).toBeVisible()

  await page.getByRole('combobox', { name: 'How long before the visit' }).click()
  await page.getByRole('option', { name: '45 minutes before' }).click()
  await page.getByRole('button', { name: 'Add question' }).click()
  await page.getByPlaceholder('Field 2').fill('How have you been sleeping?')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Intake form saved')).toBeVisible()
  expect(saved).toMatchObject({ leadMinutes: 45, isActive: true })
  expect((saved!.fields as { label: string }[]).map((f) => f.label)).toEqual([
    'What would you like to discuss at this visit?',
    'How have you been sleeping?',
  ])
})

test('the set-password page greets the person by name', async ({ page }) => {
  await installMockApi(page)
  await page.goto('/set-password?token=synthetic')
  await expect(
    page.getByRole('heading', { name: 'Hi Synthetic Invitee, set your password' })
  ).toBeVisible()
  await page.goto('/set-password?token=expired')
  await expect(page.getByText(/This link is invalid or has expired/)).toBeVisible()
})

test('the scribe console asks for the onboarding form before "Start", with a way on', async ({
  page,
}) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true })
  await installScribeMock(page)
  const appointmentId = 'appt-scribe-e2e'
  let onboarded = false
  await page.route(`${API}/**`, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fallback()
    const key = `${req.method()} ${new URL(req.url()).pathname.replace(/^\/api\/v1/, '')}`
    // No scribe session yet for this visit.
    if (key === `GET /ai-scribe/session/visit/${VISIT_ID}`) return ok(route, { session: null })
    if (key === `GET /forms/onboarding/appointment/${appointmentId}`)
      return ok(route, {
        appointmentId,
        patientId: PATIENT_ID,
        status: {
          required: true,
          completed: onboarded,
          completedAt: null,
          consent: onboarded ? 'yes' : null,
          responseId: null,
        },
        template: ONBOARDING,
      })
    if (key === `POST /forms/onboarding/patient/${PATIENT_ID}`) {
      onboarded = true
      return ok(route, { response: { id: 'r1', createdAt: '' } })
    }
    return route.fallback()
  })

  await page.goto(`/dashboard/provider/visits/${VISIT_ID}/scribe`)
  const gate = page.getByTestId('onboarding-gate')
  await expect(gate.getByText('Onboarding form not completed')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Start documentation session' })).toHaveCount(0)

  await gate.getByRole('button', { name: 'Fill in now' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel(/Do you agree/).selectOption('yes')
  await dialog.getByRole('button', { name: "Save the patient's answers" }).click()
  await expect(page.getByRole('button', { name: 'Start documentation session' })).toBeVisible()
  await expect(page.getByTestId('onboarding-gate')).toHaveCount(0)
})
