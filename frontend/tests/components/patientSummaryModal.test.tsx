/**
 * F12: the patient summary modal.
 *
 * What is tested here is the four ways this can be wrong in a way that misleads
 * a clinician, rather than the layout:
 *
 *  - an unconfigured AI provider, which is the hosted app's state today, must
 *    read as "not switched on" and must still list the visits. An error, or an
 *    empty panel, would both be read as "no history";
 *  - a patient with no approved notes must say so, not show a blank summary;
 *  - the provenance line must name the visit count the server recorded, since
 *    that is the only thing making a rolling summary checkable;
 *  - the fetch must not happen until the modal is open: the endpoint writes an
 *    audit row per visit read, so an unopened modal would forge a read.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PatientSummaryModal } from '@/components/patient/PatientSummaryModal'

const get = vi.fn()
vi.mock('@/lib/api', () => ({ default: { get: (...a: unknown[]) => get(...a) } }))

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}))

beforeEach(() => vi.clearAllMocks())

const visit = {
  id: 'apt-1',
  startTime: '2026-06-08T15:00:00.000Z',
  endTime: '2026-06-08T15:30:00.000Z',
  status: 'COMPLETED',
  visitType: 'FOLLOW_UP',
  followUpForId: 'apt-0',
  service: { id: 'svc-1', name: 'Dermatology review' },
  provider: { id: 'prov-1', firstName: 'Ada', lastName: 'Lovelace' },
  hasApprovedNote: true,
}

function reply(summary: unknown, appointments: unknown[] = [visit]) {
  get.mockResolvedValue({
    data: {
      success: true,
      data: { patient: { id: 'p1', name: 'Grace Hopper' }, summary, appointments },
    },
  })
}

function renderModal(open = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <PatientSummaryModal
        patientId="p1"
        patientName="Grace Hopper"
        open={open}
        onOpenChange={() => {}}
      />
    </QueryClientProvider>
  )
}

describe('PatientSummaryModal', () => {
  it('does not fetch while closed, because the endpoint audits every visit it reads', () => {
    reply(null)
    renderModal(false)
    expect(get).not.toHaveBeenCalled()
  })

  it('shows the summary with the visits it covers', async () => {
    reply({
      summary: 'Seen three times for a recurring rash.\n\nResponding to the current topical.',
      status: 'READY',
      coveredVisitIds: ['v1', 'v2', 'v3'],
      coveredFrom: '2026-06-08T15:00:00.000Z',
      coveredTo: '2026-12-08T15:00:00.000Z',
      visitCount: 3,
      generatedAt: '2026-12-08T16:00:00.000Z',
      aiProvider: 'anthropic',
      aiModel: 'claude-x',
      errorMessage: null,
    })
    renderModal()

    expect(await screen.findByText(/recurring rash/)).toBeInTheDocument()
    // Both paragraphs survive, so a two-part summary is not run together.
    expect(screen.getByText(/current topical/)).toBeInTheDocument()
    expect(screen.getByText(/Covering 3 approved visits/)).toBeInTheDocument()
  })

  it('says a summary is not switched on rather than showing an error', async () => {
    reply({
      summary: null,
      status: 'FAILED',
      coveredVisitIds: [],
      coveredFrom: null,
      coveredTo: null,
      visitCount: 2,
      generatedAt: null,
      aiProvider: null,
      aiModel: null,
      errorMessage: 'ai_not_configured',
    })
    renderModal()

    expect(await screen.findByText(/not switched on/)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // The point of degrading: the visits are still there.
    expect(screen.getByText('Dermatology review', { exact: false })).toBeInTheDocument()
  })

  it('says there is nothing to summarise when no note has been approved', async () => {
    reply({
      summary: null,
      status: 'READY',
      coveredVisitIds: [],
      coveredFrom: null,
      coveredTo: null,
      visitCount: 0,
      generatedAt: '2026-12-08T16:00:00.000Z',
      aiProvider: null,
      aiModel: null,
      errorMessage: null,
    })
    renderModal()

    expect(await screen.findByText(/nothing to summarise/)).toBeInTheDocument()
    expect(screen.queryByText(/Covering/)).not.toBeInTheDocument()
  })

  it('labels each visit and links it, which is F10s route to the originating visit', async () => {
    reply(null)
    renderModal()

    await waitFor(() => expect(get).toHaveBeenCalledWith('/patients/p1/collective-summary'))
    // The follow-up marker, not a second "Follow-up" visit-type pill beside it.
    expect(await screen.findByText('Follow-up')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Jun 8, 2026/ })).toHaveAttribute(
      'href',
      '/dashboard/provider/appointments/apt-1'
    )
  })

  it('reports a load failure without hiding the heading', async () => {
    get.mockRejectedValue(new Error('boom'))
    renderModal()

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/)
    expect(screen.getByText('No appointments on record.')).toBeInTheDocument()
  })
})
