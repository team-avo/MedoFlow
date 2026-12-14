/**
 * F2: the follow-up panel on the scribe review screen.
 *
 * What has to hold: the interval and the words it came from are both shown;
 * nothing is booked without an explicit tick; changing the time withdraws
 * that tick; and removing the line books nothing at all.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const followUpApi = vi.hoisted(() => ({
  getFollowUpProposal: vi.fn(),
  getFollowUpSlots: vi.fn(),
  changeFollowUpSlot: vi.fn(),
  dismissFollowUp: vi.fn(),
}))
vi.mock('@/lib/followUpApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/followUpApi')>()),
  ...followUpApi,
}))

import {
  FollowUpPanel,
  followUpApproval,
  type FollowUpSelection,
} from '@/components/followUp/FollowUpPanel'
import { followUpNotifyKey } from '@/lib/followUpApi'

const wrap = (ui: React.ReactElement) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {ui}
    </QueryClientProvider>
  )

const proposal = {
  id: 'fu_1',
  status: 'PENDING' as const,
  intervalDays: 5,
  rawText: "Let's see you again in five days.",
  proposedStart: '2026-12-16T09:00:00.000Z',
  proposedEnd: '2026-12-16T09:30:00.000Z',
  slotHoldId: 'hold_1',
  lastError: null,
  bookedAppointmentId: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
  followUpApi.getFollowUpProposal.mockResolvedValue(proposal)
  followUpApi.getFollowUpSlots.mockResolvedValue([
    { start: '2026-12-16T09:00:00.000Z', end: '2026-12-16T09:30:00.000Z', timezone: 'UTC' },
    { start: '2026-12-16T14:00:00.000Z', end: '2026-12-16T14:30:00.000Z', timezone: 'UTC' },
  ])
})

describe('FollowUpPanel', () => {
  it('shows the interval, the words it came from, and the held time', async () => {
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={() => {}} />)
    expect(await screen.findByText(/Follow-up in 5 days/i)).toBeInTheDocument()
    expect(screen.getByTestId('follow-up-raw-text')).toHaveTextContent(
      "Let's see you again in five days."
    )
    expect(screen.getByTestId('follow-up-slot')).toHaveTextContent(
      /Wednesday, December 16 at 9:00 AM/
    )
    expect(screen.getByText(/Held for you/i)).toBeInTheDocument()
  })

  it('renders nothing when the visit agreed no follow-up', async () => {
    followUpApi.getFollowUpProposal.mockResolvedValue(null)
    const { container } = wrap(<FollowUpPanel sessionId="s1" onSelectionChange={() => {}} />)
    await waitFor(() => expect(followUpApi.getFollowUpProposal).toHaveBeenCalled())
    expect(container.querySelector('section')).toBeNull()
  })

  it('reports an unconfirmed selection, which blocks approval', async () => {
    const changes: (FollowUpSelection | null)[] = []
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={(s) => changes.push(s)} />)
    await screen.findByText(/Follow-up in 5 days/i)
    const last = changes[changes.length - 1]
    expect(last).toEqual({ proposalId: 'fu_1', acknowledged: false })
    expect(followUpApproval(last ?? null)).toEqual({
      ok: false,
      reason: 'Confirm or remove the follow-up before approving',
    })
  })

  it('reports a confirmed selection once the doctor ticks it', async () => {
    const changes: (FollowUpSelection | null)[] = []
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={(s) => changes.push(s)} />)
    await screen.findByText(/Follow-up in 5 days/i)
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() =>
      expect(changes[changes.length - 1]).toEqual({ proposalId: 'fu_1', acknowledged: true })
    )
    expect(followUpApproval(changes[changes.length - 1] ?? null)).toEqual({
      ok: true,
      followUpConfirmation: { proposalId: 'fu_1', acknowledged: true },
    })
  })

  it('withdraws the confirmation when the time changes', async () => {
    followUpApi.changeFollowUpSlot.mockResolvedValue({
      ...proposal,
      proposedStart: '2026-12-16T14:00:00.000Z',
      proposedEnd: '2026-12-16T14:30:00.000Z',
      slotHoldId: 'hold_2',
    })
    const changes: (FollowUpSelection | null)[] = []
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={(s) => changes.push(s)} />)
    await screen.findByText(/Follow-up in 5 days/i)
    fireEvent.click(screen.getByRole('checkbox'))
    await waitFor(() => expect(changes[changes.length - 1]?.acknowledged).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: /Change time/i }))
    const options = await screen.findAllByTestId('follow-up-slot-option')
    expect(options).toHaveLength(2)
    fireEvent.click(options[1]!)

    await waitFor(() => expect(followUpApi.changeFollowUpSlot).toHaveBeenCalledTimes(1))
    expect(followUpApi.changeFollowUpSlot).toHaveBeenCalledWith('fu_1', {
      startTime: '2026-12-16T14:00:00.000Z',
      endTime: '2026-12-16T14:30:00.000Z',
    })
    // A changed time needs a fresh tick: booking the wrong slot is worse than
    // one more click.
    await waitFor(() => expect(changes[changes.length - 1]?.acknowledged).toBe(false))
  })

  it('marks the slot it is already holding', async () => {
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={() => {}} />)
    await screen.findByText(/Follow-up in 5 days/i)
    fireEvent.click(screen.getByRole('button', { name: /Change time/i }))
    const options = await screen.findAllByTestId('follow-up-slot-option')
    expect(options[0]).toHaveAttribute('aria-pressed', 'true')
    expect(options[1]).toHaveAttribute('aria-pressed', 'false')
  })

  it('removing the line books nothing', async () => {
    followUpApi.dismissFollowUp.mockResolvedValue(undefined)
    const changes: (FollowUpSelection | null)[] = []
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={(s) => changes.push(s)} />)
    await screen.findByText(/Follow-up in 5 days/i)
    fireEvent.click(screen.getByRole('button', { name: /Remove the follow-up/i }))

    await waitFor(() => expect(followUpApi.dismissFollowUp).toHaveBeenCalledWith('fu_1'))
    await waitFor(() => expect(changes[changes.length - 1]).toBeNull())
    expect(followUpApproval(null)).toEqual({ ok: true })
    expect(await screen.findByText(/No follow-up will be booked/i)).toBeInTheDocument()
  })

  it('cannot be confirmed when no slot could be held, and says why', async () => {
    followUpApi.getFollowUpProposal.mockResolvedValue({
      ...proposal,
      slotHoldId: null,
      lastError: 'No open slot was found near this date. Pick a time on the calendar to book it.',
    })
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={() => {}} />)
    expect(await screen.findByText(/No open slot was found/i)).toBeInTheDocument()
    expect(screen.getByRole('checkbox')).toBeDisabled()
  })

  it('shows a booked follow-up as settled, with no controls', async () => {
    followUpApi.getFollowUpProposal.mockResolvedValue({
      ...proposal,
      status: 'CONFIRMED',
      slotHoldId: null,
      bookedAppointmentId: 'apt_1',
    })
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={() => {}} />)
    expect(await screen.findByText(/Follow-up booked for/i)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /Change time/i })).toBeNull()
  })

  // Only claim the patient was told when they were. The panel used to say "The
  // patient has been sent the details." unconditionally, which is a promise it
  // could not keep with no messaging channel configured.
  describe('whether it says the patient was told', () => {
    const booked = {
      ...proposal,
      status: 'CONFIRMED' as const,
      slotHoldId: null,
      bookedAppointmentId: 'apt_1',
    }

    const wrapWithNotified = (notified: boolean | null | undefined) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      if (notified !== undefined) {
        client.setQueryData(followUpNotifyKey('s1'), notified)
      }
      return render(
        <QueryClientProvider client={client}>
          <FollowUpPanel sessionId="s1" onSelectionChange={() => {}} />
        </QueryClientProvider>
      )
    }

    it('says the patient was told when a channel actually carried it', async () => {
      followUpApi.getFollowUpProposal.mockResolvedValue(booked)
      wrapWithNotified(true)
      expect(await screen.findByText(/Follow-up booked for/i)).toBeInTheDocument()
      expect(screen.getByText(/has been sent the details/i)).toBeInTheDocument()
    })

    it('says nothing was sent, and what to do instead, when nothing was', async () => {
      followUpApi.getFollowUpProposal.mockResolvedValue(booked)
      wrapWithNotified(false)
      expect(await screen.findByText(/Follow-up booked for/i)).toBeInTheDocument()
      expect(screen.getByText(/No message was sent/i)).toBeInTheDocument()
      expect(screen.queryByText(/has been sent the details/i)).toBeNull()
      // notify() falls through to the log channel for either reason, so the
      // notice has to name both. It used to blame the patient record alone,
      // which sent clinicians looking for a missing address that was there.
      expect(screen.getByText(/no email or SMS channel set up/i)).toBeInTheDocument()
      expect(screen.getByText(/no contact detail on file/i)).toBeInTheDocument()
    })

    it('makes no claim either way after a reload, rather than a stale one', async () => {
      followUpApi.getFollowUpProposal.mockResolvedValue(booked)
      wrapWithNotified(undefined)
      expect(await screen.findByText(/Follow-up booked for/i)).toBeInTheDocument()
      expect(screen.queryByText(/has been sent the details/i)).toBeNull()
      expect(screen.queryByText(/No message could be sent/i)).toBeNull()
    })
  })

  it('surfaces the server’s reason when a slot has gone', async () => {
    followUpApi.changeFollowUpSlot.mockRejectedValue({
      response: { status: 409, data: { message: 'That time is no longer available' } },
    })
    wrap(<FollowUpPanel sessionId="s1" onSelectionChange={() => {}} />)
    await screen.findByText(/Follow-up in 5 days/i)
    fireEvent.click(screen.getByRole('button', { name: /Change time/i }))
    const options = await screen.findAllByTestId('follow-up-slot-option')
    fireEvent.click(options[1]!)
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer available/i)
  })
})

describe('followUpApproval', () => {
  it('is satisfied by no follow-up at all', () => {
    expect(followUpApproval(null)).toEqual({ ok: true })
  })
})
