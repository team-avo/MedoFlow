'use client'

/**
 * F19: one inline price editor, used wherever a price is set in a table row.
 *
 * It copies StockControl prop for prop, and keeps its two load-bearing habits:
 *
 *  - the value is held as a string, so typing "12." does not get coerced
 *    mid-keystroke into something the person did not type;
 *  - on success it invalidates rather than writing an optimistic value. There
 *    is no optimistic update anywhere near money in this codebase, and pricing
 *    is the wrong place to start one.
 *
 * The validation mirrors the server's zod rule exactly (0 to MAX_PRICE, at most
 * two decimals). That mirroring is the whole contract: the Save button is
 * disabled for anything the API would refuse, so a price never fails at the
 * far end for a reason the person could have been told here.
 */
import * as React from 'react'
import { AppButton, AppInput } from '@/components/ui-system'

/** Same ceiling as MAX_PRICE in backend/src/validation/module1Schemas.ts. */
export const MAX_PRICE = 1_000_000

const PRICE_PATTERN = /^\d+(\.\d{1,2})?$/

export function PriceControl({
  id,
  label,
  value,
  /** What the price falls back to when it is cleared, for the empty label. */
  inheritedLabel = 'Same as base',
  canEdit,
  /** Whether clearing the field is a valid save that sends null. */
  allowEmpty = false,
  isSaving = false,
  onSave,
}: {
  id: string
  label: string
  value: string | null
  inheritedLabel?: string
  canEdit: boolean
  allowEmpty?: boolean
  isSaving?: boolean
  onSave: (price: number | null) => void
}) {
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(value ?? '')

  const trimmed = draft.trim()
  const cleared = trimmed === ''
  const parsed = PRICE_PATTERN.test(trimmed) ? Number(trimmed) : NaN
  const valid = cleared ? allowEmpty : Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_PRICE

  const start = () => {
    setDraft(value ?? '')
    setEditing(true)
  }

  if (editing) {
    return (
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!valid || isSaving) return
          onSave(cleared ? null : parsed)
          setEditing(false)
        }}
      >
        <div>
          <label htmlFor={id} className="mb-1 block text-xs font-medium text-slate-600">
            {label}
          </label>
          <AppInput
            id={id}
            inputMode="decimal"
            value={draft}
            placeholder={allowEmpty ? inheritedLabel : '0.00'}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            aria-invalid={!valid}
            className="h-9 w-28"
            autoFocus
          />
          {!valid && (
            <p className="mt-1 text-xs text-rose-600">
              {allowEmpty
                ? 'Enter an amount, or leave it blank'
                : 'Enter an amount, 0 or more, with at most two decimals'}
            </p>
          )}
        </div>
        <AppButton type="submit" size="sm" disabled={!valid || isSaving}>
          {isSaving ? 'Saving...' : 'Save'}
        </AppButton>
        <AppButton type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </AppButton>
      </form>
    )
  }

  return (
    <div className="flex flex-col items-start gap-0.5">
      <span className={value === null ? 'text-sm italic text-slate-400' : 'text-sm font-bold'}>
        {value === null ? inheritedLabel : `$${value}`}
      </span>
      {canEdit && (
        <button
          type="button"
          className="text-xs font-semibold text-brand hover:underline"
          aria-label={label}
          onClick={start}
        >
          {value === null ? 'Set price' : 'Edit'}
        </button>
      )}
    </div>
  )
}
