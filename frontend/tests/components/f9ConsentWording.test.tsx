/**
 * F9: the consent wording each response keeps for itself.
 *
 * This file also covered the clinic-written terms block, which was withdrawn
 * on 2026-12-17 in favour of one static page the onboarding form links to.
 * What that page and that link do is covered by patientTerms.test.tsx; the
 * consent question beside them is unchanged and is covered here.
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { FormFieldDefinition, FormTemplate } from '@/lib/formsApi'

const submitFormResponse = vi.fn().mockResolvedValue({})
vi.mock('@/lib/formsApi', async (orig) => ({
  ...(await orig<typeof import('@/lib/formsApi')>()),
  submitFormResponse: (...a: unknown[]) => submitFormResponse(...a),
}))

import { DynamicFormRenderer } from '@/components/forms/DynamicFormRenderer'
import { IntakeFormsSection } from '@/components/intake/IntakeFormsSection'
import { RECORDING_CONSENT_FIELD } from '@/lib/schemas/clinicalRecords'

const allergies: FormFieldDefinition = {
  id: 'allergies',
  type: 'text',
  label: 'Any allergies?',
  required: true,
}

const tpl = (fields: FormFieldDefinition[]) =>
  ({
    id: 'tpl-1',
    name: 'Patient registration',
    description: null,
    scope: 'CLINIC',
    fields,
    isActive: true,
    createdAt: '2026-12-01T00:00:00.000Z',
  }) as unknown as FormTemplate

describe('the consent wording stored with a response', () => {
  const response = (responses: Record<string, unknown>) =>
    [
      {
        id: 'r1',
        appointmentId: 'a',
        createdAt: '2026-12-01T00:00:00.000Z',
        template: {
          id: 'tpl-1',
          name: 'Patient registration',
          fields: [{ ...RECORDING_CONSENT_FIELD, label: "Today's wording" }],
        },
        responses,
      } as never,
    ] as never[]

  it('shows the wording the patient saw, not the wording in force today', () => {
    render(
      <IntakeFormsSection
        appointmentId="a"
        responses={response({
          recordingConsent: 'yes',
          recordingConsent__consentShown: {
            label: 'The wording they actually agreed to',
            options: [
              { value: 'yes', label: 'I agreed' },
              { value: 'no', label: 'I did not' },
            ],
          },
        })}
      />
    )
    fireEvent.click(screen.getByText('Patient registration'))
    expect(screen.getByText('The wording they actually agreed to')).toBeInTheDocument()
    expect(screen.queryByText("Today's wording")).toBeNull()
    // The stored answer label too, not the template's current one.
    expect(screen.getByText('I agreed')).toBeInTheDocument()
  })

  it('never renders the snapshot as a row of its own', () => {
    const { container } = render(
      <IntakeFormsSection
        appointmentId="a"
        responses={response({
          recordingConsent: 'yes',
          recordingConsent__consentShown: { label: 'Agreed wording', options: [] },
        })}
      />
    )
    fireEvent.click(screen.getByText('Patient registration'))
    expect(container.textContent).not.toContain('recordingConsent__consentShown')
    expect(container.textContent).not.toContain('[object Object]')
  })

  it('falls back to the template for a response from before F9', () => {
    render(
      <IntakeFormsSection appointmentId="a" responses={response({ recordingConsent: 'yes' })} />
    )
    fireEvent.click(screen.getByText('Patient registration'))
    expect(screen.getByText("Today's wording")).toBeInTheDocument()
    expect(screen.getByText('Yes, I agree')).toBeInTheDocument()
  })
})
