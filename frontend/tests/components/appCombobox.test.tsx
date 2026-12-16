/**
 * The searchable field that replaced a text box wired to a closed `<select>`.
 *
 * The contract worth pinning is the one the old pair broke: what you type has
 * to change what you can see. Everything else here (keyboard, Escape, the
 * empty state) is the behaviour a native select gave for free and a
 * hand-rolled control has to earn.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as React from 'react'
import { AppCombobox, type AppComboboxOption } from '@/components/ui-system'

const OPTIONS: AppComboboxOption[] = [
  { value: 'p1', label: 'Anika Rao', hint: 'anika@example.test' },
  { value: 'p2', label: 'Rohan Patel', hint: 'rohan@example.test' },
  { value: 'p3', label: 'Priya Anand', hint: null },
]

/** Controlled, like every real call site. */
function Harness({ onChange, initial = '' }: { onChange?: (v: string) => void; initial?: string }) {
  const [value, setValue] = React.useState(initial)
  return (
    <AppCombobox
      options={OPTIONS}
      value={value}
      onValueChange={(v) => {
        setValue(v)
        onChange?.(v)
      }}
      aria-label="Patient"
      placeholder="Search or select a patient"
      emptyMessage="No patients match that search."
    />
  )
}

describe('AppCombobox', () => {
  it('narrows the visible list as the user types', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('combobox', { name: 'Patient' }))
    expect(screen.getAllByRole('option')).toHaveLength(3)

    await user.keyboard('rohan')
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]).toHaveTextContent('Rohan Patel')
  })

  it('searches the hint as well as the label, so two people with one name are separable', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('combobox', { name: 'Patient' }))
    await user.keyboard('anika@')
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.getByRole('option')).toHaveTextContent('Anika Rao')
  })

  it('says so when nothing matches, instead of showing an empty box', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    await user.click(screen.getByRole('combobox', { name: 'Patient' }))
    await user.keyboard('zzzz')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByText('No patients match that search.')).toBeInTheDocument()
  })

  it('reports the value, not the label, when an option is clicked', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    await user.click(screen.getByRole('combobox', { name: 'Patient' }))
    await user.click(screen.getByRole('option', { name: /Priya Anand/ }))

    expect(onChange).toHaveBeenCalledWith('p3')
    expect(screen.getByRole('combobox', { name: 'Patient' })).toHaveValue('Priya Anand')
  })

  it('can be driven by the keyboard alone', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    // Focus opens the list with the first row highlighted, so one ArrowDown
    // lands on the second option rather than merely opening.
    await user.tab()
    expect(screen.getByRole('combobox', { name: 'Patient' })).toHaveFocus()
    await user.keyboard('{ArrowDown}{Enter}')

    expect(onChange).toHaveBeenCalledWith('p2')
    expect(screen.getByRole('combobox', { name: 'Patient' })).toHaveValue('Rohan Patel')
  })

  it('marks the chosen option selected, and points aria-activedescendant at the highlight', async () => {
    const user = userEvent.setup()
    render(<Harness initial="p2" />)

    const input = screen.getByRole('combobox', { name: 'Patient' })
    await user.click(input)

    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Rohan Patel')
    const active = input.getAttribute('aria-activedescendant')
    expect(active).toBeTruthy()
    expect(document.getElementById(active!)).toHaveAttribute('role', 'option')
  })

  it('shows the chosen label again after a search is abandoned with Escape', async () => {
    const user = userEvent.setup()
    render(<Harness initial="p1" />)

    const input = screen.getByRole('combobox', { name: 'Patient' })
    await user.click(input)
    await user.keyboard('roh')
    expect(input).toHaveValue('roh')

    await user.keyboard('{Escape}')
    expect(input).toHaveValue('Anika Rao')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('clears the selection', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Harness onChange={onChange} initial="p1" />)

    await user.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(onChange).toHaveBeenCalledWith('')
    expect(screen.getByRole('combobox', { name: 'Patient' })).toHaveValue('')
  })

  it('exposes the expanded state, so a screen reader is told the list opened', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    const input = screen.getByRole('combobox', { name: 'Patient' })
    expect(input).toHaveAttribute('aria-expanded', 'false')
    await user.click(input)
    expect(input).toHaveAttribute('aria-expanded', 'true')
  })
})
