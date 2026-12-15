'use client'

import * as React from 'react'
import { Check, ChevronDown, X } from 'lucide-react'
import { AppFormField } from './AppFormField'
import { cn } from '@/lib/utils'

export interface AppComboboxOption {
  /** What the option reports when chosen. */
  value: string
  /** The line the user reads and searches. */
  label: string
  /** A second, quieter line: an e-mail, a phone number. Searched too. */
  hint?: string | null
  disabled?: boolean
}

export interface AppComboboxProps {
  options: AppComboboxOption[]
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  /** Shown in the list when the search matches nothing. */
  emptyMessage?: string
  /** When set, the control is wrapped in an AppFormField with this label. */
  label?: string
  description?: string
  error?: string
  required?: boolean
  id?: string
  disabled?: boolean
  className?: string
  /** For a control with no visible label, e.g. inside a dialog's own heading. */
  'aria-label'?: string
}

/**
 * A single field that searches and picks in one place (UI-03).
 *
 * This exists because the pattern it replaces was two controls pretending to
 * be one: a text box that filtered a list the user could not see, because the
 * results lived inside a closed `<select>`. Typing a name changed nothing on
 * screen, and a search that matched nothing looked exactly like one that
 * matched everyone. Here the list is the feedback.
 *
 * Hand-rolled on an `<input>` plus a `role="listbox"` rather than pulled from
 * a library: the repo has no combobox primitive, and `cmdk`, `downshift` and
 * `@radix-ui/react-popover` are all absent, so the alternative was a new
 * dependency for one control. The ARIA below is not decoration -- the dialogs
 * this lands in are scanned by axe in the e2e suite.
 */
