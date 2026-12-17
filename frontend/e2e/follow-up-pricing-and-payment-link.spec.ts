/**
 * F19 + F11 in a real browser, against the mocked API.
 *
 *  - F19: a doctor reaches their own prices from their own sidebar, reads what
 *    the clinic charges beside what they charge, sets a follow-up rate and
 *    sees it saved, and clears one back to the clinic's price. The editor
 *    refuses what the API would refuse without ever calling it.
 *  - F11: the owner's two payment settings sit on the Services screen, and
 *    they are not offered to a doctor.
 *
 * CI does not run these (disabled since 300837d), so they are run locally and
 * the output pasted into the walkthrough.
 */
import { expect, test, type Page } from '@playwright/test'
import { installMockApi, type MockState } from './mockApi'

/**
 * AppTable in mobileCardMode renders the rows twice, once as a table and once
 * as cards, so every row assertion is scoped to the table.
 */
const rows = (page: Page) => page.getByRole('table')

const openProviderPrices = async (page: Page): Promise<MockState> => {
  const state = await installMockApi(page, {
    role: 'PROVIDER',
    signedIn: true,
    provider: { id: 'prov-e2e', isActive: true },
  })
  await page.goto('/dashboard')
  const nav = page.locator('aside nav').first()
  await nav.getByRole('link', { name: 'My services and prices' }).click()
  await expect(page).toHaveURL(/\/dashboard\/provider\/services$/)
  await expect(page.getByRole('heading', { name: 'My services and prices' })).toBeVisible()
  return state
}

test('F19: a doctor reaches their own prices from the sidebar', async ({ page }) => {
  await openProviderPrices(page)

  // What the clinic charges, read beside what they charge.
  const table = rows(page)
  await expect(table.getByText('Initial consultation')).toBeVisible()
  await expect(table.getByText('$120.00', { exact: true })).toBeVisible()
  await expect(table.getByText('$80.00', { exact: true })).toBeVisible()
  // A service with no clinic follow-up price reads as inherited, not blank.
  await expect(table.getByText('Same as first visit')).toBeVisible()
})

test('F19: setting a follow-up rate saves it and reads it back', async ({ page }) => {
  const state = await openProviderPrices(page)

  const table = rows(page)
  await table.getByRole('button', { name: 'My follow-up price for Initial consultation' }).click()
  const field = table.getByLabel('My follow-up price for Initial consultation')
  await field.fill('65.50')
  await table.getByRole('button', { name: 'Save' }).click()

  await expect(table.getByText('$65.50')).toBeVisible()
  expect(state.calls).toContain('PUT /providers/me/services/svc-e2e-1')
  // The clinic's own price was never touched: this screen cannot reach it.
  expect(state.providerServices[0]!.service.followUpPrice).toBe('80.00')
  expect(state.providerServices[0]!.followUpPriceOverride).toBe('65.50')
  // The other price was not named, so it was not sent and not wiped.
  expect(state.providerServices[0]!.priceOverride).toBeNull()
})

test('F19: clearing a price hands it back to the clinic', async ({ page }) => {
  const state = await openProviderPrices(page)

  const table = rows(page)
  await table.getByRole('button', { name: 'My price for Extended review' }).click()
  await table.getByLabel('My price for Extended review').fill('')
  await table.getByRole('button', { name: 'Save' }).click()

  await expect(table.getByText('Clinic price, $180.00')).toBeVisible()
  expect(state.providerServices[1]!.priceOverride).toBeNull()
})

test('F19: the editor refuses what the API would refuse, without calling it', async ({ page }) => {
  const state = await openProviderPrices(page)

  const table = rows(page)
  await table.getByRole('button', { name: 'My price for Initial consultation' }).click()
  const field = table.getByLabel('My price for Initial consultation')

  for (const bad of ['-1', 'abc', '1.234']) {
    await field.fill(bad)
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(table.getByRole('button', { name: 'Save' })).toBeDisabled()
  }
  expect(state.calls.filter((c) => c.startsWith('PUT /providers/me/services'))).toHaveLength(0)
})

test('F11: the owner sets when the clinic takes payment, on the Services screen', async ({
  page,
}) => {
  const state = await installMockApi(page, { role: 'SUPER_ADMIN', signedIn: true })
  await page.goto('/dashboard/services')

  const toggle = page.getByLabel('Ask patients to pay before the visit')
  await expect(toggle).toBeVisible()
  await toggle.click()
  await expect
    .poll(() => state.calls.filter((c) => c === 'PUT /clinics/current'))
    .not.toHaveLength(0)
})

test('F11: a doctor is not offered the clinic payment settings', async ({ page }) => {
  await installMockApi(page, {
    role: 'PROVIDER',
    signedIn: true,
    provider: { id: 'prov-e2e', isActive: true },
  })
  await page.goto('/dashboard/services')
  await expect(page.getByLabel('Ask patients to pay before the visit')).toHaveCount(0)
})
