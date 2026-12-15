/**
 * F7: when a silent recording asks, when it ends, and how long a dismissal
 * holds it off. Thresholds are always passed explicitly so these numbers never
 * drift with an env var.
 */
import { describe, expect, it } from 'vitest'
import {
  dismiss,
  idleRecordingPhase,
  isSuppressed,
  noteActivity,
  promptSecondsLeft,
} from '@/lib/idleRecording'

const t0 = 1_000_000
const O = { silenceMs: 60_000, promptMs: 20_000, snoozeMs: 600_000 }
const recording = { recordingSince: t0, lastActivity: t0 - 5_000, dismissedAt: null }

describe('idleRecordingPhase', () => {
  it('is fine while nothing is being recorded, however long the quiet', () => {
    const s = { recordingSince: null, lastActivity: t0, dismissedAt: null }
    expect(idleRecordingPhase(t0 + 60 * 60_000, s, O)).toBe('ok')
  })

  it('asks after a minute of silence and ends twenty seconds later', () => {
    expect(idleRecordingPhase(t0 + 59_999, recording, O)).toBe('ok')
    expect(idleRecordingPhase(t0 + 60_000, recording, O)).toBe('prompt')
    expect(idleRecordingPhase(t0 + 79_999, recording, O)).toBe('prompt')
    expect(idleRecordingPhase(t0 + 80_000, recording, O)).toBe('end')
    expect(idleRecordingPhase(t0 + 600_000, recording, O)).toBe('end')
  })

  it('speech partway through restarts the clock', () => {
    const s = { ...recording, lastActivity: t0 + 40_000 }
    expect(idleRecordingPhase(t0 + 80_000, s, O)).toBe('ok')
    expect(idleRecordingPhase(t0 + 100_000, s, O)).toBe('prompt')
  })

  it('counts silence from the start of the recording, not from older activity', () => {
    // lastActivity predates the recording: the recording's own start wins.
    const s = { recordingSince: t0, lastActivity: t0 - 10 * 60_000, dismissedAt: null }
    expect(idleRecordingPhase(t0 + 59_999, s, O)).toBe('ok')
  })
})

describe('promptSecondsLeft', () => {
  it('counts twenty down to nothing and never goes negative', () => {
    expect(promptSecondsLeft(t0 + 60_000, recording, O)).toBe(20)
    expect(promptSecondsLeft(t0 + 61_000, recording, O)).toBe(19)
    expect(promptSecondsLeft(t0 + 79_500, recording, O)).toBe(1)
    expect(promptSecondsLeft(t0 + 80_000, recording, O)).toBe(0)
    expect(promptSecondsLeft(t0 + 200_000, recording, O)).toBe(0)
  })

  it('reports the full window when nothing is being recorded', () => {
    const s = { recordingSince: null, lastActivity: t0, dismissedAt: null }
    expect(promptSecondsLeft(t0, s, O)).toBe(20)
  })
})

describe('dismiss', () => {
  const d = t0 + 61_000

  it('holds the prompt off for the whole snooze window', () => {
    const s = dismiss(d, recording)
    expect(idleRecordingPhase(d, s, O)).toBe('ok')
    expect(idleRecordingPhase(d + 300_000, s, O)).toBe('ok')
    expect(idleRecordingPhase(d + 599_999, s, O)).toBe('ok')
    expect(isSuppressed(d + 599_999, s, O.snoozeMs)).toBe(true)
  })

  it('still needs a fresh minute of silence once the snooze lapses', () => {
    // The assertion that pins dismiss() setting lastActivity as well as
    // dismissedAt. Without it quietFor is already ten minutes here and the
    // prompt fires the instant the snooze expires.
    const s = dismiss(d, recording)
    expect(idleRecordingPhase(d + 600_000, s, O)).toBe('ok')
    expect(idleRecordingPhase(d + 600_000 + 59_999, s, O)).toBe('ok')
    expect(idleRecordingPhase(d + 600_000 + 60_000, s, O)).toBe('prompt')
    expect(isSuppressed(d + 600_000, s, O.snoozeMs)).toBe(false)
  })

  it('a second dismissal restarts the window from the newer time', () => {
    const first = dismiss(d, recording)
    const second = dismiss(d + 700_000, first)
    expect(idleRecordingPhase(d + 700_000 + 599_999, second, O)).toBe('ok')
    expect(idleRecordingPhase(d + 700_000 + 600_000 + 60_000, second, O)).toBe('prompt')
  })
})

describe('noteActivity', () => {
  it('pushes the silence clock forward without touching the dismissal', () => {
    const s = noteActivity(t0 + 50_000, recording)
    expect(s.lastActivity).toBe(t0 + 50_000)
    expect(s.dismissedAt).toBeNull()
    expect(idleRecordingPhase(t0 + 109_999, s, O)).toBe('ok')
    expect(idleRecordingPhase(t0 + 110_000, s, O)).toBe('prompt')
  })
})
