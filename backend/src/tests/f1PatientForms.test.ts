/**
 * F1: the pure parts of patient forms. The integration suite
 * (integration/f1PatientForms.int.test.ts) covers the rest over HTTP.
 *
 *  - The two new message bodies follow the F2 privacy rule: the clinic, a time
 *    and a link, nothing else.
 *  - When the doctor's intake form is due.
 *  - The recording-consent question on the onboarding form can't be removed,
 *    reworded or made optional.
 */
import { describe, expect, it } from 'vitest'
import { preVisitForm, registrationForm } from '../services/messaging/templates'
import { isPreVisitFormDue, PRE_VISIT_LOOKAHEAD_MS } from '../services/preVisitIntakeService'
import {
  DEFAULT_ONBOARDING_TEMPLATE,
  DEFAULT_PROVIDER_INTAKE,
  INTAKE_LEAD_MINUTES_MAX,
  RECORDING_CONSENT_FIELD,
} from '../config/defaultPatientForms'
import {
  consentFieldProblem,
  formTemplateCreateSchema,
  myIntakeUpdateSchema,
} from '../validation/clinicalRecordsSchemas'

const FORBIDDEN = [
  'consultation',
  'intake',
  'diagnosis',
  'treatment',
  'prescription',
  'dr.',
  'doctor',
  'reason',
  'symptom',
  'medic',
  'consent',
  'record',
]

describe('the F1 message bodies (the privacy rule)', () => {
  const link = 'https://app.medoflow.com/forms/open?t=abc'

  it('pre-visit form: the clinic, the time in the clinic zone and the link, word for word', () => {
    const message = preVisitForm({
      clinicName: 'Northside Physio',
      startTime: new Date('2026-12-16T09:30:00.000Z'),
      timezone: 'UTC',
      link,
    })
    expect(message).toEqual({
      subject: 'A short form from Northside Physio',
      body: `Northside Physio has a short form for you before your appointment on Wed 16 Dec at 9:30 AM: ${link}`,
    })
    const kolkata = preVisitForm({
      clinicName: 'C',
      startTime: new Date('2026-12-16T09:30:00.000Z'),
      timezone: 'Asia/Kolkata',
      link,
    })
    expect(kolkata.body).toContain('3:00 PM')
  })

  it('registration form: the clinic and the link, word for word', () => {
    expect(registrationForm({ clinicName: 'Northside Physio', link })).toEqual({
      subject: 'Your registration form for Northside Physio',
      body: `Northside Physio has asked you to fill in your registration form: ${link}`,
    })
  })

  it('neither says anything clinical or names the form', () => {
    for (const message of [
      preVisitForm({ clinicName: 'C', startTime: new Date(), timezone: 'UTC', link }),
      registrationForm({ clinicName: 'C', link }),
    ]) {
      const serialized = JSON.stringify(message).toLowerCase()
      for (const word of FORBIDDEN) expect(serialized).not.toContain(word)
    }
  })
})

describe("when the doctor's intake form is due", () => {
  const start = new Date('2026-12-16T10:00:00.000Z')
  const before = (m: number) => new Date(start.getTime() - m * 60_000)

  it('from the lead time until the visit starts', () => {
    expect(isPreVisitFormDue(start, 30, before(31))).toBe(false)
    expect(isPreVisitFormDue(start, 30, before(30))).toBe(true)
    expect(isPreVisitFormDue(start, 30, before(1))).toBe(true)
    expect(isPreVisitFormDue(start, 30, start)).toBe(false)
    expect(isPreVisitFormDue(start, 30, before(-5))).toBe(false)
  })

  it("follows each doctor's lead time", () => {
    expect(isPreVisitFormDue(start, 45, before(44))).toBe(true)
    expect(isPreVisitFormDue(start, 15, before(44))).toBe(false)
  })

  it('looks ahead exactly as far as the longest lead time a doctor may pick', () => {
    expect(PRE_VISIT_LOOKAHEAD_MS).toBe(INTAKE_LEAD_MINUTES_MAX * 60_000)
  })
})

describe('the recording-consent question on the onboarding form', () => {
  const fields = DEFAULT_ONBOARDING_TEMPLATE.fields

  it('is in the default onboarding form, a required Yes/No', () => {
    expect(fields).toContainEqual(RECORDING_CONSENT_FIELD)
    expect(RECORDING_CONSENT_FIELD.required).toBe(true)
    expect(RECORDING_CONSENT_FIELD.options.map((o) => o.value)).toEqual(['yes', 'no'])
    expect(consentFieldProblem(fields)).toBeNull()
  })

  it('may move, but not go, change wording, lose an option, or become optional', () => {
    expect(consentFieldProblem([RECORDING_CONSENT_FIELD])).toBeNull()
    expect(consentFieldProblem([])).not.toBeNull()
    expect(
      consentFieldProblem([{ ...RECORDING_CONSENT_FIELD, label: 'May we record?' }])
    ).not.toBeNull()
    expect(
      consentFieldProblem([
        { ...RECORDING_CONSENT_FIELD, options: [RECORDING_CONSENT_FIELD.options[0]] },
      ])
    ).not.toBeNull()
    expect(consentFieldProblem([{ ...RECORDING_CONSENT_FIELD, required: false }])).not.toBeNull()
    expect(consentFieldProblem('not a list')).not.toBeNull()
  })

  it('the create schema enforces it for onboarding forms only', () => {
    const general = {
      name: 'Any',
      scope: 'CLINIC',
      fields: [{ id: 'a', type: 'text', label: 'A' }],
    }
    expect(formTemplateCreateSchema.safeParse(general).success).toBe(true)
    expect(formTemplateCreateSchema.safeParse({ ...general, kind: 'ONBOARDING' }).success).toBe(
      false
    )
    expect(
      formTemplateCreateSchema.safeParse({ ...general, kind: 'ONBOARDING', fields }).success
    ).toBe(true)
    expect(formTemplateCreateSchema.safeParse({ ...general, kind: 'INTAKE' }).success).toBe(false)
  })
})

describe("the doctor's intake form", () => {
  it('defaults to a required reason for the visit', () => {
    expect(DEFAULT_PROVIDER_INTAKE.fields[0]).toMatchObject({ id: 'reason', required: true })
  })

  it('takes a whole-minute lead time from 15 to 120', () => {
    for (const leadMinutes of [15, 30, 120])
      expect(myIntakeUpdateSchema.safeParse({ leadMinutes }).success).toBe(true)
    for (const leadMinutes of [14, 121, 30.5, '30', null])
      expect(myIntakeUpdateSchema.safeParse({ leadMinutes }).success).toBe(false)
    expect(myIntakeUpdateSchema.safeParse({ kind: 'GENERAL' }).success).toBe(false)
  })
})
