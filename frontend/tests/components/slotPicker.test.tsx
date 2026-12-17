/**
 * P0c: the shared slot picker.
 *
 * Most of these pin things three Playwright specs depend on. They look like
 * trivia and are not: `getByRole('button', { name: '10:00 AM' })`
 * breaks on any extra text inside a button, and `getByTestId('slot-option')
 * .first()` breaks if grouping ever reorders the earliest slot away from the
 * front.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SlotPicker } from '@/components/ui-system/SlotPicker'
import type { TimeSlot } from '@/lib/types/booking'

const DAY = '2026-12-16'

const slot = (start: string, providerId = 'p1'): TimeSlot => ({
  providerId,
  locationId: 'loc-1',
  serviceId: 's1',
  timezone: 'UTC',
  start,
  end: new Date(new Date(start).getTime() + 30 * 60_000).toISOString(),
})

const SLOTS = [
  slot(`${DAY}T09:00:00.000Z`),
  slot(`${DAY}T10:00:00.000Z`),
  slot(`${DAY}T14:00:00.000Z`),
  slot(`${DAY}T18:00:00.000Z`),
]

afterEach(() => {
  vi.unstubAllEnvs()
})

const renderPicker = (over: Partial<React.ComponentProps<typeof SlotPicker>> = {}) => {
  vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
  const onSelect = vi.fn()
  render(<SlotPicker slots={SLOTS} date={DAY} selectedStart={null} onSelect={onSelect} {...over} />)
  return { onSelect }
}

describe('SlotPicker', () => {
  it('renders one button per slot, grouped by part of day', () => {
    renderPicker()
    expect(screen.getAllByTestId('slot-option')).toHaveLength(4)
    expect(screen.getByRole('group', { name: 'Morning' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Afternoon' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Evening' })).toBeInTheDocument()

    const morning = screen.getByRole('group', { name: 'Morning' })
    expect(within(morning).getAllByTestId('slot-option')).toHaveLength(2)
  })

  it('names each button with nothing but its time, so exact role queries resolve', () => {
    renderPicker()
    // The spelling three e2e specs use. A string `name` here is already a
    // whole-string match, which is what Playwright's `exact: true` asks for.
    expect(screen.getByRole('button', { name: '9:00 AM' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '10:00 AM' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '2:00 PM' })).toBeInTheDocument()
  })

  it('keeps the earliest slot first in the DOM', () => {
    // new-appointment.spec.ts clicks `.first()` and expects the soonest time.
    renderPicker()
    expect(screen.getAllByTestId('slot-option')[0]).toHaveAccessibleName('9:00 AM')
  })

  it('marks only the chosen slot with aria-pressed', async () => {
    renderPicker({ selectedStart: `${DAY}T10:00:00.000Z` })
    const chosen = screen.getByRole('button', { name: '10:00 AM' })
    expect(chosen).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '9:00 AM' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('reports the whole slot, not just its start', async () => {
    const { onSelect } = renderPicker()
    await userEvent.click(screen.getByRole('button', { name: '2:00 PM' }))
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ start: `${DAY}T14:00:00.000Z`, locationId: 'loc-1' })
    )
  })

  it('omits bands with no slots', () => {
    renderPicker({ slots: [slot(`${DAY}T09:00:00.000Z`)] })
    expect(screen.getByRole('group', { name: 'Morning' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Afternoon' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Evening' })).not.toBeInTheDocument()
  })

  it('renders both clinicians when two offer the same time', () => {
    const at = `${DAY}T09:00:00.000Z`
    renderPicker({ slots: [slot(at, 'p1'), slot(at, 'p2')] })
    // Keying on the start alone would collapse these to one row.
    expect(screen.getAllByTestId('slot-option')).toHaveLength(2)
  })

  it('adds the date to a slot that falls on another day in the display zone', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'Asia/Kolkata')
    render(
      <SlotPicker
        slots={[slot(`${DAY}T19:00:00.000Z`)]}
        date={DAY}
        selectedStart={null}
        onSelect={vi.fn()}
      />
    )
    // 19:00 UTC is 00:30 on the 17th in Kolkata: the suffix is what stops the
    // list being ambiguous, and the slot must still be offered.
    const button = screen.getByTestId('slot-option')
    expect(button.textContent).toContain('Dec 17')
    expect(screen.getByRole('group', { name: 'Morning' })).toBeInTheDocument()
  })

  it('caps its height with an inline style, which cannot be dropped by the scanner', () => {
    const { container } = render(
      <SlotPicker
        slots={SLOTS}
        date={DAY}
        selectedStart={null}
        onSelect={vi.fn()}
        maxHeight="min(40vh, 320px)"
      />
    )
    const pane = container.firstElementChild as HTMLElement
    expect(pane.style.maxHeight).toBe('min(40vh, 320px)')
    expect(pane.className).toContain('overflow-y-auto')
  })

  it('disables every slot when asked', () => {
    renderPicker({ disabled: true })
    for (const button of screen.getAllByTestId('slot-option')) {
      expect(button).toBeDisabled()
    }
  })
})

/**
 * F20b: a dialog may read a day in a zone of its own.
 *
 * The New appointment dialog passes `timeZone` so a receptionist can read a
 * patient's hours without moving every other screen. The pair of assertions
 * below is the point: the label and the band have to move together, or a slot
 * files under Afternoon while its button reads 9:00 PM.
 */
describe('SlotPicker in an explicit zone', () => {
  it('reads both the label and the band in the zone it is given', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    render(
      <SlotPicker
        slots={[slot(`${DAY}T14:00:00.000Z`)]}
        date={DAY}
        selectedStart={null}
        onSelect={vi.fn()}
        timeZone="America/Los_Angeles"
      />
    )
    // 14:00 UTC is 6:00 AM in Los Angeles: morning there, afternoon in UTC.
    expect(screen.getByRole('button', { name: '6:00 AM' })).toBeInTheDocument()
    expect(screen.getByText('Morning')).toBeInTheDocument()
    expect(screen.queryByText('Afternoon')).not.toBeInTheDocument()
  })

  it('marks a slot that lands on another date in that zone', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    render(
      <SlotPicker
        slots={[slot(`${DAY}T23:30:00.000Z`)]}
        date={DAY}
        selectedStart={null}
        onSelect={vi.fn()}
        timeZone="Asia/Kolkata"
      />
    )
    // 23:30 UTC on the 16th is 05:00 on the 17th in Kolkata. The clinic day
    // asked for is still the 16th, so the button has to say which date it is.
    expect(screen.getByRole('button', { name: /5:00 AM · Thu, Dec 17/ })).toBeInTheDocument()
  })

  it('still follows the display zone when no zone is given', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    render(
      <SlotPicker
        slots={[slot(`${DAY}T14:00:00.000Z`)]}
        date={DAY}
        selectedStart={null}
        onSelect={vi.fn()}
      />
    )
    expect(screen.getByRole('button', { name: '2:00 PM' })).toBeInTheDocument()
    expect(screen.getByText('Afternoon')).toBeInTheDocument()
  })
})
