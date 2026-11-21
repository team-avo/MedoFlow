/**
 * CTO-37: remembers where a doctor or owner started a Google consent, so the
 * callback can put them back there.
 *
 * Why sessionStorage and not the OAuth `state`: `state` is minted and verified
 * by the backend as the CSRF check, and widening it into a general-purpose
 * carrier would mean trusting a round-tripped value for routing. The return
 * path never leaves the browser, and is checked against a literal allow-list
 * on the way out, so a tampered value cannot redirect anyone anywhere.
 */
const KEY = 'medoflow.googleReturnTo'

/** Every place a connection can be started from. Nothing else is accepted. */
export const GOOGLE_RETURN_PATHS = [
  '/dashboard/admin',
  '/dashboard',
  '/dashboard/settings/integrations',
] as const

export type GoogleReturnPath = (typeof GOOGLE_RETURN_PATHS)[number]

export const DEFAULT_GOOGLE_RETURN = '/dashboard/settings/integrations'

export function rememberGoogleReturn(path: GoogleReturnPath): void {
  try {
    window.sessionStorage.setItem(KEY, path)
  } catch {
    // Private windows and blocked site data: the callback falls back below.
  }
}

/**
 * The remembered path, or null. Always clears the key, so a reload cannot
 * replay it, and refuses anything not on the allow-list.
 */
export function takeGoogleReturn(): GoogleReturnPath | null {
  let raw: string | null = null
  try {
    raw = window.sessionStorage.getItem(KEY)
    window.sessionStorage.removeItem(KEY)
  } catch {
    return null
  }
  return GOOGLE_RETURN_PATHS.find((p) => p === raw) ?? null
}
