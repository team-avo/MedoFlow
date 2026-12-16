/**
 * F11: Remind patient.
 *
 * What it has to get right: it says which channel the message went by, and when
 * nothing could be sent (no SMS or e-mail configured, which is the state of the
 * demo) it hands the doctor the link instead of silently failing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { RemindToPayButton } from '@/components/appointments/RemindToPayButton'

const remindToPay = vi.fn()

vi.mock('@/lib/paymentApi', () => ({
  remindToPay: (...args: unknown[]) => remindToPay(...args),
}))

const writeText = vi.fn().mockResolvedValue(undefined)

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
})

const press = () => fireEvent.click(screen.getByRole('button', { name: /Remind patient/ }))

describe('RemindToPayButton', () => {
  it('names the channel the reminder went by', async () => {
    remindToPay.mockResolvedValue({
      channel: 'sms',
      sent: true,
      expiresAt: '2026-12-18T12:00:00.000Z',
    })
    render(<RemindToPayButton appointmentId="appt-1" />)
    press()

    await waitFor(() => expect(remindToPay).toHaveBeenCalledWith('appt-1'))
    expect(await screen.findByText(/Sent by text message/)).toBeInTheDocument()
    // Chasing a patient is the feature, so it offers to go again.
    expect(screen.getByRole('button', { name: /Remind again/ })).toBeInTheDocument()
  })

  it('hands over the link when there is no way to send it', async () => {
    remindToPay.mockResolvedValue({
      channel: 'log',
      sent: false,
      expiresAt: '2026-12-18T12:00:00.000Z',
      link: 'https://example.test/appointments/pay?t=abc',
    })
    render(<RemindToPayButton appointmentId="appt-2" />)
    press()

    const field = (await screen.findByLabelText('Payment link')) as HTMLInputElement
    expect(field.value).toBe('https://example.test/appointments/pay?t=abc')
    expect(field.readOnly).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('https://example.test/appointments/pay?t=abc')
    )
  })

  it('shows the server refusal rather than claiming it sent', async () => {
    remindToPay.mockRejectedValue({
      response: { data: { message: 'This visit has already been paid for' } },
    })
    render(<RemindToPayButton appointmentId="appt-3" />)
    press()

    expect(await screen.findByRole('alert')).toHaveTextContent('already been paid for')
    expect(screen.queryByText(/Sent/)).not.toBeInTheDocument()
  })
})
