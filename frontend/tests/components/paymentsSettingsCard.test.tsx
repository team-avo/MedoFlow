/**
 * F11: the owner's two payment settings, on the Services screen.
 *
 * The one that has to be exact is the timing: null means "send the link as soon
 * as the follow-up is booked", a number means "send it that many hours before".
 * They are different instructions to the cron, so the form must send null and
 * not 0 for the first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const getCurrentClinic = vi.fn()
const updateClinic = vi.fn()

vi.mock('@/lib/clinicAdminApi', () => ({
  getCurrentClinic: () => getCurrentClinic(),
  updateClinic: (payload: unknown) => updateClinic(payload),
}))

import { PaymentsSettingsCard } from '@/components/dashboard/PaymentsSettingsCard'

const clinic = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: 'Clinic',
  email: 'c@example.test',
  subscriptionPlan: 'TRIAL',
  launchLocation: null,
  stats: { providerCount: 1, staffCount: 1, locationCount: 1 },
  collectPaymentBeforeVisit: false,
  paymentLinkLeadHours: null,
  ...over,
})

const wrap = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <PaymentsSettingsCard />
    </QueryClientProvider>
  )

beforeEach(() => {
  vi.clearAllMocks()
  updateClinic.mockResolvedValue(clinic())
})

describe('PaymentsSettingsCard', () => {
  it('starts off, which is pay at the desk, and offers no timing', async () => {
    getCurrentClinic.mockResolvedValue(clinic())
    wrap()
    const box = await screen.findByLabelText('Ask patients to pay before the visit')
    expect(box).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByText('When to send the link')).toBeNull()
  })

  it('turns the setting on without touching the timing', async () => {
    getCurrentClinic.mockResolvedValue(clinic())
    wrap()
    fireEvent.click(await screen.findByLabelText('Ask patients to pay before the visit'))
    await waitFor(() =>
      expect(updateClinic).toHaveBeenCalledWith({ collectPaymentBeforeVisit: true })
    )
  })

  it('sends null, not zero, for "as soon as it is booked"', async () => {
    getCurrentClinic.mockResolvedValue(
      clinic({ collectPaymentBeforeVisit: true, paymentLinkLeadHours: 24 })
    )
    wrap()
    fireEvent.click(await screen.findByLabelText('As soon as the follow-up is booked'))
    fireEvent.click(screen.getByRole('button', { name: 'Save timing' }))
    await waitFor(() => expect(updateClinic).toHaveBeenCalledWith({ paymentLinkLeadHours: null }))
  })

  it('saves a lead in hours', async () => {
    getCurrentClinic.mockResolvedValue(clinic({ collectPaymentBeforeVisit: true }))
    wrap()
    fireEvent.click(await screen.findByLabelText('A set number of hours before the visit'))
    fireEvent.change(screen.getByLabelText('Hours before the visit'), { target: { value: '48' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save timing' }))
    await waitFor(() => expect(updateClinic).toHaveBeenCalledWith({ paymentLinkLeadHours: 48 }))
  })

  it('refuses what the server refuses, and never calls it', async () => {
    getCurrentClinic.mockResolvedValue(clinic({ collectPaymentBeforeVisit: true }))
    wrap()
    fireEvent.click(await screen.findByLabelText('A set number of hours before the visit'))
    const field = screen.getByLabelText('Hours before the visit')

    for (const bad of ['0', '337', '1.5', 'soon', '']) {
      fireEvent.change(field, { target: { value: bad } })
      expect(screen.getByRole('alert')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Save timing' })).toBeDisabled()
    }
    expect(updateClinic).not.toHaveBeenCalled()
  })
})
