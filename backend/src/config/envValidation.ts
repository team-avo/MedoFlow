import { getIsolationMode } from './tenantContext'
import { jwtSecretWeakness } from '../utils/tokenUtils'
import { getAuditRetentionYears, MIN_AUDIT_RETENTION_YEARS } from '../services/auditService'
import { isSecretBoxConfigured } from '../utils/secretBox'
import { getSseMode, isS3Configured } from '../services/fileStorage/s3Driver'
import { fieldEncryptionConfigProblem } from './fieldKeys'
import { patientFilesBucket } from '../services/fileStorage'
import { domainProviderName } from '../site/config'
import { scribeEgressProblems } from '../services/ai/egressPolicy'
import { videoConfigProblems } from '../services/jaasService'
import { usageAnalyticsConfigProblems } from '../services/usageAnalytics/config'
import { googleCalendarConfigProblems } from '../services/googleCalendar/config'
import { messagingConfigProblems } from '../services/messaging/config'

/**
 * Configuration problems found at boot. `fatal` entries stop a production
 * boot; outside production they are printed as warnings so local
 * development keeps working.
 */
export interface EnvProblem {
  fatal: boolean
  message: string
}

export const collectEnvProblems = (env: NodeJS.ProcessEnv = process.env): EnvProblem[] => {
  const problems: EnvProblem[] = []
  const fatal = (message: string) => problems.push({ fatal: true, message })
  const warn = (message: string) => problems.push({ fatal: false, message })

  for (const name of ['DATABASE_URL', 'JWT_SECRET', 'CORS_ORIGIN']) {
    if (!env[name]) fatal(`${name} is required`)
  }

  // B0.2.1: signing-secret strength (current and, during rotation, previous).
  const weak = jwtSecretWeakness(env.JWT_SECRET)
  if (env.JWT_SECRET && weak) fatal(`JWT_SECRET ${weak}. Generate one with: openssl rand -hex 32`)
  if (env.JWT_SECRET_PREVIOUS) {
    const weakPrev = jwtSecretWeakness(env.JWT_SECRET_PREVIOUS)
    if (weakPrev) fatal(`JWT_SECRET_PREVIOUS ${weakPrev}`)
  }

  // B0.1.1: tenant isolation must be enforcing.
  if (getIsolationMode() !== 'enforce') {
    fatal(
      `TENANT_ISOLATION_MODE is "${env.TENANT_ISOLATION_MODE}"; it must be "enforce" (or unset, which defaults to enforce)`
    )
  }

  // B0.1.3: RLS must be applied by the app (the role check runs after connect).
  if ((env.TENANT_RLS ?? 'on').toLowerCase() === 'off') {
    fatal('TENANT_RLS=off disables Postgres row-level security; remove it')
  }

  // B0.3.6: audit retention.
  const years = getAuditRetentionYears()
  if (!(years >= MIN_AUDIT_RETENTION_YEARS)) {
    fatal(`AUDIT_RETENTION_YEARS must be ≥ ${MIN_AUDIT_RETENTION_YEARS} (HIPAA §164.316(b)(2))`)
  }

  // B0.2.2: MFA needs its encryption key; without it MFA endpoints answer 503.
  if (!isSecretBoxConfigured()) {
    warn('MFA_ENCRYPTION_KEY is not set (64 hex chars): staff MFA enrolment is unavailable')
  }

  // B3.1: patient files live in object storage, reached only through
  // presigned URLs. Local disk is ephemeral on the host and unencrypted.
  if (!isS3Configured(env)) {
    fatal(
      'S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY are not set: patient files would be written to local disk'
    )
  }
  try {
    getSseMode(env)
  } catch (e) {
    fatal((e as Error).message)
  }

  // B3.2: transcripts, SOAP notes and intake answers are sealed with
  // field-level encryption; production refuses to store them in the clear.
  const fieldKeyProblem = fieldEncryptionConfigProblem(env)
  if (fieldKeyProblem) fatal(fieldKeyProblem)

  // B8.2: public URLs must be https once the app is on real domains.
  for (const name of ['FRONTEND_URL', 'BACKEND_URL', 'APP_URL']) {
    const v = env[name]
    if (v && !/^https:\/\//.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(v)) {
      fatal(`${name} must be an https:// URL (got "${v}")`)
    }
  }
  try {
    if (domainProviderName(env) === 'cloudflare' && (!env.CF_API_TOKEN || !env.CF_ZONE_ID)) {
      fatal('DOMAIN_PROVIDER=cloudflare needs CF_API_TOKEN and CF_ZONE_ID')
    }
    // CTO-38: clinic domains on the Cloudflare Pages project.
    if (domainProviderName(env) === 'pages' && (!env.CF_PAGES_API_TOKEN || !env.CF_ACCOUNT_ID)) {
      fatal('DOMAIN_PROVIDER=pages needs CF_PAGES_API_TOKEN and CF_ACCOUNT_ID')
    }
  } catch (e) {
    fatal((e as Error).message)
  }
  if (!env.SITE_PREVIEW_SECRET) {
    warn(
      'SITE_PREVIEW_SECRET is not set: website preview links are signed with a key derived from JWT_SECRET'
    )
  }
  // B8.5: website images are public; they must never share the PHI bucket.
  if (env.SITE_ASSETS_BUCKET && env.SITE_ASSETS_BUCKET === patientFilesBucket(env)) {
    fatal(
      'SITE_ASSETS_BUCKET must differ from the patient-files bucket (website images are public)'
    )
  }
  if (isS3Configured(env) && (!env.SITE_ASSETS_BUCKET || !env.SITE_ASSETS_PUBLIC_BASE_URL)) {
    warn(
      'SITE_ASSETS_BUCKET / SITE_ASSETS_PUBLIC_BASE_URL are not set: website image uploads are disabled'
    )
  }

  // B2.7 / FR-13: the AI scribe may only send PHI to BAA-covered hosts.
  for (const p of scribeEgressProblems(env)) problems.push(p)

  // Video consultations (8x8 JaaS) carry PHI: complete config, and a BAA
  // decision in production.
  for (const p of videoConfigProblems(env)) problems.push(p)

  // CTO-39: usage analytics goes to PostHog without a BAA, so it must be
  // declared no-PHI and must hash staff ids.
  for (const p of usageAnalyticsConfigProblems(env)) problems.push(p)

  // CTO-40: store connections for catalog import. Each OAuth provider needs
  // both halves of its app credentials; without them that provider shows
  // "not set up" and file import still works.
  for (const [id, secret] of [
    ['SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET'],
    ['SQUARE_APP_ID', 'SQUARE_APP_SECRET'],
    // CTO-37: a doctor's Google Calendar connection. Unset means the feature
    // shows "not set up", the same as an unconfigured store, so this warns.
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  ] as const) {
    if (!!env[id]?.trim() !== !!env[secret]?.trim()) {
      warn(`${id} and ${secret} must be set together: that store cannot be connected`)
    }
  }
  for (const p of googleCalendarConfigProblems(env)) problems.push(p)

  // F2: patient SMS. Half-configured warns and degrades to email or the
  // log channel; sending real SMS in production needs the PHI policy said
  // out loud, because Twilio is not BAA-covered by default.
  for (const p of messagingConfigProblems(env)) problems.push(p)
  if (env.SQUARE_ENV && !['sandbox', 'production'].includes(env.SQUARE_ENV.trim().toLowerCase())) {
    warn('SQUARE_ENV must be "sandbox" or "production"')
  }
  if (
    env.NODE_ENV === 'production' &&
    env.SQUARE_APP_ID &&
    env.SQUARE_ENV?.trim().toLowerCase() !== 'production'
  ) {
    warn('SQUARE_ENV is not "production": Square connections use the sandbox')
  }

  if (!env.STRIPE_SECRET_KEY && !env.STRIPE_SECRET) {
    warn('STRIPE_SECRET_KEY is not set: Stripe payment features will not function')
  }
  if (!env.STRIPE_WEBHOOK_SECRET) {
    warn(
      'STRIPE_WEBHOOK_SECRET is not set: Stripe webhook signature verification is DISABLED. ' +
        'Any party can send spoofed webhook events. Set this before accepting live payments.'
    )
  }
  // CTO-10: the retype-the-clinic-name step is demo-only. Off in production
  // unless ONBOARDING_CONFIRM_NAME=on; any other value is a typo.
  const confirmName = env.ONBOARDING_CONFIRM_NAME?.trim().toLowerCase()
  if (confirmName && confirmName !== 'on' && confirmName !== 'off') {
    warn('ONBOARDING_CONFIRM_NAME must be "on" or "off"; using the default for this environment')
  }
  if (!env.ALERT_WEBHOOK_URL) {
    warn('ALERT_WEBHOOK_URL is not set: security alerts go to the log stream only')
  }
  return problems
}

