/**
 * Stateful stand-in for the MedoFlow API, installed with page.route(). It
 * implements the auth contract the app depends on, login (+ MFA challenge),
 * refresh cookie, /auth/me, logout, MFA setup/enable, and verifies real
 * RFC 6238 TOTP codes, so the browser flow is exercised exactly as against
 * the backend. Every other API call gets an empty success response.
 * Synthetic data only.
 */
import type { Page, Route } from '@playwright/test'
import { createHmac, randomBytes } from 'node:crypto'

export const STAFF_EMAIL = 'frontdesk.e2e@example.test'
export const STAFF_PASSWORD = 'Synthetic-E2E-Pass-2026'

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function base32Encode(buf: Buffer): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

function base32Decode(s: string): Buffer {
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const c of s.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | B32.indexOf(c)
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

/** RFC 6238 TOTP, SHA-1, 30 s step, 6 digits (same parameters as the backend). */
export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)))
  const h = createHmac('sha1', base32Decode(secret)).update(counter).digest()
  const offset = h[h.length - 1]! & 0xf
  const bin = (h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000
  return String(bin).padStart(6, '0')
}

export interface MockState {
  mfaEnabled: boolean
  secret: string | null
  pendingSecret: string | null
  sessionLive: boolean
  /**
   * Page origins holding a refresh cookie. A real browser keeps the cookie per
   * top-level site (Partitioned / SameSite), so a clinic's own domain starts
   * without one even while the app origin is signed in (WS1 handoff).
   */
  cookieOrigins: Set<string>
  /** The patient's profile phone (PATCH /auth/me changes it). */
  phone: string | null
  /**
   * F19: the prices this clinician is responsible for. Mutated by
   * PUT /providers/me/services/:serviceId, so a save is read back.
   */
  providerServices: MockProviderService[]
  /** F11: the payment reminders sent, newest last, as "appointmentId". */
  reminders: string[]
  /** F11: the clinic's own payment settings, written by PUT /clinics/current. */
  collectPaymentBeforeVisit: boolean
  paymentLinkLeadHours: number | null
  /** CTO-37: the doctor's Google Calendar connection. */
  googleCalendar: {
    connected: boolean
    /** Set to 'denied' to make the next consent come back ?error=access_denied. */
    nextConsent: 'granted' | 'denied'
  }
  calls: string[]
}

/** F19: one row of GET /providers/me/services. */
export interface MockProviderService {
  id: string
  serviceId: string
  priceOverride: string | null
  followUpPriceOverride: string | null
  service: {
    id: string
    name: string
    duration: number
    defaultPrice: string
    followUpPrice: string | null
    discipline: { id: string; name: string } | null
  }
}

const mockProviderServices = (): MockProviderService[] => [
  {
    id: 'ps-e2e-1',
    serviceId: 'svc-e2e-1',
    priceOverride: null,
    followUpPriceOverride: null,
    service: {
      id: 'svc-e2e-1',
      name: 'Initial consultation',
      duration: 30,
      defaultPrice: '120.00',
      followUpPrice: '80.00',
      discipline: { id: 'disc-e2e', name: 'General' },
    },
  },
  {
    id: 'ps-e2e-2',
    serviceId: 'svc-e2e-2',
    priceOverride: '200.00',
    followUpPriceOverride: null,
    service: {
      id: 'svc-e2e-2',
      name: 'Extended review',
      duration: 60,
      defaultPrice: '180.00',
      followUpPrice: null,
      discipline: { id: 'disc-e2e', name: 'General' },
    },
  },
]

/** The shape GET /integrations/google/status returns. Never holds a token. */
function googleStatus(state: MockState) {
  if (!state.googleCalendar.connected) return { connected: false, configured: true }
  return {
    connected: true,
    status: 'CONNECTED',
    email: 'doctor.calendar@example.test',
    calendarId: 'primary',
    tokenExpiry: new Date(Date.now() + 3600_000).toISOString(),
    lastSyncedAt: null,
    needsReconnect: false,
    configured: true,
  }
}

