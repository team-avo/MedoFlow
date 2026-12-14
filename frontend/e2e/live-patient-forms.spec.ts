/**
 * F1: LIVE front-end ↔ back-end check of patient forms (no mocks). Opt-in:
 * runs only when E2E_LIVE_API is set, against the real API (Postgres with
 * RLS and field encryption on) and a frontend built with NEXT_PUBLIC_API_URL
 * pointing at it. Synthetic data from backend/scripts/seed-e2e-live.ts. See
 * development-log-docs/f1-patient-forms-WALKTHROUGH-AND-VERIFICATION.md.
 *
 *   E2E_LIVE_API=http://127.0.0.1:4302 E2E_LIVE_SEED='<seed json>' \
 *   E2E_LIVE_PASSWORD=<password used for the seed> E2E_EXTERNAL_SERVER=1 \
 *   pnpm exec playwright test e2e/live-patient-forms.spec.ts
 *
 * The front desk adds a phone-only walk-in and books them now; the doctor's
 * room says the onboarding form is missing; "Send to patient" (no SMS or
 * e-mail set up here) hands over the link; the walk-in sets up an account
 * from it, answers Yes to recording, and the room opens with consent. The
 * doctor sets their intake form to 45 minutes; the walk-in answers it for
 * their next visit, and the doctor sees both forms on the visit.
 *
 * Manual test round: the visit page warns before the room; the link and the
 * pre-visit forms have no marketing chrome; each ends on a "Thank you" in view.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const LIVE = process.env.E2E_LIVE_API
const seed = LIVE
  ? (JSON.parse(process.env.E2E_LIVE_SEED ?? '{}') as {
      clinicId: string
      serviceId: string
      providerId: string
      emails: { admin: string; provider: string; patient: string }
    })
  : null
const PASSWORD = process.env.E2E_LIVE_PASSWORD ?? ''
const SUFFIX = Date.now().toString(36)
const WALKIN_NAME = `Sam Walkin ${SUFFIX}`
const WALKIN_EMAIL = `walkin.${SUFFIX}@example.test`
const WALKIN_PASSWORD = `Synthetic-Walkin-${SUFFIX}`

test.describe.configure({ mode: 'serial' })
test.skip(!LIVE, 'live check: set E2E_LIVE_API (see the F1 walkthrough)')
test.use({ timezoneId: 'UTC', locale: 'en-US' })

const shared = { patientId: '', firstVisit: '', secondVisit: '', link: '' }

async function apiAs(request: APIRequestContext, email: string, password = PASSWORD) {
  const res = await request.post(`${LIVE}/api/v1/auth/login`, { data: { email, password } })
  expect(res.status(), await res.text()).toBe(200)
  const token = (await res.json()).data.accessToken as string
  return async (method: 'GET' | 'POST' | 'PUT', path: string, data?: unknown) => {
    const r = await request.fetch(`${LIVE}/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(data ? { data } : {}),
    })
    return { status: r.status(), body: await r.json() }
  }
}

async function signIn(page: Page, email: string, password: string, returnUrl: string) {
  await page.goto(`/?auth=login&returnUrl=${encodeURIComponent(returnUrl)}`)
  await page.getByLabel(/email/i).first().fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(returnUrl.replace(/[/?]/g, '\\$&')))
}

const book = async (staff: Awaited<ReturnType<typeof apiAs>>, patientId: string, start: Date) => {
  const res = await staff('POST', '/appointments', {
    providerId: seed!.providerId,
    serviceId: seed!.serviceId,
    patientId,
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + 30 * 60_000).toISOString(),
    bookingSource: 'WALK_IN',
  })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return res.body.data.appointment.id as string
}

test('front desk adds a phone-only walk-in and books them now', async ({ request }) => {
  const staff = await apiAs(request, seed!.emails.admin)
  const created = await staff('POST', '/patients', { name: WALKIN_NAME, phone: '+15555550177' })
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  shared.patientId = created.body.data.patient.id
  shared.firstVisit = await book(staff, shared.patientId, new Date(Date.now() + 3 * 60_000))
})

test('the room waits for the onboarding form; Send to patient hands over the link', async ({
  page,
}) => {
  const visit = `/dashboard/provider/appointments/${shared.firstVisit}`
  await signIn(page, seed!.emails.provider, PASSWORD, visit)
  // Said on the visit page, before the doctor clicks in.
  await expect(page.getByTestId('onboarding-pending')).toBeVisible()
  await page.getByRole('link', { name: 'Enter Consultation Room' }).click()
  const gate = page.getByTestId('onboarding-gate')
  await expect(gate.getByText('Onboarding form not completed')).toBeVisible()
  await gate.getByRole('button', { name: 'Send to patient' }).click()
  // No SMS or SMTP on this API: the link comes back to staff.
  const linkBox = page.getByLabel('Onboarding form link')
  await expect(linkBox).toHaveValue(/\/forms\/open\?t=[0-9a-f]{64}$/)
  shared.link = await linkBox.inputValue()
})

test('the walk-in sets up their account from the link and answers Yes to recording', async ({
  page,
}) => {
  const referers: string[] = []
  const urls: string[] = []
  page.on('request', (r) => {
    urls.push(r.url())
    const ref = r.headers()['referer']
    if (ref) referers.push(ref)
  })
  const token = new URL(shared.link).searchParams.get('t')!
  await page.goto(`/forms/open?t=${token}`)
  await expect(page.getByRole('heading', { name: `Hi ${WALKIN_NAME}` })).toBeVisible()
  await page.getByLabel('Your e-mail').fill(WALKIN_EMAIL)
  await page.getByLabel('Choose a password').fill(WALKIN_PASSWORD)
  await page.getByLabel('Confirm password').fill(WALKIN_PASSWORD)
  await page.getByRole('button', { name: 'Set up my account' }).click()

  await page.getByLabel(/Do you agree/).selectOption('yes')
  await page.getByLabel(/existing medical conditions/i).selectOption('no')
  await page.getByRole('button', { name: 'Submit' }).click()
  await expect(page.getByText('Thank you')).toBeInViewport()
  for (const chrome of ['Start free trial', 'Clinic login', 'Pricing', 'Cart'])
    await expect(page.getByText(chrome, { exact: true })).toHaveCount(0)

  // Opening the link again: already done.
  await page.goto(`/forms/open?t=${token}`)
  await expect(page.getByText('Already done')).toBeVisible()

  expect(referers.filter((r) => r.includes(token))).toEqual([])
  for (const u of urls) {
    expect(decodeURIComponent(u)).not.toContain('Walkin')
    if (!u.includes('/forms/open?t=')) expect(u).not.toContain(token)
  }
})

test('the room opens, with recording consent from the form', async ({ page, request }) => {
  const room = `/dashboard/provider/appointments/${shared.firstVisit}/consultation`
  await signIn(page, seed!.emails.provider, PASSWORD, room)
  await expect(page.getByTestId('consult-controls')).toBeVisible()
  await expect(page.getByText('Patient registration')).toBeVisible()

  const doctor = await apiAs(request, seed!.emails.provider)
  const res = await doctor('POST', `/appointments/${shared.firstVisit}/consultation/start`, {})
  expect(res.body.data.session.consentStatus).toBe('GRANTED')
})

test('the doctor sends their intake form 45 minutes before visits', async ({ page }) => {
  await signIn(page, seed!.emails.provider, PASSWORD, '/dashboard/provider/intake-form')
  await expect(page.getByRole('heading', { name: 'My intake form' })).toBeVisible()
  await page.getByRole('combobox', { name: 'How long before the visit' }).click()
  await page.getByRole('option', { name: '45 minutes before' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Intake form saved')).toBeVisible()
})

test("the walk-in answers the doctor's intake form for their next visit; the doctor sees it", async ({
  page,
  request,
}) => {
  const staff = await apiAs(request, seed!.emails.admin)
  const tomorrow = new Date()
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)
  tomorrow.setUTCHours(10, 0, 0, 0)
  shared.secondVisit = await book(staff, shared.patientId, tomorrow)

  await signIn(page, WALKIN_EMAIL, WALKIN_PASSWORD, `/intake/${shared.secondVisit}`)
  // The visit's forms one after another: the doctor's intake form, and the
  // seed's general clinic form.
  const doctors = page.getByLabel(/What would you like to discuss/)
  const general = page.getByLabel('Reason for visit')
  const done = page.getByTestId('intake-done')
  for (let i = 0; i < 3; i++) {
    await expect(doctors.or(general).or(done)).toBeVisible()
    if (await done.isVisible()) break
    if (await doctors.isVisible()) {
      await doctors.fill('Synthetic: follow-up on sleep')
    } else {
      await general.fill('Synthetic: general form')
      await page.getByLabel('I consent to treatment').check()
    }
    await page.getByRole('button', { name: 'Submit' }).click()
    await page.waitForTimeout(500)
  }
  // A thank-you in view, then the patient's own appointments (not the staff console).
  await expect(done).toContainText('Thank you')
  await expect(done).toBeInViewport()
  await expect(done.getByRole('link', { name: 'Go to my appointments' })).toHaveAttribute(
    'href',
    '/account/appointments'
  )
  await expect(page.getByText('Start free trial', { exact: true })).toHaveCount(0)

  await page.context().clearCookies()
  await signIn(
    page,
    seed!.emails.provider,
    PASSWORD,
    `/dashboard/provider/appointments/${shared.secondVisit}`
  )
  await expect(page.getByText('Before your visit')).toBeVisible()
  await expect(page.getByText('Patient registration')).toBeVisible()
  await page.getByText('Before your visit').click()
  await expect(page.getByText('Synthetic: follow-up on sleep')).toBeVisible()
})
