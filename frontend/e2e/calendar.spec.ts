/**
 * F2: the doctor's calendar in the browser, mocked API.
 *
 *  - a doctor opens Calendar from the sidebar and sees their week;
 *  - two visits in the SAME slot both render, side by side. This is the bug
 *    the old provider-only page had: it used `.find()`, so the second visit
 *    was silently dropped, a calendar that hides a visit is worse than none;
 *  - a visit that does not start on a half-hour boundary is still drawn. The
 *    old grid compared a fractional offset to a row index, so a 09:15 visit
 *    was invisible entirely;
 *  - an admin sees every doctor and can filter to one; a doctor gets no
 *    selector, because they only ever see themselves.
 */
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, ok } from './mockApi'

test.use({ timezoneId: 'UTC', locale: 'en-US' })

const API = 'http://127.0.0.1:3999/api/v1'

const DR_STONE = { id: 'prov-e2e-1', firstName: 'Avery', lastName: 'Stone' }
const DR_OKAFOR = { id: 'prov-e2e-2', firstName: 'Ada', lastName: 'Okafor' }

/**
 * A time on today's date, in UTC.
 *
 * These used to be kept to the middle of the day because the grid only drew
 * 06:00 to 21:00. It now covers the whole day, so any hour is fair game; the
 * end-of-day cases are pinned in tests/components/scheduleGrid.test.tsx,
 * where the offsets can be asserted exactly.
 */
const at = (hour: number, minute = 0) => {
  const d = new Date()
  d.setUTCHours(hour, minute, 0, 0)
  return d
}

const appointment = (
  id: string,
  provider: typeof DR_STONE,
  start: Date,
  minutes = 30,
  patientName = 'Synthetic Patient'
) => ({
  id,
  startTime: start.toISOString(),
  endTime: new Date(start.getTime() + minutes * 60_000).toISOString(),
  status: 'CONFIRMED',
  timezone: 'UTC',
  mode: 'IN_PERSON',
  provider,
  patient: { id: `pat-${id}`, name: patientName },
  service: { id: 'svc-e2e', name: 'Consult' },
  location: { id: 'loc-e2e', name: 'Main' },
})

/** Every appointment the calendar endpoint will answer with. */
async function installCalendar(page: Page, appointments: unknown[]) {
  const queries: string[] = []
  await page.route(`${API}/**`, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fallback()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\/v1/, '')
    if (path === '/appointments/calendar') {
      queries.push(url.search)
      const wanted = url.searchParams.get('providerId')
      return ok(route, {
        appointments: wanted
          ? (appointments as { provider: { id: string } }[]).filter((a) => a.provider.id === wanted)
          : appointments,
      })
    }
    if (path === '/providers') {
      return ok(route, { providers: [DR_STONE, DR_OKAFOR].map((p) => ({ ...p, isActive: true })) })
    }
    if (path === '/locations') {
      return ok(route, { locations: [{ id: 'loc-e2e', name: 'Main', timezone: 'UTC' }] })
    }
    return route.fallback()
  })
  return queries
}

test('a doctor opens Calendar from the sidebar and sees their day', async ({ page }) => {
  await installMockApi(page, {
    role: 'PROVIDER',
    signedIn: true,
    provider: { id: DR_STONE.id, isActive: true },
  })
  await installCalendar(page, [appointment('a1', DR_STONE, at(9))])

  await page.goto('/dashboard')
  await page.getByRole('link', { name: 'Calendar', exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard\/calendar$/)

  await page.getByRole('button', { name: 'Day', exact: true }).click()
  await expect(page.getByLabel(/Synthetic Patient at /)).toHaveCount(1)
  // A doctor sees only themselves, so there is nothing to choose.
  await expect(page.getByRole('combobox', { name: 'Doctor' })).toHaveCount(0)
})

// Two doctors, one time. This is the real collision: the database's
// Appointment_provider_no_overlap constraint makes two overlapping visits for the
// SAME doctor impossible, so the case the grid has to survive is the admin's
// all-doctors view. (layoutOverlaps is unit-tested on same-provider input too, as
// cheap insurance if that constraint is ever relaxed.)
test('two visits in the same slot both render, side by side', async ({ page }) => {
  await installMockApi(page, { role: 'SUPER_ADMIN', signedIn: true })
  await installCalendar(page, [
    appointment('a1', DR_STONE, at(9), 30, 'Ama Boateng'),
    appointment('a2', DR_OKAFOR, at(9), 30, 'Bo Lindqvist'),
  ])

  await page.goto('/dashboard/calendar')
  await page.getByRole('button', { name: 'Day', exact: true }).click()

  // Both are present: the old grid dropped the second.
  await expect(page.getByLabel(/Ama Boateng at /)).toBeVisible()
  await expect(page.getByLabel(/Bo Lindqvist at /)).toBeVisible()

  // And they do not sit on top of each other.
  const first = await page.getByLabel(/Ama Boateng at /).boundingBox()
  const second = await page.getByLabel(/Bo Lindqvist at /).boundingBox()
  expect(first).toBeTruthy()
  expect(second).toBeTruthy()
  expect(Math.abs(first!.x - second!.x)).toBeGreaterThan(10)
})

test('a visit that does not start on the half hour is still drawn', async ({ page }) => {
  await installMockApi(page, {
    role: 'PROVIDER',
    signedIn: true,
    provider: { id: DR_STONE.id, isActive: true },
  })
  await installCalendar(page, [appointment('a1', DR_STONE, at(9, 15), 20, 'Quarter Past')])

  await page.goto('/dashboard/calendar')
  await page.getByRole('button', { name: 'Day', exact: true }).click()
  await expect(page.getByLabel(/Quarter Past at /)).toBeVisible()
})

test('an admin sees every doctor, and can filter to one', async ({ page }) => {
  await installMockApi(page, { role: 'SUPER_ADMIN', signedIn: true })
  const queries = await installCalendar(page, [
    appointment('a1', DR_STONE, at(9), 30, 'Ama Boateng'),
    appointment('a2', DR_OKAFOR, at(10), 30, 'Bo Lindqvist'),
  ])

  await page.goto('/dashboard/calendar')
  await page.getByRole('button', { name: 'Day', exact: true }).click()

  await expect(page.getByLabel(/Ama Boateng at /)).toBeVisible()
  await expect(page.getByLabel(/Bo Lindqvist at /)).toBeVisible()
  // With every doctor shown, each block says whose it is.
  await expect(page.getByText('Dr. Stone').first()).toBeVisible()

  // The doctor filter is a Radix combobox, not a native <select>.
  await page.getByRole('combobox', { name: 'Doctor' }).click()
  await page.getByRole('option', { name: 'Dr. Okafor' }).click()
  await expect(page.getByLabel(/Bo Lindqvist at /)).toBeVisible()
  await expect(page.getByLabel(/Ama Boateng at /)).toHaveCount(0)
  expect(queries.some((q) => q.includes(`providerId=${DR_OKAFOR.id}`))).toBe(true)
})
