'use client'

/**
 * A labelled form field: the label, an optional description, the control, and
 * the error when there is one.
 *
 * F21. This component already rendered an asterisk and an error paragraph,
 * but neither reached assistive technology: there was no `aria-required`
 * anywhere in the repo, the error had no id and nothing pointed at it, and
 * `aria-invalid` was set by hand on a couple of controls and nowhere else. An
 * asterisk is a visual convention; on its own it tells a screen reader
 * nothing, and an error read out of order tells it less.
 *
 * So the field now wires those attributes onto its control, which is why it
 * clones the child. The rule is deliberately narrow: exactly one element
 * child, and an attribute the caller set itself always wins. Callers that
 * pass several children (an input plus a hint, a radio group) keep the old
 * behaviour and must label their own controls; cloning the first of several
 * would guess at which one is "the" control and be wrong about half the time.
 *
 * Every one of this component's existing consumers gains the attributes
 * without changing.
 */

import * as React from 'react'
import { cn } from '@/lib/utils'

export interface AppFormFieldProps {
  label: string
  description?: string
  error?: string
  htmlFor?: string
  required?: boolean
  children: React.ReactNode
  className?: string
  /**
   * Show the description under the input instead of between the label and
   * the input, so fields side by side in a grid keep their inputs aligned
   * whether or not they have a description (CTO-05).
   */
  descriptionBelow?: boolean
}

type AriaProps = {
  'aria-required'?: boolean
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

export function AppFormField({
  label,
  description,
  error,
  htmlFor,
  required,
  children,
  className,
  descriptionBelow = false,
}: AppFormFieldProps) {
  const generatedId = React.useId()
  const base = htmlFor ?? generatedId
  const errorId = `${base}-error`
  const descriptionId = `${base}-description`

  const describedBy =
    [error ? errorId : null, description ? descriptionId : null].filter(Boolean).join(' ') ||
    undefined

  const control = React.useMemo(() => {
    const only = React.Children.count(children) === 1 ? React.Children.only(children) : null
    if (!React.isValidElement(only)) return children
    const existing = only.props as AriaProps
    return React.cloneElement(only as React.ReactElement<AriaProps>, {
      'aria-required': existing['aria-required'] ?? (required || undefined),
      'aria-invalid': existing['aria-invalid'] ?? (error ? true : undefined),
      'aria-describedby': existing['aria-describedby'] ?? describedBy,
    })
  }, [children, required, error, describedBy])

  return (
    <div className={cn('space-y-2', className)}>
      <label htmlFor={htmlFor} className="block text-sm font-medium text-slate-700">
        {label}
        {required && (
          <>
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
            {/* The asterisk is decoration. This is what is actually read out,
                for anyone whose control is reached without its label. */}
            <span className="sr-only"> (required)</span>
          </>
        )}
      </label>
      {description && !descriptionBelow && (
        <p id={descriptionId} className="text-xs text-slate-500">
          {description}
        </p>
      )}
      {control}
      {description && descriptionBelow && (
        <p id={descriptionId} className="text-xs text-slate-500">
          {description}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  )
}
