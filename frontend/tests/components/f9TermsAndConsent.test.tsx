/**
 * F9: a terms block the patient reads and never answers, and the consent
 * wording each response keeps for itself.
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
import { FormFieldsEditor } from '@/components/forms/FormFieldsEditor'
import { IntakeFormsSection } from '@/components/intake/IntakeFormsSection'
import { RECORDING_CONSENT_FIELD } from '@/lib/schemas/clinicalRecords'

const terms: FormFieldDefinition = {
  id: 'clinicTerms',
  type: 'terms',
  label: 'Recording and your notes',
  content: 'Your clinician may record the visit.\nThe recording stays in this clinic.',
}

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

describe('a terms block on a patient form', () => {
  it('shows its heading and body, with no control and no required mark', () => {
    render(
      <DynamicFormRenderer
        template={tpl([terms, allergies])}
        patientId="p1"
        onComplete={vi.fn()}
        onSubmit={vi.fn()}
      />
    )
    const block = screen.getByTestId('terms-block-clinicTerms')
    expect(block).toHaveTextContent('Recording and your notes')
    expect(block).toHaveTextContent('Your clinician may record the visit.')
    expect(block).toHaveTextContent('The recording stays in this clinic.')
    expect(block.querySelector('input,textarea,select')).toBeNull()
    expect(block).not.toHaveTextContent('*')
  })

  it('submits no answer for itself, and does not excuse the question after it', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(
      <DynamicFormRenderer
        template={tpl([terms, allergies])}
        patientId="p1"
        onComplete={vi.fn()}
        onSubmit={onSubmit}
      />
    )

    // The required question still blocks the submit.
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    await waitFor(() => expect(onSubmit).not.toHaveBeenCalled())

    fireEvent.change(screen.getByLabelText(/Any allergies\?/), { target: { value: 'None' } })
    fireEvent.click(screen.getByRole('button', { name: /submit/i }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const [answers] = onSubmit.mock.calls[0]!
    expect(answers).toEqual({ allergies: 'None' })
    expect(Object.keys(answers as object)).not.toContain('clinicTerms')
  })
})

describe('the terms type in the form builder', () => {
  it('offers a body textarea and hides everything about answering', () => {
    render(<FormFieldsEditor fields={[terms]} onChange={vi.fn()} />)
    expect(screen.getByLabelText('Text the patient reads')).toBeInTheDocument()
    expect(screen.getByText('Heading')).toBeInTheDocument()
    expect(screen.queryByText('Placeholder')).toBeNull()
    expect(screen.queryByText('Required')).toBeNull()
    expect(screen.queryByText('Options (one per line)')).toBeNull()
  })

  it('leaves an ordinary question with its answer controls', () => {
    render(<FormFieldsEditor fields={[allergies]} onChange={vi.fn()} />)
    expect(screen.queryByLabelText('Text the patient reads')).toBeNull()
    expect(screen.getByText('Required')).toBeInTheDocument()
    expect(screen.getByText('Placeholder')).toBeInTheDocument()
    expect(screen.getByText('Field label')).toBeInTheDocument()
  })
})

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
