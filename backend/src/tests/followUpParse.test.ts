import { describe, it, expect } from 'vitest'
import { parseScribeFollowUp, MAX_FOLLOW_UP_DAYS } from '../services/followUpParse'

describe('parseScribeFollowUp', () => {
  it('reads the shape the contract asks for', () => {
    expect(parseScribeFollowUp({ intervalDays: 5, rawText: "let's see you in five days" })).toEqual(
      { intervalDays: 5, rawText: "let's see you in five days" }
    )
  })

  it('accepts the field-name variants a model drifts to', () => {
    for (const key of ['intervalDays', 'interval_days', 'interval', 'days', 'inDays']) {
      expect(parseScribeFollowUp({ [key]: 7 })).toEqual({ intervalDays: 7, rawText: null })
    }
  })

  it('accepts a bare number or numeric string', () => {
    expect(parseScribeFollowUp(4)).toEqual({ intervalDays: 4, rawText: null })
    expect(parseScribeFollowUp('4')).toEqual({ intervalDays: 4, rawText: null })
  })

  it('converts units and common words', () => {
    expect(parseScribeFollowUp('2 weeks')?.intervalDays).toBe(14)
    expect(parseScribeFollowUp('3 months')?.intervalDays).toBe(90)
    expect(parseScribeFollowUp('a week')?.intervalDays).toBe(7)
    expect(parseScribeFollowUp('tomorrow')?.intervalDays).toBe(1)
    expect(parseScribeFollowUp('fortnight')?.intervalDays).toBe(14)
  })

  it('returns null for no follow-up, which is always the safe answer', () => {
    expect(parseScribeFollowUp(null)).toBeNull()
    expect(parseScribeFollowUp(undefined)).toBeNull()
    expect(parseScribeFollowUp({})).toBeNull()
    expect(parseScribeFollowUp([])).toBeNull()
    expect(parseScribeFollowUp('')).toBeNull()
  })

  it('honours an explicit negative', () => {
    expect(parseScribeFollowUp({ agreed: false, intervalDays: 5 })).toBeNull()
    expect(parseScribeFollowUp({ needed: false, intervalDays: 5 })).toBeNull()
  })

  it('rejects junk rather than guessing', () => {
    expect(parseScribeFollowUp('soon')).toBeNull()
    expect(parseScribeFollowUp('when convenient')).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: 'sometime' })).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: '5 fortnights' })).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: NaN })).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: Infinity })).toBeNull()
  })

  it('rejects absurd intervals instead of clamping them to a boundary', () => {
    // Clamping would silently book a real slot on a date nobody agreed to.
    expect(parseScribeFollowUp({ intervalDays: 0 })).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: -5 })).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: MAX_FOLLOW_UP_DAYS + 1 })).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: 99999 })).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: MAX_FOLLOW_UP_DAYS })?.intervalDays).toBe(
      MAX_FOLLOW_UP_DAYS
    )
  })

  it('rounds a fractional interval to whole days', () => {
    expect(parseScribeFollowUp({ intervalDays: 5.4 })?.intervalDays).toBe(5)
    expect(parseScribeFollowUp({ intervalDays: 5.6 })?.intervalDays).toBe(6)
    // 0.5 weeks rounds to 4 days (3.5 → 4).
    expect(parseScribeFollowUp('0.5 weeks')?.intervalDays).toBe(4)
  })

  it('caps the quoted text and drops a blank quote', () => {
    const long = parseScribeFollowUp({ intervalDays: 5, rawText: 'x'.repeat(900) })
    expect(long?.rawText).toHaveLength(500)
    expect(parseScribeFollowUp({ intervalDays: 5, rawText: '   ' })?.rawText).toBeNull()
    expect(parseScribeFollowUp({ intervalDays: 5, rawText: 42 })?.rawText).toBeNull()
  })

  it('accepts the quote under its alternative names', () => {
    for (const key of ['rawText', 'raw_text', 'text', 'quote', 'said']) {
      expect(
        parseScribeFollowUp({ intervalDays: 5, [key]: 'come back in five days' })?.rawText
      ).toBe('come back in five days')
    }
  })
})
