/**
 * CTO-37: boot checks for the Google Calendar connection.
 *
 * Two things are fatal in production, both about data leaving MedoFlow:
 *
 *  - GOOGLE_CALENDAR_PHI_POLICY must say out loud that only minimal details
 *    are written (the ADR 0007 gate, reused). Google is not BAA-covered here,
 *    so an operator has to assert the policy rather than inherit it silently.
 *  - GOOGLE_TOKEN_ENCRYPTION_KEY must be gone. It keyed the retired `enc:v1:`
 *    token scheme, which stored tokens in plaintext when unset. Its presence
 *    means the deploy was never migrated to field encryption.
 *
 * The missing-credentials case is only a warning (raised next to the store
 * connections in envValidation): an unconfigured calendar shows "not set up".
 */
import type { EnvProblem } from '../../config/envValidation'

export const MINIMAL_NO_PHI = 'minimal-no-phi'

export const googleCalendarConfigProblems = (
  env: NodeJS.ProcessEnv = process.env
): EnvProblem[] => {
  const problems: EnvProblem[] = []
  const fatal = (message: string) => problems.push({ fatal: true, message })
  const warn = (message: string) => problems.push({ fatal: false, message })

  const configured = Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim())
  const policy = env.GOOGLE_CALENDAR_PHI_POLICY?.trim()

  if (env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim()) {
    const message =
      'GOOGLE_TOKEN_ENCRYPTION_KEY is set but no longer used: Google tokens are sealed by FIELD_ENCRYPTION_KEYS. Remove it once existing connections have been read once.'
    if (env.NODE_ENV === 'production') fatal(message)
    else warn(message)
  }

  if (configured && policy !== MINIMAL_NO_PHI) {
    const message = `GOOGLE_CALENDAR_PHI_POLICY must be "${MINIMAL_NO_PHI}" to sync appointments to Google. MedoFlow writes times only, never a patient name (ADR 0009).`
    if (env.NODE_ENV === 'production') fatal(message)
    else warn(message)
  }

  const horizon = env.GOOGLE_BUSY_HORIZON_DAYS?.trim()
  if (horizon && !(Number(horizon) >= 1 && Number(horizon) <= 365)) {
    warn('GOOGLE_BUSY_HORIZON_DAYS must be a number of days between 1 and 365: using 60')
  }

  return problems
}