/**
 * Boot validation. Fails fast in production on any fatal problem; prints
 * everything as a warning elsewhere.
 */
export const validateProductionEnv = (): void => {
  const isProduction = process.env.NODE_ENV === 'production'
  const problems = collectEnvProblems()
  for (const p of problems) {
    console.warn(`[${p.fatal && isProduction ? 'FATAL' : 'WARN'}] ${p.message}`)
  }
  if (isProduction && problems.some((p) => p.fatal)) {
    console.error('[FATAL] Refusing to start: fix the configuration problems above.')
    process.exit(1)
  }
}

/**
 * B0.1.3: after the database connects: RLS only engages when the app role
 * is neither superuser nor BYPASSRLS. Fatal in production.
 */
export const validateDatabaseRole = (info: {
  role: string
  superuser: boolean
  bypassRls: boolean
}): void => {
  if (!info.superuser && !info.bypassRls) {
    console.warn(`[db] connected as "${info.role}"; row-level security is enforced`)
    return
  }
  const message =
    `DATABASE_URL connects as "${info.role}" (${info.superuser ? 'superuser' : 'BYPASSRLS'}), ` +
    'so Postgres row-level security does not apply. Connect as the medoflow_app role ' +
    '(see development-log-docs/backend-foundation-B0-WALKTHROUGH-AND-VERIFICATION.md) and keep the owner ' +
    'role in MIGRATION_DATABASE_URL.'
  if (process.env.NODE_ENV === 'production') {
    console.error(`[FATAL] ${message}`)
    process.exit(1)
  }
  console.warn(`[WARN] ${message}`)
}
