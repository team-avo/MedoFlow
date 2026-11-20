/**
 * CTO-37: the OAuth `state` for a doctor's Google Calendar connection. Same
 * shape as storeConnections/state.ts, with its own key namespace:
 *
 *   base64url(JSON payload) "." base64url(HMAC-SHA256(payload))
 *
 * It replaces the unsigned base64 `{userId, clinicId}` the first Google
 * integration used, which could be forged to point a fresh consent at another
 * user's row. It holds no secrets and carries no return path (the browser
 * keeps that in sessionStorage, so it never has to be trusted here).
 */
import crypto from 'crypto'

export const STATE_TTL_MS = 10 * 60 * 1000

export interface CalendarStatePayload {
  clinicId: string
  userId: string
  nonce: string
  exp: number
}

let devKey: Buffer | undefined

function stateKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const secret = env.GOOGLE_OAUTH_STATE_SECRET || env.JWT_SECRET
  if (secret) return crypto.createHash('sha256').update(`google-calendar:${secret}`).digest()
  return (devKey ??= crypto.randomBytes(32))
}

const sign = (body: string) =>
  crypto.createHmac('sha256', stateKey()).update(body).digest('base64url')

export function signState(
  p: Omit<CalendarStatePayload, 'nonce' | 'exp'>,
  now: number = Date.now()
): string {
  const payload: CalendarStatePayload = {
    ...p,
    nonce: crypto.randomBytes(12).toString('base64url'),
    exp: now + STATE_TTL_MS,
  }
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${body}.${sign(body)}`
}

/** The payload, or null when the state is forged, altered or expired. */
export function verifyState(state: unknown, now: number = Date.now()): CalendarStatePayload | null {
  if (typeof state !== 'string' || state.length > 2_000) return null
  const [body, mac, extra] = state.split('.')
  if (!body || !mac || extra !== undefined) return null
  const want = Buffer.from(sign(body))
  const got = Buffer.from(mac)
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as CalendarStatePayload
    if (typeof p.exp !== 'number' || p.exp < now) return null
    if (typeof p.clinicId !== 'string' || typeof p.userId !== 'string') return null
    return p
  } catch {
    return null
  }
}
