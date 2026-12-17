/**
 * F20: the clinic's zone is the default, the viewer can switch, and the
 * header always says which zone the screen is in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { DisplayTimeZoneProvider, useDisplayTimeZone } from '@/contexts/DisplayTimeZoneContext'
import { TimeZoneSwitcher } from '@/components/layout/TimeZoneSwitcher'
import { getDisplayTimeZone, resetActiveDisplayTimeZone } from '@/lib/timezone'

const authUser: { clinic?: Record<string, unknown> | null } = {}
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ user: authUser }),
}))

afterEach(() => {
  resetActiveDisplayTimeZone()
  document.cookie = 'mf_display_tz=; path=/; max-age=0'
  delete authUser.clinic
})

function Probe() {
  const { timeZone, clinicTimeZone, isOverridden } = useDisplayTimeZone()
  return (
    <div>
      <span data-testid="zone">{timeZone}</span>
      <span data-testid="clinic">{clinicTimeZone ?? 'none'}</span>
      <span data-testid="overridden">{String(isOverridden)}</span>
      <span data-testid="active">{getDisplayTimeZone()}</span>
    </div>
  )
}

const renderWithProvider = (ui: React.ReactNode) =>
  render(
    <DisplayTimeZoneProvider>
      {ui}
      <Probe />
    </DisplayTimeZoneProvider>
  )

describe('the clinic default', () => {
  it("uses the clinic's own zone", async () => {
    authUser.clinic = { id: 'c1', timezone: 'America/Chicago' }
    renderWithProvider(null)
    await waitFor(() => expect(screen.getByTestId('zone')).toHaveTextContent('America/Chicago'))
    // And the formatters, which read module state rather than this context.
    expect(screen.getByTestId('active')).toHaveTextContent('America/Chicago')
    expect(screen.getByTestId('overridden')).toHaveTextContent('false')
  })

  it('falls back to the launch location when the clinic has no zone of its own', async () => {
    authUser.clinic = { id: 'c1', timezone: null, locations: [{ timezone: 'America/Denver' }] }
    renderWithProvider(null)
    await waitFor(() => expect(screen.getByTestId('clinic')).toHaveTextContent('America/Denver'))
  })

  it('leaves a clinic with neither exactly as it was', async () => {
    authUser.clinic = { id: 'c1', timezone: null }
    renderWithProvider(null)
    await waitFor(() => expect(screen.getByTestId('clinic')).toHaveTextContent('none'))
    // No active zone is set, so getDisplayTimeZone keeps its old behaviour.
    expect(screen.getByTestId('active')).toHaveTextContent(
      Intl.DateTimeFormat().resolvedOptions().timeZone
    )
  })
})

describe('the switcher', () => {
  it('moves the zone, says it is no longer clinic time, and remembers it', async () => {
    authUser.clinic = { id: 'c1', timezone: 'America/Chicago' }
    renderWithProvider(<TimeZoneSwitcher />)
    await waitFor(() => expect(screen.getByTestId('zone')).toHaveTextContent('America/Chicago'))

    fireEvent.change(screen.getByLabelText('Show times in'), {
      target: { value: 'America/Los_Angeles' },
    })

    await waitFor(() => expect(screen.getByTestId('zone')).toHaveTextContent('America/Los_Angeles'))
    expect(screen.getByTestId('overridden')).toHaveTextContent('true')
    expect(screen.getByText('Not clinic time')).toBeInTheDocument()
    // A cookie, not localStorage, so a server render would agree with it.
    expect(document.cookie).toContain('mf_display_tz=America%2FLos_Angeles')
  })

  it('clears the override rather than pinning the clinic zone again', async () => {
    authUser.clinic = { id: 'c1', timezone: 'America/Chicago' }
    renderWithProvider(<TimeZoneSwitcher />)
    const select = screen.getByLabelText('Show times in')

    fireEvent.change(select, { target: { value: 'America/Los_Angeles' } })
    await waitFor(() => expect(screen.getByTestId('overridden')).toHaveTextContent('true'))

    fireEvent.change(select, { target: { value: 'America/Chicago' } })
    await waitFor(() => expect(screen.getByTestId('overridden')).toHaveTextContent('false'))
    // Cleared, so a clinic that later moves zone moves this viewer with it.
    expect(document.cookie).not.toContain('mf_display_tz=America')
  })

  it("offers the clinic's own zone even when it is outside the US list", async () => {
    authUser.clinic = { id: 'c1', timezone: 'Asia/Kolkata' }
    renderWithProvider(<TimeZoneSwitcher />)
    await waitFor(() =>
      expect(
        screen.getByRole('option', { name: /Clinic time \(Asia\/Kolkata\)/ })
      ).toBeInTheDocument()
    )
  })
})
