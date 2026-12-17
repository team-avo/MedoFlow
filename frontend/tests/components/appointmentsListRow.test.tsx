/**
 * F17: the appointments list leads with the patient and the row opens the
 * visit.
 *
 * The page itself needs auth, routing and three API shapes to render, so what
 * is tested here is the behaviour F17 actually added, in the components that
 * carry it:
 *
 *  - AppTable.onRowClick, which existed unused and had no keyboard path at
 *    all on desktop, and which must not fire on top of a control inside the
 *    row;
 *  - the visit-type pill, which must stay silent for a row that predates the
 *    column rather than calling it a consultation;
 *  - the clinician popover, which must not fetch until it is opened;
 *  - isCancellable, which decides whether the status offers to cancel.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AppTable } from '@/components/ui-system/AppTable'
import { VisitTypeBadge } from '@/components/appointments/VisitTypeBadge'
import { ClinicianPopover } from '@/components/appointments/ClinicianPopover'
import { isCancellable } from '@/lib/cancellationPolicy'

const get = vi.fn()
vi.mock('@/lib/api', () => ({ default: { get: (...a: unknown[]) => get(...a) } }))

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

beforeEach(() => vi.clearAllMocks())

const rows = [
  { id: 'a1', patient: 'Ada Lovelace' },
  { id: 'a2', patient: 'Alan Turing' },
]

function renderTable(onRowClick: (r: (typeof rows)[number]) => void, onAction = vi.fn()) {
  return render(
    <AppTable
      data={rows}
      keyExtractor={(r) => r.id}
      onRowClick={onRowClick}
      rowLabel={(r) => `Open ${r.patient}'s visit`}
      columns={[
        { key: 'patient', header: 'Patient', render: (r) => r.patient },
        {
          key: 'actions',
          header: '',
          render: (r) => (
            <button type="button" onClick={() => onAction(r.id)}>
              Cancel series
            </button>
          ),
        },
      ]}
    />
  )
}

describe('a clickable row', () => {
  it('opens the visit on click', () => {
    const onRowClick = vi.fn()
    renderTable(onRowClick)
    fireEvent.click(screen.getByText('Ada Lovelace'))
    expect(onRowClick).toHaveBeenCalledWith(rows[0])
  })

  it('is reachable and operable from the keyboard', () => {
    const onRowClick = vi.fn()
    renderTable(onRowClick)
    const row = screen.getByRole('row', { name: "Open Ada Lovelace's visit" })
    expect(row).toHaveAttribute('tabindex', '0')

    fireEvent.keyDown(row, { key: 'Enter' })
    expect(onRowClick).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(row, { key: ' ' })
    expect(onRowClick).toHaveBeenCalledTimes(2)
    // Anything else is left to the browser.
    fireEvent.keyDown(row, { key: 'a' })
    expect(onRowClick).toHaveBeenCalledTimes(2)
  })

  it('does not fire when a control inside the row is used', () => {
    const onRowClick = vi.fn()
    const onAction = vi.fn()
    renderTable(onRowClick, onAction)
    fireEvent.click(screen.getAllByRole('button', { name: 'Cancel series' })[0]!)
    expect(onAction).toHaveBeenCalledWith('a1')
    // Cancelling a series must not also navigate away from the list.
    expect(onRowClick).not.toHaveBeenCalled()
  })

  it('stays a row, and does not answer to the name of the buttons inside it', () => {
    // The defect this pins: with role="button" on the <tr>, the row's
    // accessible name is computed from its contents, so it became "Ada
    // Lovelace Cancel series" and answered to a query for the button. An
    // e2e caught it by clicking the row instead of the cancel button and
    // navigating away before the confirm dialog could open. It also costs a
    // screen-reader user the table: a row that is a button is not a row.
    renderTable(vi.fn())
    const named = screen.getAllByRole('button', { name: 'Cancel series' })
    for (const el of named) expect(el.tagName).toBe('BUTTON')

    const row = screen.getByRole('row', { name: "Open Ada Lovelace's visit" })
    expect(row.tagName).toBe('TR')
    expect(row).not.toHaveAttribute('role')
  })
})

describe('the visit type pill', () => {
  it('names the three types', () => {
    const { rerender } = render(<VisitTypeBadge visitType="CONSULTATION" />)
    expect(screen.getByText('Consultation')).toBeInTheDocument()
    rerender(<VisitTypeBadge visitType="PROCEDURE" />)
    expect(screen.getByText('Procedure')).toBeInTheDocument()
    rerender(<VisitTypeBadge visitType="FOLLOW_UP" />)
    expect(screen.getByText('Follow-up')).toBeInTheDocument()
  })

  it('says nothing about a row that predates the column', () => {
    const { container } = render(<VisitTypeBadge visitType={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('the clinician popover', () => {
  const details = {
    id: 'pr1',
    firstName: 'Grace',
    lastName: 'Hopper',
    user: { id: 'u1', name: 'Grace Hopper', email: 'grace@clinic.test' },
    disciplines: [{ discipline: { id: 'd1', name: 'Dermatology' } }],
    locationAssignments: [
      { id: 'la1', isPrimary: true, location: { id: 'l1', name: 'Main Clinic', timezone: 'UTC' } },
    ],
    providerAvailability: [
      { id: 'av1', weekday: new Date().getDay(), startTime: '09:00', endTime: '17:00' },
    ],
  }

  const renderPopover = (canManage = false) =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ClinicianPopover providerId="pr1" name="Dr. Hopper" canManage={canManage} />
      </QueryClientProvider>
    )

  it('fetches nothing until it is opened, then shows who they are', async () => {
    get.mockResolvedValue({ data: { success: true, data: { provider: details } } })
    renderPopover(true)
    expect(get).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Dr. Hopper' }))
    await waitFor(() => expect(get).toHaveBeenCalledWith('/providers/pr1'))

    const panel = await screen.findByRole('dialog', { name: 'About Dr. Hopper' })
    expect(within(panel).getByText('Grace Hopper')).toBeInTheDocument()
    expect(within(panel).getByText('Dermatology')).toBeInTheDocument()
    expect(within(panel).getByText('grace@clinic.test')).toBeInTheDocument()
    expect(within(panel).getByText('Main Clinic')).toBeInTheDocument()
    expect(within(panel).getByText(/09:00 to 17:00/)).toBeInTheDocument()
    // Owners get through to the full screen; front desk does not.
    expect(within(panel).getByRole('link', { name: /Hours and services/ })).toHaveAttribute(
      'href',
      '/dashboard/providers/pr1/availability'
    )
  })

  it('offers no link to a screen the viewer cannot open', async () => {
    get.mockResolvedValue({ data: { success: true, data: { provider: details } } })
    renderPopover(false)
    fireEvent.click(screen.getByRole('button', { name: 'Dr. Hopper' }))
    const panel = await screen.findByRole('dialog', { name: 'About Dr. Hopper' })
    expect(within(panel).queryByRole('link')).toBeNull()
  })

  it('says so when the details cannot be loaded', async () => {
    get.mockRejectedValue(new Error('nope'))
    renderPopover()
    fireEvent.click(screen.getByRole('button', { name: 'Dr. Hopper' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/)
  })
})

describe('which visits the status offers to cancel', () => {
  const now = new Date('2027-01-10T12:00:00Z')
  const future = '2027-01-11T12:00:00Z'
  const past = '2027-01-09T12:00:00Z'

  it('offers a future booking that is still live', () => {
    for (const status of ['DRAFT', 'PENDING_PROVIDER_APPROVAL', 'PENDING_PAYMENT', 'CONFIRMED']) {
      expect(isCancellable({ status, startTime: future }, now), status).toBe(true)
    }
  })

  it('does not offer a visit that has happened or is already finished with', () => {
    expect(isCancellable({ status: 'CONFIRMED', startTime: past }, now)).toBe(false)
    for (const status of ['COMPLETED', 'CANCELLED', 'NO_SHOW', 'RESCHEDULED']) {
      expect(isCancellable({ status, startTime: future }, now), status).toBe(false)
    }
  })
})
