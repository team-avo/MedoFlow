/**
 * CTO-37 in the browser (mocked API).
 *
 * The OAuth hop is real: the card assigns `window.location.href` to whatever
 * /auth-url returns, and the mock returns a URL on our own origin, so
 * Playwright follows the navigation into the callback page without ever
 * touching accounts.google.com.
 */
import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { installMockApi } from './mockApi'

const INTEGRATIONS = '/dashboard/settings/integrations'

test('a doctor connects from the dashboard prompt and lands back on the dashboard', async ({
  page,
}) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true })
  await page.goto('/dashboard')

  const prompt = page.getByTestId('connect-calendar-prompt')
  await expect(prompt).toBeVisible()
  // The promise is readable before Google's consent screen, not after.
  await expect(prompt).toContainText('never patient names')

  await prompt.getByRole('button', { name: 'Connect Google Calendar' }).click()

  // Back where they started, with the connection made.
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByTestId('connect-calendar-prompt')).toHaveCount(0)
  // The spent code must not survive in the address bar.
  expect(page.url()).not.toContain('code=')
})

test('"Not now" dismisses the prompt and it stays gone after a reload', async ({ page }) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true })
  await page.goto('/dashboard')

  await page.getByTestId('connect-calendar-prompt').getByRole('button', { name: 'Not now' }).click()
  await expect(page.getByTestId('connect-calendar-prompt')).toHaveCount(0)

  await page.reload()
  await expect(page.getByTestId('connect-calendar-prompt')).toHaveCount(0)
  // Still reachable where a doctor would go looking for it.
  await page.goto(INTEGRATIONS)
  await expect(page.getByRole('button', { name: 'Connect Google Calendar' })).toBeVisible()
})

test('a refused consent returns the doctor with a message, not an error page', async ({ page }) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true, googleConsent: 'denied' })
  await page.goto(INTEGRATIONS)

  await page.getByRole('button', { name: 'Connect Google Calendar' }).click()

  await expect(page).toHaveURL(new RegExp(`${INTEGRATIONS}$`))
  await expect(page.getByTestId('google-calendar-badge')).toHaveText('Not connected')
  expect(page.url()).not.toContain('error=')
})

test('a doctor sees only their calendar on Integrations, never the store section', async ({
  page,
}) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true })
  const storeCalls: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/store-connections')) storeCalls.push(r.url())
  })

  await page.goto(INTEGRATIONS)
  await expect(page.getByRole('heading', { name: 'Google Calendar' })).toBeVisible()
  await expect(page.getByTestId('store-connection')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Connect a store' })).toHaveCount(0)
  // The store query is owner-scoped: a doctor must not fire it and collect 403s.
  expect(storeCalls).toEqual([])

  // axe over the card. One serious violation is tolerated and named rather
  // than hidden: white-on-#0d9488 brand buttons sit at 3.74:1 where 14px
  // normal text needs 4.5:1. That is the app-wide brand token (used by at
  // least nine components, several predating this work), not something this
  // card introduced, and repainting the palette is a CTO-27/28 branding
  // decision. Anything else here is a regression and fails.
  const results = await new AxeBuilder({ page }).include('#google-calendar').analyze()
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join(' ')}`))
    .filter((v) => !v.startsWith('color-contrast .bg-brand'))
  expect(serious).toEqual([])
})

test('an owner sees both the calendar and the stores', async ({ page }) => {
  await installMockApi(page, { role: 'SUPER_ADMIN', signedIn: true })
  await page.goto(INTEGRATIONS)
  await expect(page.getByRole('heading', { name: 'Google Calendar' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect a store' })).toBeVisible()
})

test('a connected doctor can disconnect', async ({ page }) => {
  await installMockApi(page, {
    role: 'PROVIDER',
    signedIn: true,
    googleCalendarConnected: true,
  })
  await page.goto(INTEGRATIONS)

  await expect(page.getByTestId('google-calendar-badge')).toHaveText('Connected')
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByTestId('google-calendar-badge')).toHaveText('Not connected')
})

test("the owner's Quick setup offers the calendar step without blocking progress", async ({
  page,
}) => {
  await installMockApi(page, { role: 'SUPER_ADMIN', signedIn: true })
  await page.goto('/dashboard/admin')

  const panel = page.getByTestId('setup-checklist')
  await expect(panel.getByText('Connect Google Calendar')).toBeVisible()
  // Optional, so it never changes the required count.
  await expect(panel).toContainText('of 8 done')
})
