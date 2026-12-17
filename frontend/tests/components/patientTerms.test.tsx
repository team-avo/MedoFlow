/**
 * The patient terms page, and the line on the onboarding form that links to
 * it. This replaces F9's clinic-written terms block (H1).
 *
 * Three things worth pinning, all of which are quiet failures if they break:
 *
 *  - the link opens in a new tab. The form is not saved as you go, so a patient
 *    who navigates away from a half-filled one loses their answers;
 *  - the line is on onboarding and not on an intake form, which is what was
 *    asked for;
 *  - it is driven by an explicit prop, not by `template.kind`. `kind` is
 *    optional on FormTemplate and the backend's `templateForClient` strips it,
 *    so a derived version would silently show nothing.
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { FormFieldDefinition, FormTemplate } from '@/lib/formsApi'
import { DynamicFormRenderer } from '@/components/forms/DynamicFormRenderer'
import PatientTermsAndConditionsPage from '@/app/(public)/patient/terms-and-conditions/page'

const allergies: FormFieldDefinition = {
  id: 'allergies',
  type: 'text',
  label: 'Any allergies?',
  required: true,
}

const tpl = () =>
  ({
    id: 'tpl-1',
    name: 'Patient registration',
    description: null,
    scope: 'CLINIC',
    fields: [allergies],
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
  }) as unknown as FormTemplate

function renderForm(showTermsAgreement: boolean) {
  return render(
    <DynamicFormRenderer
      template={tpl()}
      patientId="p1"
      onComplete={vi.fn()}
      onSubmit={vi.fn()}
      showTermsAgreement={showTermsAgreement}
    />
  )
}

describe('the terms line on a form', () => {
  it('appears on onboarding and links to the page in a new tab', () => {
    renderForm(true)
    expect(screen.getByText(/By continuing you are agreeing to the/)).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Terms and Conditions' })
    expect(link).toHaveAttribute('href', '/patient/terms-and-conditions')
    // A half-filled form is lost if this navigates in place.
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
  })

  it('does not appear on an intake form', () => {
    renderForm(false)
    expect(screen.queryByText(/By continuing you are agreeing to the/)).toBeNull()
    expect(screen.queryByRole('link', { name: 'Terms and Conditions' })).toBeNull()
  })

  it('leaves the questions alone either way', () => {
    renderForm(true)
    expect(screen.getByLabelText(/Any allergies\?/)).toBeInTheDocument()
  })
})

describe('the terms page', () => {
  it('names every section a patient is told about', () => {
    render(<PatientTermsAndConditionsPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Terms and Conditions' })).toBeVisible()
    for (const heading of [
      '1. About these terms',
      '2. Your health information',
      '3. Who can see your records',
      '4. Recording of consultations',
      '5. Appointments and cancellations',
      '6. Communications',
      '7. Your rights over your information',
      '8. Changes to these terms',
      '9. Contact',
    ]) {
      expect(screen.getByRole('heading', { level: 2, name: heading })).toBeVisible()
    }
  })

  it('says when it was last updated, in the body as well as the heading', () => {
    render(<PatientTermsAndConditionsPage />)
    // Two mentions on purpose: the date under the title and the one inside
    // section 8, which is the same constant, so they can never disagree.
    expect(screen.getAllByText(/17 December 2026/).length).toBeGreaterThanOrEqual(2)
  })

  it('tells a patient their clinic holds the record, not MedoFlow', () => {
    render(<PatientTermsAndConditionsPage />)
    expect(
      screen.getByText(/Your care itself, and the clinical record of it, belong/)
    ).toBeVisible()
    expect(
      screen.getByText(/visible to the staff of the clinic you are a patient of/)
    ).toBeVisible()
  })
})
