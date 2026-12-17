/**
 * F10: a follow-up looks like a follow-up.
 *
 * The marker's two jobs: say so on the surfaces that have room for a word,
 * and never say the same thing twice next to a visit-type pill that already
 * reads "Follow-up".
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'
import { FollowUpBadge, VisitMarkers, isFollowUp } from '@/components/appointments/FollowUpBadge'

describe('what counts as a follow-up', () => {
  it('is either the type or the origin link', () => {
    expect(isFollowUp({ visitType: 'FOLLOW_UP' })).toBe(true)
    expect(isFollowUp({ followUpForId: 'apt_origin' })).toBe(true)
    expect(isFollowUp({ visitType: 'CONSULTATION' })).toBe(false)
    expect(isFollowUp({ visitType: 'PROCEDURE', followUpForId: null })).toBe(false)
    // A row from before the columns existed says nothing either way.
    expect(isFollowUp({})).toBe(false)
  })
})

describe('the badge', () => {
  it('names itself for a follow-up and stays silent otherwise', () => {
    const { container, rerender } = render(
      <FollowUpBadge appointment={{ visitType: 'FOLLOW_UP' }} />
    )
    expect(screen.getByText('Follow-up')).toBeInTheDocument()

    rerender(<FollowUpBadge appointment={{ visitType: 'CONSULTATION' }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('is an icon with no text when a calendar block has no room', () => {
    render(<FollowUpBadge appointment={{ visitType: 'FOLLOW_UP' }} iconOnly />)
    // No word: the caller is responsible for putting it in the block's title
    // and aria-label, which scheduleGrid.test.tsx checks.
    expect(screen.queryByText('Follow-up')).toBeNull()
  })

  it('does not link anywhere', () => {
    render(<FollowUpBadge appointment={{ visitType: 'FOLLOW_UP' }} />)
    expect(screen.queryByRole('link')).toBeNull()
  })
})

describe('the markers a row shows', () => {
  it('shows the follow-up badge alone, not it and a Follow-up type pill', () => {
    render(<VisitMarkers appointment={{ visitType: 'FOLLOW_UP' }} />)
    expect(screen.getAllByText('Follow-up')).toHaveLength(1)
  })

  it('shows the visit type for anything else', () => {
    render(<VisitMarkers appointment={{ visitType: 'PROCEDURE' }} />)
    expect(screen.getByText('Procedure')).toBeInTheDocument()
  })
})
