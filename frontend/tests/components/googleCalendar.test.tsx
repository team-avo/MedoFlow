/**
 * CTO-37 frontend: the connection badge, the doctor's prompt with its snooze
 * rule, and the return-path allow-list.
 */
import { describe, expect, it } from 'vitest'
import { connectionBadge } from '@/components/calendar/GoogleCalendarConnectCard'
import {
  MAX_DISMISSALS,
  readPromptPref,
  shouldShowPrompt,
} from '@/components/calendar/ConnectCalendarPrompt'
import {
  DEFAULT_GOOGLE_RETURN,
  GOOGLE_RETURN_PATHS,
  rememberGoogleReturn,
  takeGoogleReturn,
} from '@/lib/googleCalendarReturn'

const hour = 3600_000

describe('connection badge', () => {
  it('is "Not connected" with no connection', () => {
    expect(connectionBadge(undefined).label).toBe('Not connected')
    expect(connectionBadge({ connected: false }).label).toBe('Not connected')
  })

  it('is "Connected" while the grant is still live', () => {
    expect(
      connectionBadge({
        connected: true,
        tokenExpiry: new Date(Date.now() + hour).toISOString(),
      }).label
    ).toBe('Connected')
  })

  it('is "Needs attention" on a past or missing expiry, or when Google revoked us', () => {
    const past = new Date(Date.now() - hour).toISOString()
    expect(connectionBadge({ connected: true, tokenExpiry: past }).label).toBe('Needs attention')
    expect(connectionBadge({ connected: true, tokenExpiry: null }).label).toBe('Needs attention')
    expect(
      connectionBadge({
        connected: true,
        tokenExpiry: new Date(Date.now() + hour).toISOString(),
        needsReconnect: true,
      }).label
    ).toBe('Needs attention')
  })
})

describe('the prompt only nags so far', () => {
  it('shows when nothing has been stored', () => {
    expect(shouldShowPrompt({})).toBe(true)
  })

  it('stays hidden until the snooze expires, then returns', () => {
    const snoozedUntil = new Date(Date.now() + 7 * 24 * hour).toISOString()
    expect(shouldShowPrompt({ snoozedUntil, dismissals: 1 })).toBe(false)
    // The same preference, read a week later.
    expect(shouldShowPrompt({ snoozedUntil, dismissals: 1 }, Date.now() + 8 * 24 * hour)).toBe(true)
  })

  it('never returns once the doctor has declined three times', () => {
    // A decision, not something to keep asking about. Settings still offers it.
    expect(shouldShowPrompt({ dismissals: MAX_DISMISSALS })).toBe(false)
    expect(
      shouldShowPrompt({
        dismissals: MAX_DISMISSALS,
        snoozedUntil: new Date(Date.now() - hour).toISOString(),
      })
    ).toBe(false)
  })

  it('shows rather than hides when the stored value is rubbish', () => {
    // Failing open is right here: the worst case is one extra prompt.
    expect(shouldShowPrompt({ snoozedUntil: 'not-a-date' })).toBe(true)
    expect(readPromptPref(null)).toEqual({})
    expect(readPromptPref({ googleCalendarPrompt: 'nonsense' })).toEqual({})
    expect(readPromptPref({ googleCalendarPrompt: { dismissals: 2 } })).toEqual({ dismissals: 2 })
  })
})

describe('the return path is allow-listed', () => {
  it('round-trips a known path once, then forgets it', () => {
    rememberGoogleReturn('/dashboard/admin')
    expect(takeGoogleReturn()).toBe('/dashboard/admin')
    // A reload must not replay a spent return.
    expect(takeGoogleReturn()).toBeNull()
  })

  it('accepts every path we actually start a consent from', () => {
    for (const path of GOOGLE_RETURN_PATHS) {
      rememberGoogleReturn(path)
      expect(takeGoogleReturn()).toBe(path)
    }
    expect(GOOGLE_RETURN_PATHS).toContain(DEFAULT_GOOGLE_RETURN)
  })

  it('refuses anything that is not on the list', () => {
    for (const evil of [
      '//evil.example.com',
      'https://evil.example.com',
      '/login',
      '/dashboard/admin?next=/evil',
      '',
    ]) {
      window.sessionStorage.setItem('medoflow.googleReturnTo', evil)
      expect(takeGoogleReturn()).toBeNull()
    }
  })
})