export function AppCombobox({
  options,
  value,
  onValueChange,
  placeholder = 'Search or select',
  emptyMessage = 'No matches.',
  label,
  description,
  error,
  required,
  id,
  disabled,
  className,
  'aria-label': ariaLabel,
}: AppComboboxProps) {
  const reactId = React.useId()
  const inputId = id ?? `combobox-${reactId}`
  const listId = `${inputId}-listbox`

  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState('')
  const [activeIndex, setActiveIndex] = React.useState(0)

  const rootRef = React.useRef<HTMLDivElement>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const listRef = React.useRef<HTMLUListElement>(null)

  const selected = React.useMemo(() => options.find((o) => o.value === value), [options, value])

  // While the list is closed the field shows what is chosen; while it is open
  // it shows what is being typed. Without this the user would have to clear
  // the chosen name by hand before searching for another one.
  const inputValue = open ? query : (selected?.label ?? '')

  const matches = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!open || !q) return options
    return options.filter(
      (o) => o.label.toLowerCase().includes(q) || (o.hint ?? '').toLowerCase().includes(q)
    )
  }, [open, options, query])

  // Keep the highlight on a row that still exists as the list narrows.
  React.useEffect(() => {
    setActiveIndex((i) => (i < matches.length ? i : 0))
  }, [matches.length])

  React.useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('touchstart', onPointerDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('touchstart', onPointerDown)
    }
  }, [open])

  // Follow the keyboard highlight with the scroll, or arrowing past the
  // visible rows walks the highlight somewhere the user cannot see.
  React.useEffect(() => {
    if (!open) return
    const row = listRef.current?.querySelector(`[data-index="${activeIndex}"]`)
    // Guarded: jsdom does not implement scrollIntoView, and neither does every
    // embedded browser. Losing the scroll-follow is a far smaller problem than
    // throwing inside an effect on every keystroke.
    if (row instanceof HTMLElement && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex, open])

  const openList = () => {
    if (disabled) return
    setQuery('')
    setActiveIndex(
      Math.max(
        0,
        matches.findIndex((o) => o.value === value)
      )
    )
    setOpen(true)
  }

  const choose = (option: AppComboboxOption) => {
    if (option.disabled) return
    onValueChange(option.value)
    setOpen(false)
    setQuery('')
    inputRef.current?.focus()
  }

  const clear = () => {
    onValueChange('')
    setQuery('')
    setOpen(false)
    inputRef.current?.focus()
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        openList()
        return
      }
      if (matches.length === 0) return
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActiveIndex((i) => (i + step + matches.length) % matches.length)
      return
    }
    if (e.key === 'Home' && open) {
      e.preventDefault()
      setActiveIndex(0)
      return
    }
    if (e.key === 'End' && open) {
      e.preventDefault()
      setActiveIndex(Math.max(0, matches.length - 1))
      return
    }
    if (e.key === 'Enter' && open) {
      const option = matches[activeIndex]
      if (option) {
        e.preventDefault()
        choose(option)
      }
      return
    }
    if (e.key === 'Escape' && open) {
      // Stop here, or Escape closes the surrounding dialog as well and the
      // user loses the whole form to a keystroke meant for the list.
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      setQuery('')
    }
  }

  const activeId = open && matches[activeIndex] ? `${listId}-${activeIndex}` : undefined

  const control = (
    <div ref={rootRef} className={cn('relative', className)}>
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        aria-label={ariaLabel}
        aria-invalid={error ? true : undefined}
        autoComplete="off"
        disabled={disabled}
        value={inputValue}
        placeholder={placeholder}
        onChange={(e) => {
          setQuery(e.target.value)
          setActiveIndex(0)
          if (!open) setOpen(true)
        }}
        onFocus={() => !open && openList()}
        onKeyDown={onKeyDown}
        className={cn(
          'flex h-10 w-full rounded-[12px] border border-slate-200/80 bg-white py-1 pl-3.5 pr-16 text-base text-slate-900 shadow-sm outline-none transition-colors',
          'placeholder:text-muted-foreground hover:border-slate-300 md:text-sm',
          'focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20',
          'disabled:cursor-not-allowed disabled:opacity-50',
          error && 'border-danger focus-visible:border-danger focus-visible:ring-danger/20'
        )}
      />

      <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center gap-1 pr-2.5">
        {selected && !disabled && (
          <button
            type="button"
            aria-label="Clear selection"
            onClick={clear}
            className="pointer-events-auto rounded-full p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        <ChevronDown
          className={cn('h-4 w-4 text-slate-400 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </div>

      {/* Always mounted, so the listbox `aria-controls` points at is real
          whether or not it is open, which is what axe checks for. Closed, it
          is hidden with the HTML attribute rather than a `hidden` class: the
          attribute takes the options out of the accessibility tree, where a
          class is only a class until a stylesheet says otherwise. */}
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        hidden={!open}
        aria-label={ariaLabel ?? label}
        className="absolute z-50 mt-1 max-h-60 w-full overflow-auto rounded-[12px] border border-slate-200 bg-white py-1 shadow-lg"
      >
        {matches.length === 0 ? (
          <li role="presentation" className="px-3.5 py-2 text-sm text-amber-700">
            {emptyMessage}
          </li>
        ) : (
          matches.map((option, index) => {
            const isSelected = option.value === value
            return (
              <li
                key={option.value}
                id={`${listId}-${index}`}
                data-index={index}
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled || undefined}
                // onMouseDown, not onClick: the input's blur would otherwise
                // close the list before the click ever lands.
                onMouseDown={(e) => {
                  e.preventDefault()
                  choose(option)
                }}
                onMouseEnter={() => setActiveIndex(index)}
                className={cn(
                  'flex cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-sm',
                  index === activeIndex ? 'bg-slate-100 text-slate-900' : 'text-slate-700',
                  option.disabled && 'cursor-not-allowed opacity-50'
                )}
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{option.label}</span>
                  {option.hint && (
                    <span className="block truncate text-xs text-slate-500">{option.hint}</span>
                  )}
                </span>
                {isSelected && <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
              </li>
            )
          })
        )}
      </ul>
    </div>
  )

  if (!label) return control

  return (
    <AppFormField
      label={label}
      description={description}
      error={error}
      htmlFor={inputId}
      required={required}
    >
      {control}
    </AppFormField>
  )
}
