'use client'

/**
 * Shown when a change to a clinician's hours would strand appointments that
 * are already booked inside them. The server answers such a change with the
 * count rather than applying it, and this is where that count is put to the
 * person before they ask again with `force`.
 *
 * F16 changed three things here:
 * - it is used for removing hours as well as editing them, so the heading and
 *   the confirm button take their wording from the caller instead of always
 *   saying "update";
 * - it was a bare div with no dialog semantics: screen readers announced
 *   nothing, and Escape did not close it;
 * - focus went nowhere when it opened, so a keyboard user's next Tab
 *   continued through the page behind the overlay.
 */

import React, { useEffect, useId, useRef } from 'react'
import { Card, CardContent, CardHeader } from '@/components/ui/Card'

interface ImpactModalProps {
  isOpen: boolean
  onClose: () => void
  affectedCount: number
  onForceUpdate: () => void
  onCancel: () => void
  isForceLoading?: boolean
  /** The noun for what is being confirmed. "update" unless a caller says otherwise. */
  action?: string
  /** The confirm button's label. Defaults to "Force update". */
  confirmLabel?: string
}

export function ImpactModal({
  isOpen,
  onClose,
  affectedCount,
  onForceUpdate,
  onCancel,
  isForceLoading = false,
  action = 'update',
  confirmLabel = 'Force update',
}: ImpactModalProps) {
  const titleId = useId()
  const confirmRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!isOpen) return
    // The confirm button, not the close cross: it is the control the question
    // is actually about, and landing there tells a screen reader what it is
    // being asked.
    confirmRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isOpen, onClose])

  if (!isOpen) return null

  const plural = affectedCount !== 1 ? 's' : ''

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    >
      <Card className="w-full max-w-md">
        <CardHeader className="flex flex-row items-center justify-between border-b border-gray-200">
          <h2 id={titleId} className="text-lg font-semibold text-gray-900">
            This will affect {affectedCount} appointment{plural}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600"
            aria-label="Close"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </CardHeader>
        <CardContent className="pt-4">
          <p className="mb-6 text-sm text-gray-600">
            This {action} will affect{' '}
            <span className="font-semibold text-gray-900">{affectedCount}</span> future appointment
            {plural}, which would then sit outside the clinician&apos;s hours. Do you want to
            continue?
          </p>
          <div className="flex flex-col-reverse justify-end gap-2 sm:flex-row">
            <button
              type="button"
              onClick={onCancel}
              disabled={isForceLoading}
              className="w-full rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 sm:w-auto"
            >
              Cancel
            </button>
            <button
              ref={confirmRef}
              type="button"
              onClick={onForceUpdate}
              disabled={isForceLoading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50 sm:w-auto"
            >
              {isForceLoading ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                  Working...
                </>
              ) : (
                confirmLabel
              )}
            </button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