/** The app origin the e2e build is served on (or E2E_BASE_URL's). */
export const E2E_APP_ORIGIN = new URL(process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4310').origin
/** The one-time code the handoff mock hands out. */
export const E2E_HANDOFF_CODE = 'handoff-code-e2e-0123456789'

export const ok = (route: Route, data: unknown, extra: Record<string, string> = {}) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: corsHeaders(route, extra),
    body: JSON.stringify({ success: true, message: 'ok', data }),
  })

export const fail = (route: Route, status: number, code: string, message: string) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: corsHeaders(route),
    body: JSON.stringify({ success: false, code, message }),
  })

export function corsHeaders(route: Route, extra: Record<string, string> = {}) {
  const origin = route.request().headers()['origin'] ?? 'http://127.0.0.1:4310'
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, authorization, x-medoflow-client',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    ...extra,
  }
}

export type MockRole =
  | 'FRONT_DESK'
  | 'SUPER_ADMIN'
  | 'PATIENT'
  | 'PROVIDER'
  | 'MARKETING'
  | 'PLATFORM_ADMIN'

/** The signed-in identity per role (synthetic). Patient values double as the PHI probe. */
export const MOCK_USERS: Record<MockRole, { id: string; name: string; email: string }> = {
  FRONT_DESK: { id: 'user-e2e-1', name: 'Synthetic Front Desk', email: STAFF_EMAIL },
  SUPER_ADMIN: { id: 'user-e2e-admin', name: 'Synthetic Admin', email: 'admin.e2e@example.test' },
  PATIENT: { id: 'patient-e2e-1', name: 'Quinn Marlowe', email: 'quinn.marlowe@example.test' },
  PROVIDER: { id: 'user-e2e-provider', name: 'Avery Stone', email: 'provider.e2e@example.test' },
  MARKETING: { id: 'user-e2e-marketing', name: 'Rowan Hale', email: 'marketing.e2e@example.test' },
  PLATFORM_ADMIN: {
    id: 'user-e2e-platform',
    name: 'Sam Ortiz',
    email: 'platform.e2e@example.test',
  },
}

export interface MockOnboarding {
  tenant: Record<string, unknown>
  clinicProfile: {
    practiceCompletedAt: string | null
    practitionersCompletedAt: string | null
  } | null
}

