/**
 * F2: the shared day/week schedule grid. The cases that matter are the two
 * bugs the old per-cell rendering had: a double-booked slot showed only one
 * visit, and a visit starting off the half-hour showed none at all.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ScheduleGrid, type ScheduleColumn } from '@/components/calendar/ScheduleGrid'
import type { CalendarAppointment } from '@/lib/calendarApi'

const DAY = '2026-12-14'

const apt = (over: Partial<CalendarAppointment> & { id: string }): CalendarAppointment => ({
  clinicId: 'c1',
  providerId: 'p1',
  serviceId: 's1',
  patientId: 'pat1',
  locationId: null,
  startTime: `${DAY}T09:00:00.000Z`,
  endTime: `${DAY}T09:30:00.000Z`,
  status: 'CONFIRMED',
  location: null,
  service: { id: 's1', name: 'Consultation' },
  patient: { id: 'pat1', name: 'Ada Lovelace' },
  provider: { id: 'p1', firstName: 'Grace', lastName: 'Hopper' },
  ...over,
})

const column = (appointments: CalendarAppointment[]): ScheduleColumn[] => [
  { key: DAY, appointments },
]

describe('ScheduleGrid', () => {
  it('renders both visits in a double-booked slot, side by side', () => {
    render(
      <ScheduleGrid
        columns={column([
          apt({ id: 'a', patient: { id: 'p-a', name: 'Ada Lovelace' } }),
          apt({ id: 'b', patient: { id: 'p-b', name: 'Alan Turing' } }),
        ])}
      />
    )

    // Both are present: the old grid dropped the second entirely.
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument()
    expect(screen.getByText('Alan Turing')).toBeInTheDocument()

    // And they share the column rather than stacking on top of each other.
    const blocks = screen.getAllByLabelText(/ at /)
    expect(blocks).toHaveLength(2)
    const widths = blocks.map((b) => b.style.width)
    expect(new Set(widths)).toEqual(new Set(['calc(50% - 8px)']))
    expect(blocks.map((b) => b.style.left)).toEqual(
      expect.arrayContaining(['calc(0% + 4px)', 'calc(50% + 4px)'])
    )
  })

  it('places every cell explicitly, so the hour rail cannot drift', () => {
    // The appointment overlay is an explicitly-placed grid item covering the
    // day columns for every slot row. CSS grid reserves an explicitly-placed
    // area whatever the DOM order, so an auto-placed cell is pushed PAST it:
    // the grid grew from 31 rows to 46 and the hour rail slid away from the
    // blocks it labels. Every cell carries its own row and column now.
    const { container } = render(<ScheduleGrid columns={column([apt({ id: 'a' })])} />)
    const grid = container.querySelector('div.grid') as HTMLElement
    const placed = Array.from(grid.children).filter(
      (c) => !!(c as HTMLElement).style.gridRow && !!(c as HTMLElement).style.gridColumn
    )
    expect(placed).toHaveLength(grid.children.length)
  })

  it('names the day and the meridiem in the block label', () => {
    // Pinned, or the clock moves with whoever runs the suite.
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    // The block's visible text is a bare "4:30", unambiguous on screen,
    // because the column header gives the day and the hour rail gives the half
    // of the day. A screen reader gets neither, so the label must carry both.
    render(
      <ScheduleGrid
        columns={column([
          apt({
            id: 'pm',
            startTime: `${DAY}T16:30:00.000Z`,
            endTime: `${DAY}T17:00:00.000Z`,
            patient: { id: 'p-pm', name: 'Ada Lovelace' },
          }),
        ])}
      />
    )

    const block = screen.getByLabelText(/Ada Lovelace at /)
    const label = block.getAttribute('aria-label')
    expect(label).toMatch(/PM/)
    expect(label).toMatch(/Dec 14/)
    // ...while the block itself stays compact.
    expect(label).toContain('4:30 PM')
    expect(block.textContent).toContain('4:30')
    expect(block.textContent).not.toContain('PM')
    vi.unstubAllEnvs()
  })

  it('labels every hour exactly once', () => {
    render(<ScheduleGrid columns={column([])} />)
    // Rows are hourly now, so each hour appears once and none is blank. The
    // older failure this guards against was the opposite: a label on every
    // 30-minute row, so the rail read "6 AM, 6 AM, 7 AM, 7 AM, ...".
    expect(screen.getAllByText('6 AM')).toHaveLength(1)
    expect(screen.getAllByText('7 AM')).toHaveLength(1)
  })

  it('covers the whole day, midnight to midnight', () => {
    render(<ScheduleGrid columns={column([])} />)
    // The grid used to begin at 6 AM and stop at 9 PM, so a visit outside
    // those hours was fetched and then hidden. These four labels are the
    // corners of the day that did not exist.
    for (const label of ['12 AM', '5 AM', '9 PM', '11 PM']) {
      expect(screen.getAllByText(label)).toHaveLength(1)
    }
  })

  it('draws a visit at either end of the day, where the old grid lost it', () => {
    // Pinned, because these are exact offsets and the fixtures are in UTC:
    // unstubbed, the runner's own zone would shift them.
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    render(
      <ScheduleGrid
        columns={column([
          apt({
            id: 'dawn',
            patient: { id: 'p-dawn', name: 'Dawn Patient' },
            startTime: `${DAY}T05:30:00.000Z`,
            endTime: `${DAY}T06:00:00.000Z`,
          }),
          apt({
            id: 'night',
            patient: { id: 'p-night', name: 'Night Patient' },
            startTime: `${DAY}T22:00:00.000Z`,
            endTime: `${DAY}T22:30:00.000Z`,
          }),
        ])}
      />
    )
    const top = (label: RegExp) => (screen.getByLabelText(label) as HTMLElement).style.top

    // Exact offsets, because "not at the top" is not a strong enough claim:
    // the old geometry clamped a 5:30 visit to the 6 AM row and still gave it
    // a 4px offset, so it would have passed a weaker test while being drawn
    // half an hour late. 330 minutes * 1.6 px + the 2px half-gap.
    expect(top(/Dawn Patient at /)).toBe(`${330 * 1.6 + 2}px`)
    // 22:00 is beyond the old grid's last row entirely, where the overlay's
    // overflow-hidden made it invisible.
    expect(top(/Night Patient at /)).toBe(`${1320 * 1.6 + 2}px`)
    vi.unstubAllEnvs()
  })

  it('renders a visit that does not start on the half hour', () => {
    // 09:15 produces a fractional slot offset, which `top === rowIdx` never
    // matched, so this appointment used to be invisible.
    render(
      <ScheduleGrid
        columns={column([
          apt({
            id: 'odd',
            startTime: `${DAY}T09:15:00.000Z`,
            endTime: `${DAY}T09:45:00.000Z`,
            patient: { id: 'p-o', name: 'Odd Hours' },
          }),
        ])}
      />
    )
    expect(screen.getByText('Odd Hours')).toBeInTheDocument()
  })

  it('gives a lone visit the full column width', () => {
    render(<ScheduleGrid columns={column([apt({ id: 'a' })])} />)
    expect(screen.getByLabelText(/ at /)).toHaveStyle({ width: 'calc(100% - 8px)' })
  })

  it('names the doctor only when asked', () => {
    const { rerender } = render(<ScheduleGrid columns={column([apt({ id: 'a' })])} />)
    expect(screen.queryByText('Dr. Hopper')).not.toBeInTheDocument()

    rerender(<ScheduleGrid columns={column([apt({ id: 'a' })])} showProvider />)
    expect(screen.getByText('Dr. Hopper')).toBeInTheDocument()
  })

  it('calls back with the appointment that was clicked', async () => {
    const onSelect = vi.fn()
    render(
      <ScheduleGrid
        columns={column([
          apt({ id: 'a', patient: { id: 'p-a', name: 'Ada Lovelace' } }),
          apt({ id: 'b', patient: { id: 'p-b', name: 'Alan Turing' } }),
        ])}
        onSelect={onSelect}
      />
    )
    await userEvent.click(screen.getByLabelText(/Alan Turing at/))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ id: 'b' })
  })

  it('is not interactive when no handler is given (the read-only scribe view)', () => {
    render(<ScheduleGrid columns={column([apt({ id: 'a' })])} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('renders seven columns for a week and places each visit in its own day', () => {
    const days = ['2026-12-14', '2026-12-15', '2026-12-16']
    const columns: ScheduleColumn[] = days.map((d, i) => ({
      key: d,
      appointments: [
        apt({
          id: `a${i}`,
          startTime: `${d}T09:00:00.000Z`,
          endTime: `${d}T09:30:00.000Z`,
          patient: { id: `p${i}`, name: `Patient ${i}` },
        }),
      ],
    }))
    render(<ScheduleGrid columns={columns} onSelect={vi.fn()} />)
    days.forEach((_, i) => expect(screen.getByText(`Patient ${i}`)).toBeInTheDocument())
    expect(screen.getAllByRole('button')).toHaveLength(3)
  })

  it('shows an empty day without blowing up', () => {
    render(<ScheduleGrid columns={column([])} onSelect={vi.fn()} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('ScheduleGrid legibility on a short block', () => {
  it('keeps the clinician on a 30-minute block and drops the service instead', () => {
    // The reported defect: at the old row height a 30-minute block had 24px of
    // content for three lines, so the clinician was clipped out of existence.
    render(<ScheduleGrid columns={column([apt({ id: 'a' })])} showProvider />)
    expect(screen.getByText('Dr. Hopper')).toBeInTheDocument()
    expect(screen.queryByText('Consultation')).not.toBeInTheDocument()
  })

  it('shows the service as well once the block is an hour long', () => {
    render(
      <ScheduleGrid
        columns={column([
          apt({ id: 'a', startTime: `${DAY}T09:00:00.000Z`, endTime: `${DAY}T10:00:00.000Z` }),
        ])}
        showProvider
      />
    )
    expect(screen.getByText('Dr. Hopper')).toBeInTheDocument()
    expect(screen.getByText('Consultation')).toBeInTheDocument()
  })

  it('never loses what a compact block leaves out: hover and the label carry it', () => {
    render(<ScheduleGrid columns={column([apt({ id: 'a' })])} showProvider />)
    const block = screen.getByLabelText(/Ada Lovelace at /)
    expect(block.getAttribute('title')).toContain('Consultation')
    expect(block.getAttribute('title')).toContain('Dr. Hopper')
    // The clinician is in the accessible name too, since a screen reader has
    // neither the hover nor the column header to fall back on.
    expect(block.getAttribute('aria-label')).toContain('Dr. Hopper')
  })
})

describe('ScheduleGrid headers come from the date key', () => {
  it('reads the same date whatever the display zone', () => {
    // The header used to be formatted from a separate Date, so it could disagree
    // with the blocks beneath it. Both now derive from this one key.
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'Asia/Kolkata')
    const { unmount } = render(<ScheduleGrid columns={[{ key: DAY, appointments: [] }]} />)
    expect(screen.getByText('Mon')).toBeInTheDocument()
    expect(screen.getByText('14')).toBeInTheDocument()
    unmount()

    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'America/Los_Angeles')
    render(<ScheduleGrid columns={[{ key: DAY, appointments: [] }]} />)
    expect(screen.getByText('Mon')).toBeInTheDocument()
    expect(screen.getByText('14')).toBeInTheDocument()
    vi.unstubAllEnvs()
  })
})

describe('a follow-up on the grid (F10)', () => {
  it('marks the block with an icon and puts the word where a compact block is read', () => {
    render(
      <ScheduleGrid
        columns={column([apt({ id: 'f', visitType: 'FOLLOW_UP', followUpForId: 'origin' })])}
      />
    )

    // The label and the title are the documented recovery path for anything a
    // 30-minute block drops, so the marker has to be in both. An icon alone
    // would be invisible to a screen reader and to anyone hovering.
    const block = screen.getByLabelText(/ at /)
    expect(block.getAttribute('aria-label')).toMatch(/Follow-up$/)
    expect(block.getAttribute('title')).toMatch(/Follow-up$/)
  })

  it('leaves an ordinary visit unmarked', () => {
    render(<ScheduleGrid columns={column([apt({ id: 'c', visitType: 'CONSULTATION' })])} />)
    const block = screen.getByLabelText(/ at /)
    expect(block.getAttribute('aria-label')).not.toMatch(/Follow-up/)
    expect(block.getAttribute('title')).not.toMatch(/Follow-up/)
  })
})
