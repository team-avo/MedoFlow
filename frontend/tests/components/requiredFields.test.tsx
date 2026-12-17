/**
 * F21: a form says what it needs before anyone types, and says what is wrong
 * where it is wrong.
 *
 * AppFormField already drew an asterisk and an error paragraph; none of it
 * reached assistive technology. `aria-required` appeared nowhere in the repo,
 * the error had no id and nothing pointed at it, and no form set
 * react-hook-form's `mode`, which is why errors only appeared on submit.
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'
import { AppFormField, AppInput } from '@/components/ui-system'

describe('AppFormField', () => {
  it('marks a required field for a screen reader, not only with an asterisk', () => {
    render(
      <AppFormField label="Full name" htmlFor="n" required>
        <AppInput id="n" />
      </AppFormField>
    )
    const input = screen.getByLabelText(/Full name/)
    expect(input).toHaveAttribute('aria-required', 'true')
    // The asterisk is decoration; the word is what is read out.
    expect(screen.getByText('(required)')).toBeInTheDocument()
    expect(input).not.toHaveAttribute('aria-invalid')
  })

  it('points the control at its error, and announces it', () => {
    render(
      <AppFormField label="Email" htmlFor="e" required error="Enter an email or a phone number.">
        <AppInput id="e" />
      </AppFormField>
    )
    const input = screen.getByLabelText(/Email/)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Enter an email or a phone number.')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.getAttribute('aria-describedby')).toContain(alert.id)
  })

  it('points at the description too, so a hint is read with the field', () => {
    render(
      <AppFormField label="Phone" htmlFor="p" description="Email or phone: at least one.">
        <AppInput id="p" />
      </AppFormField>
    )
    const input = screen.getByLabelText('Phone')
    const describedBy = input.getAttribute('aria-describedby') ?? ''
    expect(describedBy).not.toBe('')
    expect(document.getElementById(describedBy.split(' ')[0]!)).toHaveTextContent(
      'Email or phone: at least one.'
    )
  })

  it('leaves an attribute the caller set itself alone', () => {
    render(
      <AppFormField label="To" htmlFor="t" required={false}>
        <AppInput id="t" aria-invalid />
      </AppFormField>
    )
    expect(screen.getByLabelText('To')).toHaveAttribute('aria-invalid', 'true')
  })

  it('does not guess which of several children is the control', () => {
    render(
      <AppFormField label="Range" required>
        <AppInput aria-label="From" />
        <AppInput aria-label="To" />
      </AppFormField>
    )
    // Both are left as they were: cloning the first would be right about half
    // the time, and silently wrong the rest.
    expect(screen.getByLabelText('From')).not.toHaveAttribute('aria-required')
    expect(screen.getByLabelText('To')).not.toHaveAttribute('aria-required')
  })
})
