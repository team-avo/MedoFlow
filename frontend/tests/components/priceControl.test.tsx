/**
 * F19: the inline price editor used on every screen where a price is set.
 *
 * The rules it has to keep: it refuses exactly what the API refuses and never
 * calls it with a value the API would reject; a cleared field sends null, not
 * zero, where clearing is allowed; and a price that is inherited reads as
 * inherited rather than as a blank.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

import { MAX_PRICE, PriceControl } from '@/components/common/PriceControl'

const onSave = vi.fn()

const renderControl = (props: Partial<React.ComponentProps<typeof PriceControl>> = {}) =>
  render(
    <PriceControl
      id="my-follow-up-s1"
      label="My follow-up price for Consult"
      value={null}
      canEdit
      onSave={onSave}
      {...props}
    />
  )

const openEditor = () =>
  fireEvent.click(screen.getByRole('button', { name: 'My follow-up price for Consult' }))

beforeEach(() => vi.clearAllMocks())

describe('PriceControl', () => {
  it('saves a price the API would accept', () => {
    renderControl({ value: '60' })
    expect(screen.getByText('$60')).toBeInTheDocument()
    openEditor()
    fireEvent.change(screen.getByLabelText('My follow-up price for Consult'), {
      target: { value: '45.50' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith(45.5)
  })

  it('treats a deliberate zero as a price', () => {
    renderControl({ value: '60' })
    openEditor()
    fireEvent.change(screen.getByLabelText('My follow-up price for Consult'), {
      target: { value: '0' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith(0)
  })

  it.each(['-1', 'abc', '1.234', String(MAX_PRICE + 1)])(
    'refuses %j without calling the API',
    (value) => {
      renderControl({ allowEmpty: true })
      openEditor()
      const field = screen.getByLabelText('My follow-up price for Consult')
      fireEvent.change(field, { target: { value } })
      expect(field).toHaveAttribute('aria-invalid', 'true')
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
      fireEvent.submit(field.closest('form')!)
      expect(onSave).not.toHaveBeenCalled()
    }
  )

  it('sends null for a cleared field where clearing is allowed', () => {
    renderControl({ value: '60', allowEmpty: true })
    openEditor()
    fireEvent.change(screen.getByLabelText('My follow-up price for Consult'), {
      target: { value: '' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith(null)
  })

  it('refuses a cleared field where a price is required', () => {
    renderControl({ value: '60', allowEmpty: false })
    openEditor()
    const field = screen.getByLabelText('My follow-up price for Consult')
    fireEvent.change(field, { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.submit(field.closest('form')!)
    expect(onSave).not.toHaveBeenCalled()
  })

  it('shows an inherited price as inherited, not as a blank', () => {
    renderControl({ value: null, inheritedLabel: 'Clinic price, $120' })
    expect(screen.getByText('Clinic price, $120')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'My follow-up price for Consult' })
    ).toHaveTextContent('Set price')
  })

  it('renders no control at all without permission', () => {
    renderControl({ value: '60', canEdit: false })
    expect(screen.getByText('$60')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'My follow-up price for Consult' })
    ).not.toBeInTheDocument()
  })

  it('does not save while a save is already in flight', () => {
    renderControl({ value: '60', isSaving: true })
    openEditor()
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled()
  })
})
