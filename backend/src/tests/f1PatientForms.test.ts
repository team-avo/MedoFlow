/**
 * F1: the pure parts of patient forms. The integration suite
 * (integration/f1PatientForms.int.test.ts) covers the rest over HTTP.
 *
 *  - The two new message bodies follow the F2 privacy rule: the clinic, a time
 *    and a link, nothing else.
 *  - When the doctor's intake form is due.
 *  - The recording-consent question on the onboarding form can't be removed or
 *    have the meaning of its answers changed; F9 lets a clinic reword it.
 *  - F9: the per-response consent-wording snapshot, and terms blocks.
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
  CONSENT_SNAPSHOT_SUFFIX,
  answerProblems,
  consentFieldProblem,
  formTemplateCreateSchema,
  myIntakeUpdateSchema,
  stampConsentWording,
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

  const relabelled = (yes: string, no: string) => [
    {
      ...RECORDING_CONSENT_FIELD,
      options: [
        { value: 'yes', label: yes },
        { value: 'no', label: no },
      ],
    },
  ]

  it('F9: may move and be reworded, question and both answers alike', () => {
    expect(consentFieldProblem([RECORDING_CONSENT_FIELD])).toBeNull()
    expect(
      consentFieldProblem([{ ...RECORDING_CONSENT_FIELD, label: 'May we record?' }])
    ).toBeNull()
    expect(consentFieldProblem(relabelled('I agree', 'I do not agree'))).toBeNull()
    // placeholder is cosmetic on a select and never read, so it left the key.
    expect(
      consentFieldProblem([{ ...RECORDING_CONSENT_FIELD, placeholder: 'Pick one' }])
    ).toBeNull()
  })

  it('F9: but not go, nor change what its answers mean', () => {
    expect(consentFieldProblem([])).not.toBeNull()
    expect(consentFieldProblem('not a list')).not.toBeNull()
    // an option VALUE is the consent signal itself
    expect(
      consentFieldProblem([
        {
          ...RECORDING_CONSENT_FIELD,
          options: [
            { value: 'agree', label: 'Yes, I agree' },
            { value: 'no', label: 'No, do not record' },
          ],
        },
      ])
    ).not.toBeNull()
    // reordered, so a stored 'yes' would sit in the No slot
    expect(
      consentFieldProblem([
        { ...RECORDING_CONSENT_FIELD, options: [...RECORDING_CONSENT_FIELD.options].reverse() },
      ])
    ).not.toBeNull()
    expect(
      consentFieldProblem([
        { ...RECORDING_CONSENT_FIELD, options: [RECORDING_CONSENT_FIELD.options[0]] },
      ])
    ).not.toBeNull()
    expect(
      consentFieldProblem([
        {
          ...RECORDING_CONSENT_FIELD,
          options: [...RECORDING_CONSENT_FIELD.options, { value: 'maybe', label: 'Later' }],
        },
      ])
    ).not.toBeNull()
    // an unanswered consent reads as null, which getConsentState treats as
    // "no answer from the form", not as a refusal.
    expect(consentFieldProblem([{ ...RECORDING_CONSENT_FIELD, required: false }])).not.toBeNull()
    expect(consentFieldProblem([{ ...RECORDING_CONSENT_FIELD, type: 'text' }])).not.toBeNull()
    // a follow-up would store a key nothing downstream reads
    expect(
      consentFieldProblem([
        {
          ...RECORDING_CONSENT_FIELD,
          followUp: { label: 'Which?', options: [{ value: 'a', label: 'A' }] },
        },
      ])
    ).not.toBeNull()
  })

  it('F9: both answers must be worded, and must read differently', () => {
    expect(consentFieldProblem(relabelled('I agree', 'I agree'))).toMatch(/read differently/)
    expect(consentFieldProblem(relabelled('   ', 'No'))).toMatch(/need wording/)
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
    // F9: a reworded onboarding form now parses.
    expect(
      formTemplateCreateSchema.safeParse({
        ...general,
        kind: 'ONBOARDING',
        fields: [
          { id: 'a', type: 'text', label: 'A' },
          { ...RECORDING_CONSENT_FIELD, label: 'May we record your visit?' },
        ],
      }).success
    ).toBe(true)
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

// ── F9: the consent-wording snapshot ────────────────────────────────────────

describe('stampConsentWording (F9)', () => {
  const KEY = `recordingConsent${CONSENT_SNAPSHOT_SUFFIX}`
  const reworded = {
    ...RECORDING_CONSENT_FIELD,
    label: 'May we record your visit?',
    options: [
      { value: 'yes', label: 'Please do' },
      { value: 'no', label: 'Please do not' },
    ],
  }
  const answers = { recordingConsent: 'yes', allergies: 'none' }

  it('keeps the question AND the answer wording the patient saw', () => {
    const out = stampConsentWording('ONBOARDING', [reworded], answers)
    expect(out[KEY]).toEqual({
      label: 'May we record your visit?',
      options: [
        { value: 'yes', label: 'Please do' },
        { value: 'no', label: 'Please do not' },
      ],
    })
    // the answers themselves are untouched
    expect(out.recordingConsent).toBe('yes')
    expect(out.allergies).toBe('none')
  })

  it('overwrites anything the client sent under that key', () => {
    const forged = { ...answers, [KEY]: { label: 'You agreed to everything', options: [] } }
    const out = stampConsentWording('ONBOARDING', [reworded], forged)
    expect(out[KEY]).toEqual({
      label: 'May we record your visit?',
      options: reworded.options,
    })
  })

  it('does nothing for a form that is not the onboarding form', () => {
    expect(stampConsentWording('GENERAL', [reworded], answers)).toEqual(answers)
    expect(stampConsentWording('INTAKE', [reworded], answers)).toEqual(answers)
  })

  it('does nothing when the consent question or its answer is absent', () => {
    expect(stampConsentWording('ONBOARDING', [], answers)).toEqual(answers)
    expect(stampConsentWording('ONBOARDING', [reworded], { allergies: 'none' })).toEqual({
      allergies: 'none',
    })
  })

  it('is rejected when a client supplies it, so it can only come from the server', () => {
    const fields = [RECORDING_CONSENT_FIELD] as never
    expect(answerProblems(fields, { recordingConsent: 'yes' })).toEqual([])
    // Cast: the key is deliberately not a valid answer shape, which is the point.
    const forged = { recordingConsent: 'yes', [KEY]: 'x' } as never
    expect(answerProblems(fields, forged)).toEqual([`Unknown field "${KEY}"`])
  })
})

// ── The withdrawn terms block ───────────────────────────────────────────────

describe('a terms block is no longer a field type', () => {
  // F9 added a read-only `terms` type for clinic-written terms (H1). It was
  // withdrawn on 2026-12-17: the patient terms are the same for every clinic
  // and live on one page the onboarding form links to. A migration stripped
  // the blocks already saved, so nothing should accept one again.
  const terms = {
    id: 'clinicTerms',
    type: 'terms',
    label: 'Recording and your notes',
    content: 'A paragraph the patient reads.',
  }
  const question = { id: 'allergies', type: 'text', label: 'Any allergies?', required: true }

  it('is rejected by the template schema', () => {
    const result = formTemplateCreateSchema.safeParse({
      name: 'Onboarding',
      scope: 'CLINIC',
      fields: [terms, question],
    })
    expect(result.success).toBe(false)
  })

  it('drops a body field a stale builder tab still sends', () => {
    // `formField` is not strict, so `content` is stripped rather than
    // refused. That is the kinder failure: a browser tab opened before this
    // change can still save the form, and the key simply does not survive.
    const result = formTemplateCreateSchema.safeParse({
      name: 'Onboarding',
      scope: 'CLINIC',
      fields: [{ ...question, content: 'A paragraph the patient reads.' }],
    })
    expect(result.success).toBe(true)
    expect(result.success && result.data.fields[0]).not.toHaveProperty('content')
  })
})
