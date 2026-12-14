/**
 * F3.1: clicking a calendar block must answer "whose visit is this".
 *
 * The sheet named the patient, the service, the time and the status, but never
 * the clinician -- so it answered every question except the one the doctor
 * column was added for.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AppointmentSheet, type SheetAppointment } from '@/components/calendar/AppointmentSheet'

const getAppointmentById = vi.fn()
// The sheet also uses contactLabel (F1: hide a walk-in's placeholder
// address), so keep the real module and stub only the fetch.
vi.mock('@/lib/patientApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/patientApi')>()),
  getAppointmentById: (id: string) => getAppointmentById(id),
}))
vi.mock('@/hooks/useAppToast', () => ({
  useAppToast: () => ({ success: vi.fn(), error: vi.fn() }),
}))

const base: SheetAppointment = {
  id: 'a1',
  clinicId: 'c1',
  serviceId: 's1',
  providerId: 'p1',
  locationId: null,
  startTime: '2026-12-14T09:00:00.000Z',
  status: 'CONFIRMED',
  service: { id: 's1', name: 'Consultation' },
  patient: { id: 'pat1', name: 'Ada Lovelace' },
}

function renderSheet(appointment: SheetAppointment) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <AppointmentSheet
        appointment={appointment}
        open
        onOpenChange={() => {}}
        onSuccess={() => {}}
      />
    </QueryClientProvider>
  )
}

describe('AppointmentSheet clinician row', () => {
  it('names the clinician the caller passed', async () => {
    getAppointmentById.mockResolvedValue(base)
    renderSheet({ ...base, provider: { id: 'p1', firstName: 'Grace', lastName: 'Hopper' } })
    expect(await screen.findByText('Clinician')).toBeInTheDocument()
    expect(screen.getByText('Dr. Hopper')).toBeInTheDocument()
  })

  it('falls back to the fetched detail when the caller passes no provider', async () => {
    // The provider list payload leaves `provider` off; the detail fetch has it.
    getAppointmentById.mockResolvedValue({
      ...base,
      provider: { id: 'p2', firstName: 'Alan', lastName: 'Turing' },
    })
    renderSheet(base)
    expect(await screen.findByText('Dr. Turing')).toBeInTheDocument()
  })

  it('says Unassigned, in the same words as the grid, when there is no clinician', async () => {
    getAppointmentById.mockResolvedValue({ ...base, provider: null })
    renderSheet({ ...base, provider: null })
    expect(await screen.findByText('Unassigned')).toBeInTheDocument()
  })
})
