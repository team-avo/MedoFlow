'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  DEFAULT_PROMPT_MS,
  DEFAULT_SILENCE_MS,
  DEFAULT_SNOOZE_MS,
  SPEAKING_RMS,
  dismiss,
  idleRecordingPhase,
  promptSecondsLeft,
  type IdleRecordingState,
} from '@/lib/idleRecording'

export interface UseSilentRecordingPromptOptions {
  /** The recorder's live microphone stream; null while nothing is recording. */
  stream: MediaStream | null
  /** Whether the silence watch should run at all. */
  active: boolean
  /** Called once when the countdown runs out. */
  onAutoEnd: () => void
  silenceMs?: number
  promptMs?: number
  snoozeMs?: number
  speakingRms?: number
  sampleMs?: number
}

export interface UseSilentRecordingPromptReturn {
  /** Seconds left on the countdown, or null while there is no prompt. */
  secondsLeft: number | null
  /** "Keep recording": dismisses the prompt and buys a snooze window. */
  keepRecording: () => void
  /** Ends now, without waiting for the countdown. */
  endNow: () => void
  /** Something else counts as activity (a new caption line, say). */
  note: () => void
  /** False when this browser gives us no way to hear silence. */
  supported: boolean
}

type AudioCtor = typeof AudioContext

