/**
 * F2: the shared day/week schedule grid. The cases that matter are the two
 * bugs the old per-cell rendering had — a double-booked slot showed only one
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
  { key: DAY, date: new Date(`${DAY}T12:00:00.000Z`), appointments },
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
      date: new Date(`${d}T12:00:00.000Z`),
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
