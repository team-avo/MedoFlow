/**
 * F3.4: a past visit offers no consultation room.
 *
 * Khush opened a Dec 8 visit on Dec 9 and the room let him straight in,
 * minting a fresh 24-hour join token for a consultation that was over. The
 * server now refuses it in four places; this is the browser half — the
 * unconditional "Join Virtual Room" buttons on the visit page, which are the
 * most likely route he took.
 *
 * Note what is deliberately NOT locked: the AI Scribe console. Blocking
 * documentation on a past visit would be a worse bug than the one being
 * fixed — notes are routinely written up the next morning.
 */
import { expect, test } from '@playwright/test'
import { installMockApi } from './mockApi'
import { installSchedulingMock, PROVIDERS, utcAt } from './schedulingMock'

test.use({ timezoneId: 'UTC', locale: 'en-US' })

const asDoctor = { id: PROVIDERS[0]!.id, isActive: true }

test("today's visit still offers the consultation room", async ({ page }) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true, provider: asDoctor })
  await installSchedulingMock(page, {
    appointments: [
      {
        id: 'appt-today',
        startTime: utcAt(0, '09:00').toISOString(),
        providerId: PROVIDERS[0]!.id,
      },
    ],
  })

  await page.goto('/dashboard/provider/appointments/appt-today')
  await expect(page.getByRole('link', { name: /Enter Consultation Room/i })).toBeVisible()
  await expect(page.getByText(/Consultation closed/i)).toHaveCount(0)
})

test("yesterday's visit offers no consultation room, and says why", async ({ page }) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true, provider: asDoctor })
  await installSchedulingMock(page, {
    appointments: [
      {
        id: 'appt-yesterday',
        startTime: utcAt(-1, '09:00').toISOString(),
        providerId: PROVIDERS[0]!.id,
      },
    ],
  })

  await page.goto('/dashboard/provider/appointments/appt-yesterday')
  // The page loaded: this is a gate, not a failure.
  await expect(page.getByRole('link', { name: /Enter Consultation Room/i })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Join Virtual Room/i })).toHaveCount(0)
  // The hero button is there but inert, and says what happened.
  await expect(page.getByRole('button', { name: /Consultation closed/i })).toBeDisabled()
  await expect(page.getByText(/This visit has passed/i)).toBeVisible()
  // Writing the note up by hand is still offered: the lock is on the live
  // room only, never on documentation.
  await expect(page.getByText(/still write the note up by hand/i)).toBeVisible()
})

test('a visit last month offers no consultation room either', async ({ page }) => {
  await installMockApi(page, { role: 'PROVIDER', signedIn: true, provider: asDoctor })
  await installSchedulingMock(page, {
    appointments: [
      {
        id: 'appt-old',
        startTime: utcAt(-30, '09:00').toISOString(),
        status: 'COMPLETED',
        providerId: PROVIDERS[0]!.id,
      },
    ],
  })

  await page.goto('/dashboard/provider/appointments/appt-old')
  await expect(page.getByRole('link', { name: /Enter Consultation Room/i })).toHaveCount(0)
  await expect(page.getByText(/This visit has passed/i)).toBeVisible()
})
