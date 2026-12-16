/**
 * F16: the shared weekly-hours editor, which both the doctor's own screen and
 * the admin's screen for one clinician render.
 *
 * The axios instance is mocked rather than the API module, so these also
 * prove the scope actually changes the URL: a doctor's edit must go to
 * /providers/me and never to /providers/:id, which they are not allowed to
 * call.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AvailabilityEditor } from '@/components/availability/AvailabilityEditor'

const get = vi.fn()
const post = vi.fn()
const put = vi.fn()
const del = vi.fn()
vi.mock('@/lib/api', () => ({
  default: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    put: (...a: unknown[]) => put(...a),
    delete: (...a: unknown[]) => del(...a),
  },
}))

const toastError = vi.fn()
vi.mock('@/hooks/useAppToast', () => ({
  useAppToast: () => ({
    success: vi.fn(),
    error: toastError,
    info: vi.fn(),
    warning: vi.fn(),
    show: vi.fn(),
  }),
}))

const thursday = {
  id: 'av1',
  weekday: 4,
  startTime: '09:00',
  endTime: '17:00',
  locationId: 'loc1',
  location: { id: 'loc1', name: 'Main Clinic', timezone: 'America/Chicago' },
}

const timeOffBlock = {
  id: 'un1',
  date: '2027-03-04T00:00:00.000Z',
  startTime: '13:00',
  endTime: '17:00',
  reason: 'Conference',
}

function mockReads(
  windows: (typeof thursday)[] = [thursday],
  blocks: (typeof timeOffBlock)[] = [timeOffBlock]
) {
  get.mockImplementation((url: string) =>
    url.endsWith('/unavailability')
      ? Promise.resolve({ data: { success: true, data: { unavailability: blocks } } })
      : Promise.resolve({ data: { success: true, data: { availability: windows } } })
  )
}

const renderEditor = (props: React.ComponentProps<typeof AvailabilityEditor>) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AvailabilityEditor {...props} />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.clearAllMocks()
})

describe('AvailabilityEditor', () => {
  it('reads a doctor their own hours from /providers/me', async () => {
    mockReads()
    renderEditor({ scope: { kind: 'me' }, possessive: 'your' })

    await screen.findByDisplayValue('09:00')
    expect(get).toHaveBeenCalledWith('/providers/me/availability')
    expect(get).toHaveBeenCalledWith('/providers/me/unavailability')
    // Every weekday is listed, so "I do not work Mondays" is visible rather
    // than merely absent.
    expect(screen.getByRole('heading', { name: 'Thursday' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Monday' })).toBeInTheDocument()
    expect(screen.getAllByText('Not working')).toHaveLength(6)
    expect(screen.getByText(/Main Clinic/)).toBeInTheDocument()
  })

  it('reads an admin one clinician', async () => {
    mockReads()
    renderEditor({ scope: { kind: 'provider', providerId: 'p9' }, possessive: "this clinician's" })

    await screen.findByDisplayValue('09:00')
    expect(get).toHaveBeenCalledWith('/providers/p9/availability')
    expect(get).not.toHaveBeenCalledWith('/providers/me/availability')
  })

  it('saves a shortened Thursday', async () => {
    mockReads()
    put.mockResolvedValue({
      data: { success: true, data: { availability: { ...thursday, endTime: '13:00' } } },
    })
    renderEditor({ scope: { kind: 'me' } })

    const end = await screen.findByDisplayValue('17:00')
    fireEvent.change(end, { target: { value: '13:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/providers/me/availability/av1', {
        startTime: '09:00',
        endTime: '13:00',
      })
    )
  })

  it('refuses to send a window shorter than one appointment', async () => {
    mockReads()
    renderEditor({ scope: { kind: 'me' } })

    const end = await screen.findByDisplayValue('17:00')
    fireEvent.change(end, { target: { value: '09:00' } })

    expect(screen.getByText('The end time must be after the start time.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(put).not.toHaveBeenCalled()
  })

  it('asks before removing hours that strand bookings, then forces', async () => {
    mockReads()
    del.mockResolvedValueOnce({
      data: {
        success: true,
        data: { requiresConfirmation: true, affectedCount: 3, affectedAppointmentIds: ['a', 'b'] },
      },
    })
    renderEditor({ scope: { kind: 'me' } })

    const thursdayRow = await screen.findByRole('region', { name: 'Thursday' })
    fireEvent.click(within(thursdayRow).getByRole('button', { name: /Remove/ }))
    await waitFor(() =>
      expect(del).toHaveBeenCalledWith('/providers/me/availability/av1', {
        data: {},
      })
    )

    // The impact modal, not a silent delete, and worded for a removal.
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('This will affect 3 appointments')
    expect(dialog).toHaveTextContent('This removal will affect')
    del.mockResolvedValueOnce({ data: { success: true, data: { deleted: true } } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove anyway' }))

    await waitFor(() =>
      expect(del).toHaveBeenLastCalledWith('/providers/me/availability/av1', {
        data: { force: true },
      })
    )
  })

  it('adds a half day off and lists what is already blocked', async () => {
    mockReads()
    post.mockResolvedValue({ data: { success: true, data: { unavailability: { id: 'un2' } } } })
    renderEditor({ scope: { kind: 'me' } })

    expect(await screen.findByText('Conference', { exact: false })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/^Date/), { target: { value: '2027-04-01' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add time off' }))

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/providers/me/unavailability', { date: '2027-04-01' })
    )
  })

  it('says so when the hours cannot be loaded', async () => {
    get.mockRejectedValue(new Error('nope'))
    renderEditor({ scope: { kind: 'me' } })

    const alerts = await screen.findAllByRole('alert')
    expect(alerts.map((a) => a.textContent).join(' ')).toMatch(/hours could not be loaded/)
  })
})
