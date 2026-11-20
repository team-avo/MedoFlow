/**
 * CTO-37: reads tokens written by the first Google integration's own crypto.
 *
 * That scheme was `enc:v1:<iv>:<tag>:<ciphertext>` (AES-256-GCM, no AAD, no key
 * id) keyed by GOOGLE_TOKEN_ENCRYPTION_KEY, and when that variable was unset it
 * silently stored the token in PLAINTEXT, production included. Tokens are now
 * sealed by the shared field-encryption extension (`fle:v1:`), which brings a
 * key id, rotation and the column name as AAD.
 *
 * `isSealed()` only recognises `fle:v1:`, so an old value travels through the
 * extension untouched and arrives here verbatim. This converts it on read, so
 * no migration backfill is needed and a half-migrated deployment still works:
 *
 *   plaintext        -> returned as is (already open)
 *   enc:v1:...       -> decrypted with the old key
 *   fle:v1:(enc:...) -> the extension already opened the outer envelope, so
 *                       the inner legacy value lands here and is decrypted
 *
 * Every write goes through Prisma, so a converted value is re-sealed with the
 * active key the next time the row is updated. Delete this file once
 * GOOGLE_TOKEN_ENCRYPTION_KEY is gone from every environment.
 */
import crypto from 'crypto'

const LEGACY_PREFIX = 'enc:v1:'

const legacyKey = (): Buffer | null => {
  const key = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY?.trim()
  if (!key) return null
  if (!/^[0-9a-fA-F]{64}$/.test(key)) return null
  return Buffer.from(key, 'hex')
}

/**
 * The usable token, or null when there is none. A legacy value that cannot be
 * decrypted (its key is gone) returns null rather than a corrupt string, so
 * the caller treats the connection as needing a reconnect instead of sending
 * Google a ciphertext.
 */
export const openLegacyToken = (value: string | null | undefined): string | null => {
  if (!value) return null
  if (!value.startsWith(LEGACY_PREFIX)) return value

  const key = legacyKey()
  if (!key) return null

  const parts = value.slice(LEGACY_PREFIX.length).split(':')
  if (parts.length !== 3) return null
  const [ivB64, tagB64, dataB64] = parts as [string, string, string]
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'))
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    return null
  }
}

/** True when a stored value still uses the retired scheme. */
export const isLegacyToken = (value: string | null | undefined): boolean =>
  typeof value === 'string' && value.startsWith(LEGACY_PREFIX)
