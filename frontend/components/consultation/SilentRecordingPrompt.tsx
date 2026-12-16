'use client'

import React from 'react'
import { MicOff } from 'lucide-react'

export interface SilentRecordingPromptProps {
  /** Seconds left on the countdown; null hides the prompt. */
  secondsLeft: number | null
  onKeep: () => void
  onEnd: () => void
}

/**
 * F7: asks whether to end a recording nobody is talking into.
 *
 * Presentational only: the silence clock lives in useSilentRecordingPrompt.
 * Rendered in the page's normal flow rather than inside the video frame, since
 * an in-person visit has no frame to position against and the consultation
 * page scrolls.
 */
export function SilentRecordingPrompt({ secondsLeft, onKeep, onEnd }: SilentRecordingPromptProps) {
  if (secondsLeft === null) return null

  return (
    <div
      role="alertdialog"
      aria-labelledby="silent-recording-title"
      data-testid="silent-recording-prompt"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 shadow-sm"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700">
          <MicOff className="h-4 w-4" />
        </span>
        <div>
          <p id="silent-recording-title" className="text-sm font-semibold text-amber-900">
            It doesn&apos;t seem like you&apos;re saying anything. Do you want to end the recording?
          </p>
          <p className="text-xs text-amber-800">
            It ends on its own in{' '}
            <span className="font-semibold tabular-nums" aria-live="polite">
              {secondsLeft}s
            </span>{' '}
            and the note is written up.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onKeep}
          autoFocus
          className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800"
        >
          Keep recording
        </button>
        <button
          type="button"
          onClick={onEnd}
          className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100"
        >
          End recording now
        </button>
      </div>
    </div>
  )
}
