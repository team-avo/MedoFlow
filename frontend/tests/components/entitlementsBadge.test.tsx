/**
 * F6 (H11): patient entitlements collapsed from a rail panel into a badge that
 * opens a panel. The panel must still carry BOTH the membership and the
 * wellness packages, which is the whole reason it is a popover and not a chip.
 */
import React from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { EntitlementsBadge } from '@/components/patient/EntitlementsBadge'
import type { PatientEntitlements } from '@/lib/patientApi'

const pkg = (id: string, name: string, remaining: number) =>
  ({
    id,
    packageId: `p-${id}`,
    totalSessions: 10,
    usedSessions: 10 - remaining,
    remainingSessions: remaining,
    expiresAt: null,
    package: { name },
  }) as PatientEntitlements['packages'][number]

const full: PatientEntitlements = {
  packages: [pkg('a', 'Hydration Drip x10', 4), pkg('b', 'Massage Bundle', 1)],
  subscriptions: [],
  activeMembershipBenefit: {
    subscriptionId: 's1',
    membershipId: 'm1',
    membershipName: 'Gold Member',
    serviceDiscountPercent: '15',
  },
}

describe('EntitlementsBadge', () => {
  it('renders nothing when the patient has no membership and no packages', () => {
    const { container } = render(
      <EntitlementsBadge
        entitlements={{ packages: [], subscriptions: [], activeMembershipBenefit: null }}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing while the entitlements are still loading', () => {
    const { container } = render(<EntitlementsBadge entitlements={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('names the membership on the badge and keeps the panel closed until asked', () => {
    render(<EntitlementsBadge entitlements={full} />)
    const badge = screen.getByTestId('entitlements-badge')
    expect(badge).toHaveTextContent('Gold Member')
    expect(badge).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('entitlements-panel')).toBeNull()
  })

  it('counts the packages on the badge when there is no membership', () => {
    render(<EntitlementsBadge entitlements={{ ...full, activeMembershipBenefit: null }} />)
    expect(screen.getByTestId('entitlements-badge')).toHaveTextContent('2 packages')
  })

  it('opens a panel carrying both the membership and every package', async () => {
    const user = userEvent.setup()
    render(<EntitlementsBadge entitlements={full} />)
    await user.click(screen.getByTestId('entitlements-badge'))

    const panel = screen.getByTestId('entitlements-panel')
    expect(panel).toHaveTextContent('15% off services')
    expect(panel).toHaveTextContent('Hydration Drip x10')
    expect(panel).toHaveTextContent('Massage Bundle')
    // the remaining-session counts are the detail a bare badge would have lost
    expect(panel).toHaveTextContent('4 LEFT')
    expect(panel).toHaveTextContent('1 LEFT')
    expect(screen.getByTestId('entitlements-badge')).toHaveAttribute('aria-expanded', 'true')
  })

  it('closes on Escape and on a click outside', async () => {
    const user = userEvent.setup()
    render(
      <div>
        <EntitlementsBadge entitlements={full} />
        <button type="button">elsewhere</button>
      </div>
    )

    await user.click(screen.getByTestId('entitlements-badge'))
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('entitlements-panel')).toBeNull()

    await user.click(screen.getByTestId('entitlements-badge'))
    expect(screen.getByTestId('entitlements-panel')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'elsewhere' }))
    expect(screen.queryByTestId('entitlements-panel')).toBeNull()
  })

  it('points the badge at its panel for assistive tech', async () => {
    const user = userEvent.setup()
    render(<EntitlementsBadge entitlements={full} />)
    const badge = screen.getByTestId('entitlements-badge')
    await user.click(badge)
    expect(badge.getAttribute('aria-controls')).toBe(
      screen.getByTestId('entitlements-panel').getAttribute('id')
    )
  })
})