export async function installMockApi(
  page: Page,
  opts: {
    idleTimeoutMinutes?: number
    role?: MockRole
    /** Start with a live session (the refresh cookie exchange succeeds on load). */
    signedIn?: boolean
    /** Override the signed-in name/email/clinic name, e.g. long values for layout checks. */
    identity?: { name?: string; email?: string; clinicName?: string }
    /** The patient's phone on file (default 555-0142; null = none yet). */
    phone?: string | null
    /** A just-signed-up clinic: onboarding and terms not done yet (WS4). */
    newClinic?: boolean
    /**
     * Live clinic-onboarding state, read on every /auth/me: a spec mutates it
     * from its own /onboarding/** routes (tenant fields and clinicProfile).
     */
    onboarding?: MockOnboarding
    /** The user's own Provider record (a provider, or the owner-doctor, CTO-14). */
    provider?: { id: string; isActive: boolean } | null
    /** The clinic's brand colours (CTO-28 console accent). */
    brand?: { primaryColor: string | null; secondaryColor: string | null } | null
    /** CTO-37: start the run with a calendar already connected. */
    googleCalendarConnected?: boolean
    /** CTO-37: 'denied' makes Google's consent screen refuse. */
    googleConsent?: 'granted' | 'denied'
  } = {}
) {
  const state: MockState = {
    mfaEnabled: false,
    secret: null,
    pendingSecret: null,
    sessionLive: opts.signedIn ?? false,
    cookieOrigins: new Set(opts.signedIn ? [E2E_APP_ORIGIN] : []),
    phone: opts.phone === undefined ? '555-0142' : opts.phone,
    providerServices: mockProviderServices(),
    reminders: [],
    collectPaymentBeforeVisit: false,
    paymentLinkLeadHours: null,
    googleCalendar: {
      connected: opts.googleCalendarConnected ?? false,
      nextConsent: opts.googleConsent ?? 'granted',
    },
    calls: [],
  }
  const idleTimeoutMinutes = opts.idleTimeoutMinutes ?? 15
  const role: MockRole = opts.role ?? 'FRONT_DESK'
  const user = () => ({
    ...MOCK_USERS[role],
    ...(opts.identity?.name ? { name: opts.identity.name } : {}),
    ...(opts.identity?.email ? { email: opts.identity.email } : {}),
    ...(role === 'PATIENT' ? { phone: state.phone } : {}),
    role,
    clinicId: 'clinic-e2e',
    permissions: [],
    // Skip the first-run product tour overlay.
    hasSeenTour: true,
    hasSeenPatientTour: true,
    tourCompletedAt: '2026-01-01T00:00:00.000Z',
    mfaEnabled: state.mfaEnabled,
    provider: opts.provider ?? null,
    clinic: {
      id: 'clinic-e2e',
      name: opts.identity?.clinicName ?? 'Synthetic Clinic',
      tenant: {
        id: 'tenant-e2e',
        name: 'Synthetic Tenant',
        onboardingCompletedAt: opts.newClinic ? null : '2026-01-01T00:00:00.000Z',
        onboardingStep: opts.newClinic ? 0 : 9,
        termsAcceptedAt: opts.newClinic ? null : '2026-01-01T00:00:00.000Z',
        termsVersion: '1',
        verificationStatus: opts.newClinic ? 'PENDING_REVIEW' : 'APPROVED',
        submittedForReviewAt: null,
        reviewNotes: null,
        brand: opts.brand ?? null,
        ...(opts.onboarding?.tenant ?? {}),
      },
      clinicProfile: opts.onboarding
        ? opts.onboarding.clinicProfile
        : opts.newClinic
          ? null
          : {
              practiceCompletedAt: '2026-01-01T00:00:00.000Z',
              practitionersCompletedAt: '2026-01-01T00:00:00.000Z',
            },
    },
  })
  const issue = (route: Route) => {
    state.sessionLive = true
    state.cookieOrigins.add(route.request().headers()['origin'] ?? E2E_APP_ORIGIN)
    return ok(
      route,
      { accessToken: `access-${Date.now()}`, user: user() },
      { 'set-cookie': 'refreshToken=e2e; Path=/; HttpOnly; SameSite=Lax' }
    )
  }

  await page.route('http://127.0.0.1:3999/**', async (route) => {
    const req = route.request()
    const method = req.method()
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: corsHeaders(route) })
    const path = new URL(req.url()).pathname.replace(/^\/api\/v1/, '')
    state.calls.push(`${method} ${path}`)
    const body = (req.postDataJSON?.() ?? {}) as Record<string, string>
    const authed = state.sessionLive && !!req.headers()['authorization']

    // Paths carrying an id cannot be switched on, so they come first.

    // F19: the clinician's own prices. A save names one price; the key left
    // out is left alone, exactly as the server does it.
    const priceSave = method === 'PUT' && /^\/providers\/me\/services\/[^/]+$/.test(path)
    if (priceSave) {
      if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
      const serviceId = path.split('/').pop()!
      const row = state.providerServices.find((ps) => ps.serviceId === serviceId)
      if (!row) return fail(route, 404, 'not_found', 'Not found')
      const patch = body as unknown as Record<string, number | null | undefined>
      for (const key of ['priceOverride', 'followUpPriceOverride'] as const) {
        if (!(key in patch)) continue
        const value = patch[key]
        row[key] = value === null || value === undefined ? null : Number(value).toFixed(2)
      }
      return ok(route, { providerService: row })
    }

    // F11: Remind patient. 'log' with a link back is what a clinic with no SMS
    // or e-mail configured gets, which is the state of the demo.
    if (method === 'POST' && /^\/appointments\/[^/]+\/remind$/.test(path)) {
      if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
      const appointmentId = path.split('/')[2]!
      state.reminders.push(appointmentId)
      return ok(route, {
        channel: 'sms',
        sent: true,
        expiresAt: new Date(Date.now() + 36 * 3_600_000).toISOString(),
      })
    }

    switch (`${method} ${path}`) {
      // F11: the clinic's own row, which the owner's payment settings read.
      case 'GET /clinics/current':
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        return ok(route, {
          clinic: {
            id: 'clinic-e2e',
            name: opts.identity?.clinicName ?? 'Synthetic Clinic',
            email: 'clinic.e2e@example.test',
            subscriptionPlan: 'TRIAL',
            requireOnboardingForm: true,
            collectPaymentBeforeVisit: state.collectPaymentBeforeVisit,
            paymentLinkLeadHours: state.paymentLinkLeadHours,
            launchLocation: null,
            stats: { providerCount: 1, staffCount: 1, locationCount: 1 },
          },
        })
      case 'PUT /clinics/current': {
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        const patch = body as unknown as Record<string, unknown>
        if ('collectPaymentBeforeVisit' in patch) {
          state.collectPaymentBeforeVisit = patch.collectPaymentBeforeVisit === true
        }
        if ('paymentLinkLeadHours' in patch) {
          const value = patch.paymentLinkLeadHours
          state.paymentLinkLeadHours = value === null ? null : Number(value)
        }
        return ok(route, { clinic: { id: 'clinic-e2e' } })
      }
      case 'GET /providers/me/services':
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        return ok(route, { providerServices: state.providerServices })
      case 'POST /auth/login':
        if (body.email !== STAFF_EMAIL || body.password !== STAFF_PASSWORD) {
          return fail(route, 401, 'invalid_credentials', 'Invalid email or password')
        }
        if (state.mfaEnabled) return ok(route, { mfaRequired: true, mfaToken: 'mfa-challenge-e2e' })
        return issue(route)
      case 'POST /auth/mfa/verify':
        if (body.mfaToken !== 'mfa-challenge-e2e')
          return fail(route, 401, 'mfa_challenge_invalid', 'MFA challenge expired: sign in again')
        if (!state.secret || body.code !== totp(state.secret)) {
          return fail(route, 401, 'mfa_invalid_code', 'Invalid verification code')
        }
        return issue(route)
      case 'POST /auth/refresh-token':
        if (!req.headers()['x-medoflow-client'])
          return fail(route, 403, 'client_header_required', 'Missing client header')
        return state.sessionLive &&
          state.cookieOrigins.has(req.headers()['origin'] ?? E2E_APP_ORIGIN)
          ? ok(route, { accessToken: `access-${Date.now()}` })
          : fail(route, 401, 'session_revoked', 'Session ended')
      case 'POST /auth/logout':
        state.sessionLive = false
        state.cookieOrigins.clear()
        return ok(route, {})
      case 'PATCH /auth/me':
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        if ('phone' in body) state.phone = body.phone || null
        return ok(route, { user: user() })
      // WS1 session handoff (backend services/authHandoffService.ts).
      case 'POST /auth/handoff/start': {
        const back = new URL(String(body.returnUrl))
        back.searchParams.set('handoff', authed && role === 'PATIENT' ? E2E_HANDOFF_CODE : 'none')
        return ok(route, { redirectUrl: back.toString() })
      }
      case 'POST /auth/handoff/exchange':
        if (body.code !== E2E_HANDOFF_CODE || role !== 'PATIENT')
          return fail(route, 401, 'handoff_invalid', 'Invalid or expired sign-in link')
        return issue(route)
      case 'GET /auth/me':
        return authed
          ? ok(route, { user: user(), session: { idleTimeoutMinutes } })
          : fail(route, 401, 'unauthorized', 'Not authenticated')
      case 'GET /auth/session':
        return authed
          ? ok(route, { session: { idleTimeoutMinutes } })
          : fail(route, 401, 'unauthorized', 'Not authenticated')
      case 'POST /auth/mfa/setup': {
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        state.pendingSecret = base32Encode(randomBytes(20))
        return ok(route, {
          secret: state.pendingSecret,
          otpauthUrl: `otpauth://totp/MedoFlow:${encodeURIComponent(STAFF_EMAIL)}?secret=${state.pendingSecret}&issuer=MedoFlow`,
        })
      }
      case 'POST /auth/mfa/enable':
        if (!authed || !state.pendingSecret)
          return fail(route, 400, 'mfa_not_started', 'Start setup first')
        if (body.code !== totp(state.pendingSecret))
          return fail(route, 400, 'mfa_invalid_code', 'Invalid verification code')
        state.secret = state.pendingSecret
        state.pendingSecret = null
        state.mfaEnabled = true
        return ok(route, {
          recoveryCodes: Array.from({ length: 8 }, (_, i) => `e2e0-rc0${i}-${1000 + i}`),
        })
      // Clinic onboarding (an already-approved clinic unless a spec overrides these).
      case 'GET /onboarding/application':
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        return ok(route, {
          clinicName: opts.identity?.clinicName ?? 'Synthetic Clinic',
          verification: { status: 'APPROVED', submittedAt: null, reviewedAt: null, notes: null },
          progress: { practice: true, practitioners: true, agreement: true },
          profile: null,
          location: null,
          agreement: null,
        })
      // ─── CTO-37: Google Calendar ──────────────────────────────────────
      // auth-url points back at our own origin, so the card's real
      // window.location.href assignment is a same-origin navigation
      // Playwright follows. accounts.google.com is never involved.
      case 'GET /integrations/google/auth-url': {
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        const outcome = state.googleCalendar.nextConsent
        const query =
          outcome === 'denied'
            ? 'error=access_denied'
            : 'code=e2e-google-code&state=e2e-signed-state'
        return ok(route, {
          authUrl: `${E2E_APP_ORIGIN}/dashboard/settings/integrations/callback/google-calendar?${query}`,
        })
      }
      case 'POST /integrations/google/connect': {
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        const body = JSON.parse(route.request().postData() ?? '{}') as {
          code?: string
          state?: string
        }
        if (!body.code || !body.state) {
          return fail(route, 400, 'validation_error', 'code and state are required')
        }
        state.googleCalendar.connected = true
        return ok(route, { connection: googleStatus(state) })
      }
      case 'GET /integrations/google/status':
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        return ok(route, { status: googleStatus(state) })
      case 'DELETE /integrations/google/disconnect': {
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        const was = state.googleCalendar.connected
        state.googleCalendar.connected = false
        return ok(route, { disconnected: was, revoked: was })
      }
      case 'POST /integrations/google/busy/refresh':
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        if (!state.googleCalendar.connected) {
          return fail(route, 404, 'google_calendar_not_connected', 'Not connected')
        }
        return ok(route, { refreshed: true, busyWindows: 0 })

      case 'GET /onboarding/status':
        if (!authed) return fail(route, 401, 'unauthorized', 'Not authenticated')
        return ok(route, {
          completedAt: '2026-01-01T00:00:00.000Z',
          step: 6,
          termsAcceptedAt: '2026-01-01T00:00:00.000Z',
          verification: { status: 'APPROVED', submittedAt: null, reviewedAt: null, notes: null },
          application: { practice: true, practitioners: true, agreement: true },
          checklist: {
            brand: true,
            locations: true,
            disciplines: true,
            services: true,
            providers: true,
            availability: false,
            website: false,
            calendar: false,
          },
        })
      case 'POST /auth/set-password/preview':
        // F1: the set-password page greets the person by name.
        return body.token === 'expired'
          ? fail(route, 400, 'bad_request', 'Invalid or expired token')
          : ok(route, { name: 'Synthetic Invitee' })
      default:
        // Anything else the dashboard chrome asks for: an empty, successful answer.
        return authed ? ok(route, {}) : fail(route, 401, 'unauthorized', 'Not authenticated')
    }
  })
  return state
}
