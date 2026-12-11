/**
 * F2: which channels carry patient notifications, and the boot checks.
 *
 * `MESSAGING_CHANNELS` is an ordered, comma-separated list ("sms,email").
 * The first configured channel that can reach the recipient wins; `log` is
 * always available last, so nothing breaks on a machine with no credentials.
 *
 * `MESSAGING_PHI_POLICY` must say out loud that bodies carry no clinical
 * detail, mirroring the Google Calendar and video gates: Twilio is not
 * BAA-covered by default, and an SMS sits unencrypted on a lock screen. An
 * operator asserts the policy rather than inheriting it silently.
 */
import type { EnvProblem } from '../../config/envValidation'
import type { ChannelId } from './types'

export const MINIMAL_NO_PHI = 'minimal-no-phi'
export const DEFAULT_CHANNELS: ChannelId[] = ['sms', 'email']

const KNOWN: ChannelId[] = ['sms', 'email', 'log']

/** The configured order, invalid names dropped. `log` is appended by the picker. */
export const configuredChannels = (env: NodeJS.ProcessEnv = process.env): ChannelId[] => {
  const raw = env.MESSAGING_CHANNELS?.trim()
  if (!raw) return DEFAULT_CHANNELS
  const picked = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is ChannelId => (KNOWN as string[]).includes(s))
  return picked.length > 0 ? picked : DEFAULT_CHANNELS
}

export const smsConfigured = (env: NodeJS.ProcessEnv = process.env): boolean =>
  Boolean(
    env.TWILIO_ACCOUNT_SID?.trim() && env.TWILIO_AUTH_TOKEN?.trim() && env.TWILIO_FROM?.trim()
  )

export const messagingConfigProblems = (env: NodeJS.ProcessEnv = process.env): EnvProblem[] => {
  const problems: EnvProblem[] = []
  const fatal = (message: string) => problems.push({ fatal: true, message })
  const warn = (message: string) => problems.push({ fatal: false, message })

  const raw = env.MESSAGING_CHANNELS?.trim()
  if (raw) {
    const unknown = raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s && !(KNOWN as string[]).includes(s))
    if (unknown.length > 0) {
      warn(
        `MESSAGING_CHANNELS has unknown channel(s): ${unknown.join(', ')}. Known channels: ${KNOWN.join(', ')}`
      )
    }
  }

  // Half-configured SMS warns and degrades, as a half-configured store does.
  const sid = env.TWILIO_ACCOUNT_SID?.trim()
  const token = env.TWILIO_AUTH_TOKEN?.trim()
  const from = env.TWILIO_FROM?.trim()
  if ([sid, token, from].some(Boolean) && !(sid && token && from)) {
    warn(
      'TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM must be set together: SMS cannot be sent'
    )
  }

  if (smsConfigured(env) && env.MESSAGING_PHI_POLICY?.trim() !== MINIMAL_NO_PHI) {
    const message = `MESSAGING_PHI_POLICY must be "${MINIMAL_NO_PHI}" to send patient SMS. MedoFlow sends the clinic name, a time and a link, never a service name or clinical detail (ADR 0009).`
    if (env.NODE_ENV === 'production') fatal(message)
    else warn(message)
  }

  return problems
}
