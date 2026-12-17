import rateLimit, { ipKeyGenerator } from 'express-rate-limit'

/**
 * Login rate limiter: 5 failed attempts per 15 minutes per IP.
 * Brute-force defense: counts only failures so legit users who mistype once
 * or twice don't burn the budget.
 *
 * In production this should use a Redis store so limits survive restarts
 * and work across multiple API instances.
 */
export const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  // Shared by /login, /mfa/verify, /mfa/enable|disable, /change-password,
  // /register and /set-password: one failure budget per IP. Clinic signup has
  // its own bucket (signupRateLimit) so a mistyped signup form doesn't lock
  // the same person out of logging in.
  // AUTH_RATE_LIMIT_MAX overrides the default of 5 (read per request).
  max: () => Number(process.env.AUTH_RATE_LIMIT_MAX) || 5,
  standardHeaders: true, // Return rate-limit headers (RateLimit-*)
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many attempts. Please try again in 15 minutes.',
  },
  skipSuccessfulRequests: true, // Only count failed requests toward the limit
})

/**
 * Clinic signup (POST /tenants/signup): 10 attempts per hour per IP,
 * successful ones included: each success creates a whole tenant, so this
 * caps how many clinics one address can create. SIGNUP_RATE_LIMIT_MAX
 * overrides (raise it for a demo rehearsal).
 */
export const signupRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: () => Number(process.env.SIGNUP_RATE_LIMIT_MAX) || 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many sign-up attempts. Please try again in an hour.',
  },
})

/**
 * Refresh-token rate limiter: separate, more permissive bucket.
 *
 * Why: /refresh-token legitimately 401s when called with no/expired cookie
 * (e.g. right after logout, or in dev with HMR re-rendering auth providers).
 * Those 401s aren't brute-force attempts on a password, so they should NOT
 * share the /login 5-per-15-min budget. We still rate-limit to prevent abuse,
 * just at a sensible ceiling.
 */
export const refreshRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: () => Number(process.env.REFRESH_RATE_LIMIT_MAX) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many refresh attempts. Please slow down.',
  },
})

/**
 * General API rate limiter: 200 requests per minute per IP.
 */
export const apiRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many requests. Please slow down.',
  },
})

/**
 * Public look-ups that reveal whether an account exists (e.g.
 * /public/patients/check). 30 per 15 minutes per IP slows enumeration
 * without affecting a real booking flow (B0.1.4).
 */
export const publicLookupRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: () => Number(process.env.PUBLIC_LOOKUP_RATE_LIMIT_MAX) || 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many requests. Please try again later.',
  },
})

/**
 * Public storefront/booking routes called straight from browsers (B8.5):
 * 300 per minute per IP. PUBLIC_API_RATE_LIMIT_MAX overrides.
 */
export const publicApiRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: () => Number(process.env.PUBLIC_API_RATE_LIMIT_MAX) || 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please slow down.' },
})

/**
 * Clinic-site rendering (B8.5). The frontend Worker calls these on behalf of
 * every visitor, so requests arrive from a handful of Cloudflare IPs, the
 * ceiling is deliberately high and the real protection is caching
 * (s-maxage + ETag). SITE_RENDER_RATE_LIMIT_MAX overrides.
 */
export const siteRenderRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: () => Number(process.env.SITE_RENDER_RATE_LIMIT_MAX) || 1200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please slow down.' },
})

/**
 * Website contact form (B8.5): 5 enquiries per 10 minutes per IP, a real
 * visitor sends one. SITE_LEAD_RATE_LIMIT_MAX overrides.
 */
export const siteLeadRateLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: () => Number(process.env.SITE_LEAD_RATE_LIMIT_MAX) || 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many messages. Please try again later or call the clinic.',
  },
})

/**
 * Live captions (WS2): one request per audio segment while recording. The
 * client adapts the segment length down to ~2 s (CTO-41), so one consult is up
 * to ~30 a minute; 90 leaves room for retries and a restarted recording in the
 * same window. LIVE_TRANSCRIPT_RATE_LIMIT_MAX overrides.
 *
 * `code` lets the client tell our throttle from the AI vendor's, which arrives
 * as a 503 `ai_rate_limited` instead (services/ai/errors.ts).
 */
export const liveTranscriptRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: () => Number(process.env.LIVE_TRANSCRIPT_RATE_LIMIT_MAX) || 90,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip ?? '')),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    code: 'rate_limited',
    message: 'Too many live caption requests. Please slow down.',
    error: 'Too many live caption requests. Please slow down.',
  },
})

/**
 * NPPES look-ups while filling in the application (CTO-29): 30 per minute per
 * signed-in owner. NPI_LOOKUP_RATE_LIMIT_MAX overrides.
 */
export const npiLookupRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: () => Number(process.env.NPI_LOOKUP_RATE_LIMIT_MAX) || 30,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip ?? '')),
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many NPI look-ups. Wait a minute and try again.' },
})

/**
 * F11: Remind patient, on an unpaid visit. Keyed on the staff member AND the
 * appointment together, so chasing several patients in a busy clinic is fine
 * while texting one patient ten times is not. A repeat press is meant to
 * re-send: chasing is the feature. The limit is on how fast.
 *
 * PAYMENT_REMINDER_RATE_LIMIT_MAX overrides.
 */
export const paymentReminderRateLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: () => Number(process.env.PAYMENT_REMINDER_RATE_LIMIT_MAX) || 3,
  keyGenerator: (req) =>
    req.user?.id
      ? `user:${req.user.id}:appointment:${String(req.params.id ?? 'none')}`
      : ipKeyGenerator(req.ip ?? ''),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    code: 'rate_limited',
    message: 'That patient has just been reminded. Try again in a few minutes.',
    error: 'That patient has just been reminded. Try again in a few minutes.',
  },
})