const audioContextCtor = (): AudioCtor | null => {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

/**
 * F7: watch a running recording for silence, ask before ending it, and end it
 * if nobody answers.
 *
 * The signal is a Web Audio analyser on the recorder's own microphone stream,
 * not the live-caption stream. Captions are gated on consent and on a server
 * capability flag, the caption recorder throws in Safari, and a missing caption
 * line cannot be told apart from a dropped backlog segment or a vendor rate
 * limit. A safety feature cannot rest on any of that. New caption lines are
 * welcome as a positive sign of activity (call `note`), never their absence.
 *
 * Every uncertainty resolves towards NOT ending the recording: no AudioContext
 * at all, a hidden tab, a suspended context, a context that will not resume.
 * The cost of never prompting is a long recording; the cost of a wrong
 * auto-end is a consultation nobody wrote down.
 */
export function useSilentRecordingPrompt({
  stream,
  active,
  onAutoEnd,
  silenceMs = DEFAULT_SILENCE_MS,
  promptMs = DEFAULT_PROMPT_MS,
  snoozeMs = DEFAULT_SNOOZE_MS,
  speakingRms = SPEAKING_RMS,
  sampleMs = 250,
}: UseSilentRecordingPromptOptions): UseSilentRecordingPromptReturn {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const [supported, setSupported] = useState(true)

  // Every clock lives in a ref. The consultation page re-renders once a second
  // while recording (the duration ticker), and state here would both reset the
  // clock and re-render the page at the sampling rate.
  const idleRef = useRef<IdleRecordingState>({
    recordingSince: null,
    lastActivity: Date.now(),
    dismissedAt: null,
  })
  const endedRef = useRef(false)

  // Refreshed every render, but with no teardown, so the interval effects below
  // never have to depend on a callback identity.
  const onAutoEndRef = useRef(onAutoEnd)
  useEffect(() => {
    onAutoEndRef.current = onAutoEnd
  }, [onAutoEnd])

  const note = useCallback(() => {
    idleRef.current = { ...idleRef.current, lastActivity: Date.now() }
  }, [])

  const keepRecording = useCallback(() => {
    idleRef.current = dismiss(Date.now(), idleRef.current)
    setSecondsLeft(null)
  }, [])

  const endNow = useCallback(() => {
    if (endedRef.current) return
    endedRef.current = true
    setSecondsLeft(null)
    onAutoEndRef.current?.()
  }, [])

  // Start and stop the window as the recording does.
  useEffect(() => {
    if (active) {
      endedRef.current = false
      idleRef.current = { recordingSince: Date.now(), lastActivity: Date.now(), dismissedAt: null }
    } else {
      idleRef.current = { ...idleRef.current, recordingSince: null }
      setSecondsLeft((p) => (p === null ? p : null))
    }
  }, [active])

  // Activity from the keyboard and the pointer. A provider typing up the note
  // while they listen is unambiguously present, so it counts, even though the
  // spec speaks only of saying something.
  useEffect(() => {
    if (!active) return
    const onInput = () => note()
    window.addEventListener('keydown', onInput)
    window.addEventListener('pointerdown', onInput)
    return () => {
      window.removeEventListener('keydown', onInput)
      window.removeEventListener('pointerdown', onInput)
    }
  }, [active, note])

  // The analyser. Deps are the stream and the two numbers that shape sampling,
  // so a re-render cannot tear the audio graph down mid-consultation.
  useEffect(() => {
    if (!active || !stream) return
    const Ctor = audioContextCtor()
    if (!Ctor) {
      setSupported(false)
      return
    }
    setSupported(true)

    let ctx: AudioContext
    try {
      ctx = new Ctor()
    } catch {
      setSupported(false)
      return
    }
    void ctx.resume?.().catch(() => undefined)

    let src: MediaStreamAudioSourceNode
    let analyser: AnalyserNode
    try {
      src = ctx.createMediaStreamSource(stream)
      analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0
      // NEVER connect the analyser to ctx.destination. echoCancellation is
      // deliberately off on this stream, so routing the microphone to the
      // speakers is a feedback loop in the consulting room.
      src.connect(analyser)
    } catch {
      setSupported(false)
      void ctx.close?.().catch(() => undefined)
      return
    }

    const floats = new Float32Array(analyser.fftSize)
    const bytes = new Uint8Array(analyser.fftSize)

    const rms = (): number => {
      let sum = 0
      if (typeof analyser.getFloatTimeDomainData === 'function') {
        analyser.getFloatTimeDomainData(floats)
        for (let i = 0; i < floats.length; i += 1) sum += floats[i]! * floats[i]!
        return Math.sqrt(sum / floats.length)
      }
      // Safari before 14.1 has only the byte view.
      analyser.getByteTimeDomainData(bytes)
      for (let i = 0; i < bytes.length; i += 1) {
        const v = (bytes[i]! - 128) / 128
        sum += v * v
      }
      return Math.sqrt(sum / bytes.length)
    }

    const sample = () => {
      // Cannot tell, so assume someone is there. A hidden tab has its timers
      // clamped (one tick a minute after a few minutes) and iOS suspends the
      // context outright; both look exactly like silence. Consequence: a
      // minimised tab never auto-ends, which is the safe direction.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        note()
        return
      }
      if (ctx.state !== 'running') {
        note()
        return
      }
      if (rms() >= speakingRms) note()
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void ctx.resume?.().catch(() => undefined)
        // Require a fresh full window rather than counting the time away.
        note()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    const timer = window.setInterval(sample, sampleMs)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      try {
        src.disconnect()
        analyser.disconnect()
      } catch {
        // already torn down
      }
      // The tracks belong to useAudioRecorder, whose onstop stops them. Closing
      // the context here must never touch them.
      void ctx.close?.().catch(() => undefined)
    }
  }, [active, stream, speakingRms, sampleMs, note])

  // The phase ticker. Primitives only in the deps.
  //
  // Gated on `supported` as well as `active`, and must be: with no analyser
  // nothing ever marks activity, so the clock would run uninterrupted and end
  // every recording after the first eighty seconds. Unsupported means the
  // feature is off, not that the room is silent.
  useEffect(() => {
    if (!active || !supported) return
    const tick = () => {
      const now = Date.now()
      const o = { silenceMs, promptMs, snoozeMs }
      const phase = idleRecordingPhase(now, idleRef.current, o)
      if (phase === 'end') {
        if (endedRef.current) return
        endedRef.current = true
        setSecondsLeft(null)
        onAutoEndRef.current?.()
        return
      }
      if (phase === 'prompt') {
        const left = promptSecondsLeft(now, idleRef.current, o)
        setSecondsLeft((p) => (p === left ? p : left))
        return
      }
      setSecondsLeft((p) => (p === null ? p : null))
    }
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [active, supported, silenceMs, promptMs, snoozeMs])

  return { secondsLeft, keepRecording, endNow, note, supported }
}
