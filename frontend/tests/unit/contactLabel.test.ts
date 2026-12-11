/**
 * A patient added at the desk with only a phone number gets a non-routable
 * `*@patients.invalid` address. The picker shows an email purely to tell two
 * patients of the same name apart, so a placeholder must never be rendered —
 * staff saw "Rosa Mendel — walkin+1bf16621-...@patients.invalid".
 */
import { describe, expect, it } from 'vitest'
import { contactLabel } from '@/lib/patientApi'

describe('contactLabel', () => {
  it('shows a real address', () => {
    expect(contactLabel('ada@example.test')).toBe('ada@example.test')
  })

  it('hides the walk-in placeholder', () => {
    expect(contactLabel('walkin+1bf16621-61af-48cb@patients.invalid')).toBeNull()
  })

  it('handles a missing address', () => {
    expect(contactLabel(null)).toBeNull()
    expect(contactLabel(undefined)).toBeNull()
    expect(contactLabel('')).toBeNull()
  })
})
