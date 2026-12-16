/**
 * Auto-end a recording nobody stopped (F7), kept pure so it is unit tested.
 *
 * While a recording is running and nobody has spoken, typed or clicked for
 * `silenceMs` (default 60 s), the room asks whether to end it, with a
 * `promptMs` countdown (default 20 s). No answer ends the recording and files
 * the note. "Keep recording" dismisses the prompt and buys `snoozeMs`
 * (default 10 min) of quiet before it can be asked again.
 *
 * This is the opposite case to an idle video call: lib/idleCall.ts handles a
 * call nobody is in, this handles a recording nobody is talking into. They are
 * kept apart on purpose. The triggers differ, the state differs, the defaults
 * differ, and idleCall's thresholds are pinned by CTO-35's own tests; folding
 * them together would couple two safety features for no gain.
 *
 * Thresholds come from options or NEXT_PUBLIC_SCRIBE_SILENCE_SECONDS /
 * NEXT_PUBLIC_SCRIBE_PROMPT_SECONDS / NEXT_PUBLIC_SCRIBE_SNOOZE_SECONDS.
 */
export type IdleRecordingPhase = 'ok' | 'prompt' | 'end'

export interface IdleRecordingState {
  /** When this recording started; null while nothing is being recorded. */
  recordingSince: number | null
  /**
   * Last speech, keypress, click, or moment we could not tell (a hidden tab or
   * a suspended audio context both read as silence, so they count as activity).
   */
  lastActivity: number
  /** When "Keep recording" was last pressed; null if it never was. */
  dismissedAt: number | null
}

export interface IdleRecordingOptions {
  silenceMs?: number
  promptMs?: number
  snoozeMs?: number
}

const envSeconds = (v: string | undefined, fallback: number) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n * 1000 : fallback
}

export const DEFAULT_SILENCE_MS = envSeconds(process.env.NEXT_PUBLIC_SCRIBE_SILENCE_SECONDS, 60_000)
export const DEFAULT_PROMPT_MS = envSeconds(process.env.NEXT_PUBLIC_SCRIBE_PROMPT_SECONDS, 20_000)
export const DEFAULT_SNOOZE_MS = envSeconds(process.env.NEXT_PUBLIC_SCRIBE_SNOOZE_SECONDS, 600_000)

/**
 * Root-mean-square amplitude above which we call it speech, on a -1..1 buffer.
 * About -34 dBFS: roughly six times a noise-suppressed consulting room's floor
 * and two to five times below speech at desk distance. Deliberately generous,
 * because silence has to hold for a whole minute before anything happens, so a
 * cough or a closing door only ever postpones the prompt.
 */
export const SPEAKING_RMS = (() => {
  const n = Number(process.env.NEXT_PUBLIC_SCRIBE_SPEAKING_RMS)
  return Number.isFinite(n) && n > 0 ? n : 0.02
})()

const opts = (o: IdleRecordingOptions = {}) => ({
  silenceMs: o.silenceMs ?? DEFAULT_SILENCE_MS,
  promptMs: o.promptMs ?? DEFAULT_PROMPT_MS,
  snoozeMs: o.snoozeMs ?? DEFAULT_SNOOZE_MS,
})

/** True while a dismissal is still holding the prompt off. */
export function isSuppressed(
  now: number,
  s: IdleRecordingState,
  snoozeMs = DEFAULT_SNOOZE_MS
): boolean {
  return s.dismissedAt !== null && now - s.dismissedAt < snoozeMs
}

/**
 * When the silence clock starts counting from.
 *
 * The end of a dismissal's snooze window is a floor on it, and has to be: a
 * dismissal at minute one holds the prompt off for ten minutes, and without
 * the floor the ten minutes of held-off quiet count as silence, so the moment
 * the snooze lapses quietFor is already past the end threshold and the
 * recording stops with no prompt at all. With the floor, a lapsed snooze
 * starts a fresh minute. Activity during the snooze is subsumed by it.
 */
const quietSince = (s: IdleRecordingState, snoozeMs: number) =>
  Math.max(
    s.recordingSince ?? 0,
    s.lastActivity,
    s.dismissedAt === null ? 0 : s.dismissedAt + snoozeMs
  )

export function idleRecordingPhase(
  now: number,
  s: IdleRecordingState,
  o: IdleRecordingOptions = {}
): IdleRecordingPhase {
  const { silenceMs, promptMs, snoozeMs } = opts(o)
  if (s.recordingSince === null) return 'ok'
  if (isSuppressed(now, s, snoozeMs)) return 'ok'
  const quietFor = now - quietSince(s, snoozeMs)
  if (quietFor >= silenceMs + promptMs) return 'end'
  if (quietFor >= silenceMs) return 'prompt'
  return 'ok'
}

/** Seconds left on the "do you want to end the recording?" countdown. */
export function promptSecondsLeft(
  now: number,
  s: IdleRecordingState,
  o: IdleRecordingOptions = {}
): number {
  const { silenceMs, promptMs, snoozeMs } = opts(o)
  if (s.recordingSince === null) return Math.ceil(promptMs / 1000)
  const quietFor = now - quietSince(s, snoozeMs)
  return Math.max(0, Math.ceil((silenceMs + promptMs - quietFor) / 1000))
}

/**
 * "Keep recording" was pressed. Pressing it is itself activity, so lastActivity
 * moves too; what actually guarantees a fresh minute after the snooze lapses is
 * the floor in quietSince, not this.
 */
export function dismiss(now: number, s: IdleRecordingState): IdleRecordingState {
  return { ...s, dismissedAt: now, lastActivity: now }
}

/** Someone spoke, typed or clicked, or we could not tell. */
export function noteActivity(now: number, s: IdleRecordingState): IdleRecordingState {
  return { ...s, lastActivity: now }
}
