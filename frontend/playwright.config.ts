import { defineConfig, devices } from '@playwright/test'

/**
 * Browser end-to-end tests (F0.2.1 idle logoff, F0.2.2 MFA enrol + challenge,
 * F1.1–F1.3 booking, waitlist, recurring series, cancel/reschedule).
 *
 * They drive the production build of the app in Chromium. The API is
 * simulated per test by e2e/mockApi.ts (stateful auth, verifies real RFC 6238
 * TOTP codes) and e2e/schedulingMock.ts (stateful scheduling), so the suite
 * needs no database and runs the same in CI. The real backend behaviour
 * behind these screens is covered by the backend integration suites
 * (authSafeguards.int.test.ts, scheduling.int.test.ts).
 *
 *   pnpm test:e2e                     build + start on :4310, run (CI, Linux/macOS)
 *   E2E_SKIP_BUILD=1 pnpm test:e2e    reuse the last e2e build
 *   Windows: Playwright cannot stop its server there, so run it yourself,
 *     terminal 1: NEXT_PUBLIC_API_URL=http://127.0.0.1:3999 NEXT_PUBLIC_APP_URL=http://127.0.0.1:4310 \
 *                 pnpm run build && pnpm test:e2e:serve
 *     terminal 2: E2E_EXTERNAL_SERVER=1 pnpm test:e2e
 */
const PORT = 4310
export const E2E_API_URL = 'http://127.0.0.1:3999'

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Kept false on purpose: several specs build state across the tests in one
  // file (the scheduling and site mocks), so tests within a file stay in order.
  // Different files, though, share nothing but the read-only server, so they
  // run side by side: that is wall-clock (and billed CI minutes) for free.
  fullyParallel: false,
  workers: process.env.CI ? 4 : '50%',
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    // E2E_BASE_URL (with E2E_EXTERNAL_SERVER=1): drive another running app,
    // e.g. the dev server of the Component 8 manual test on localhost:3000.
    baseURL: process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // E2E_EXTERNAL_SERVER=1: a server is already running on PORT (started by hand).
  webServer: process.env.E2E_EXTERNAL_SERVER
    ? undefined
    : {
        // One-process server (scripts/e2e-server.js), so Playwright can stop it on
        // every OS: `next start` forks a child that outlives it on Windows.
        command: process.env.E2E_SKIP_BUILD
          ? `node scripts/e2e-server.js ${PORT}`
          : `node node_modules/next/dist/bin/next build --webpack && node scripts/e2e-server.js ${PORT}`,
        url: `http://127.0.0.1:${PORT}`,
        timeout: 600_000,
        // Never reuse: a stale server would test an old build.
        reuseExistingServer: false,
        gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
        // NEXT_PUBLIC_APP_URL: clinic hosts (<label>.localhost:4310) bounce
        // through the app origin for the session handoff (booking-handoff.spec).
        env: {
          NEXT_PUBLIC_API_URL: E2E_API_URL,
          NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${PORT}`,
          // The clinic's display zone is inlined at build time, so without this
          // it came from whatever .env.local the developer happened to have (or,
          // in CI where there is none, the runner's system zone). It was UTC on
          // both by accident, which is exactly why no test could catch visits
          // being drawn in the browser's zone instead of the clinic's.
          //
          // Pinned to UTC on purpose: the specs build their fixtures with
          // setUTCHours, so a non-UTC build would push them outside the grid's
          // 06:00-21:00 window. calendar-timezone.spec.ts creates the mismatch
          // from the browser side instead, with timezoneId.
          NEXT_PUBLIC_DISPLAY_TIMEZONE: process.env.E2E_DISPLAY_TIMEZONE ?? 'UTC',
          NEXT_TELEMETRY_DISABLED: '1',
        },
      },
})
