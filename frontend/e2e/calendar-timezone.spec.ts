/**
 * The calendar shows the CLINIC's day, not the viewer's.
 *
 * Every other calendar spec runs the browser in UTC against a UTC-pinned build,
 * so the two zones agree and the suite structurally cannot see this class of
 * bug. Here the browser sits in Los Angeles while the build's display zone stays
 * UTC -- the situation a clinic's staff are actually in when they travel, or
 * when the clinic is not in the zone its people are.
 *
 * Before the fix the page built its fetch window from the BROWSER's midnight
 * (08:00Z in LA) while placing blocks by their clock time in the display zone,
 * so an early visit fell outside the requested window and simply vanished.
 *
 * The window assertions matter more than the visual ones: they are wrong at
 * every hour of the day, whereas a purely visual check only fails during the
 * part of the day when the two windows happen not to overlap.
 */
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, ok } from './mockApi'

test.use({ timezoneId: 'America/Los_Angeles', locale: 'en-US' })

const API = 'http://127.0.0.1:3999/api/v1'
const DR_STONE = { id: 'prov-tz-1', firstName: 'Avery', lastName: 'Stone' }

/** Today's date key in the build's display zone (UTC), which is what we expect. */
function utcTodayKey(): string {
  return new Date().toISOString().slice(0, 10)
}

function utcMidnight(dayOffset = 0): string {
  const d = new Date(`${utcTodayKey()}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() + dayOffset)
  return d.toISOString()
}

/** 07:00 UTC today: inside the 06:00-21:00 grid, but BEFORE LA's midnight. */
function earlyVisit() {
  const start = new Date(`${utcTodayKey()}T07:00:00.000Z`)
  return {
    id: 'tz-a1',
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + 30 * 60_000).toISOString(),
    status: 'CONFIRMED',
    timezone: 'UTC',
    mode: 'IN_PERSON',
    provider: DR_STONE,
    patient: { id: 'pat-tz', name: 'Early Bird' },
    service: { id: 'svc-tz', name: 'Consult' },
    location: { id: 'loc-tz', name: 'Main' },
  }
}

async function installCalendar(page: Page, appointments: unknown[]) {
  const queries: string[] = []
  await page.route(`${API}/**`, async (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fallback()
    const url = new URL(req.url())
    const path = url.pathname.replace(/^\/api\/v1/, '')
    if (path === '/appointments/calendar') {
      queries.push(url.search)
      return ok(route, { appointments })
    }
    if (path === '/providers') {
      return ok(route, { providers: [{ ...DR_STONE, isActive: true }] })
    }
    if (path === '/locations') {
      return ok(route, { locations: [{ id: 'loc-tz', name: 'Main', timezone: 'UTC' }] })
    }
    return route.fallback()
  })
  return queries
}

async function openCalendarAsDoctor(page: Page) {
  await installMockApi(page, {
    role: 'PROVIDER',
    signedIn: true,
    provider: { id: DR_STONE.id, isActive: true },
  })
  const queries = await installCalendar(page, [earlyVisit()])
  await page.goto('/dashboard/calendar')
  await expect(page).toHaveURL(/\/dashboard\/calendar$/)
  return queries
}

test('the day view asks for the clinic day, not the browser day', async ({ page }) => {
  const queries = await openCalendarAsDoctor(page)

  await page.getByRole('button', { name: 'Day', exact: true }).click()
  await expect.poll(() => queries.filter((q) => q.includes('start=')).length).toBeGreaterThan(0)

  const last = new URLSearchParams(queries[queries.length - 1]!)
  // Pre-fix these were the browser's midnights, i.e. 08:00Z, every day of the year.
  expect(last.get('start')).toBe(utcMidnight(0))
  expect(last.get('end')).toBe(utcMidnight(1))

  // And the consequence: a visit before LA midnight is inside the clinic day.
  await expect(page.getByLabel(/Early Bird at /)).toHaveCount(1)
})

test('the week view asks Monday to Monday in the clinic zone', async ({ page }) => {
  const queries = await openCalendarAsDoctor(page)

  // The calendar opens on Week, so the first request is already the week window.
  await expect.poll(() => queries.length).toBeGreaterThan(0)
  const first = new URLSearchParams(queries[0]!)
  const start = first.get('start')!
  const end = first.get('end')!

  // Both ends are clinic midnights, exactly seven days apart.
  expect(start).toMatch(/T00:00:00\.000Z$/)
  expect(end).toMatch(/T00:00:00\.000Z$/)
  expect(new Date(end).getTime() - new Date(start).getTime()).toBe(7 * 24 * 60 * 60 * 1000)
  // Weeks start Monday.
  expect(new Date(start).getUTCDay()).toBe(1)

  await expect(page.getByLabel(/Early Bird at /)).toHaveCount(1)
})

test('the day header reads the clinic date, not the browser date', async ({ page }) => {
  await openCalendarAsDoctor(page)
  await page.getByRole('button', { name: 'Day', exact: true }).click()

  // In LA it is still the previous date at this instant for part of the day; the
  // header must follow the clinic's calendar, which is what the blocks follow.
  // The day view's header is the long form, e.g. "Dec 13".
  const clinicDate = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${utcTodayKey()}T12:00:00Z`))
  await expect(page.getByText(clinicDate, { exact: true }).first()).toBeVisible()
})
