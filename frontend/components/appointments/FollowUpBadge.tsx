'use client'

/**
 * F10: a follow-up looks like a follow-up, wherever staff see it.
 *
 * The data for this did not exist before F18's migration: an appointment
 * booked out of note approval carried bookingSource 'PROVIDER', which is what
 * every staff booking carries, so no surface could tell one apart.
 *
 * Two forms, because the surfaces are not alike:
 *
 *  - the text pill, for lists, sheets and hero headers;
 *  - `iconOnly`, for a calendar block. A 30-minute block has 32px of content
 *    and a split lane is about 70px wide; the grid already drops the service
 *    and the clock badge at those sizes, so a text pill there would push out
 *    the patient's name, which is the one thing a week of blocks has to
 *    answer. Where the icon is used, the caller must also put the word into
 *    the block's `title` and `aria-label`: those are the documented recovery
 *    path for what a compact block leaves out, and a marker that exists only
 *    as a picture breaks that contract.
 *
 * The badge does not link. F10 asks for clicking through to the originating
 * visit; the route to it is the patient summary modal (F12), which lists
 * every visit, and a second, quieter link from the badge would be two ways
 * to the same place with different amounts of context.
 */

import React from 'react'
import { CornerUpLeft } from 'lucide-react'
import { AppBadge } from '@/components/ui-system'
import { cn } from '@/lib/utils'
import type { VisitType } from '@/lib/patientApi'
import { VisitTypeBadge } from './VisitTypeBadge'

/** The word, so callers can put it in a title or aria-label unchanged. */
export const FOLLOW_UP_LABEL = 'Follow-up'

export function isFollowUp(appointment: {
  visitType?: VisitType | null
  followUpForId?: string | null
}): boolean {
  // Either is enough. visitType is what the badge is really about; a row with
  // an origin link but no type would still be a follow-up, and saying so is
  // better than hiding it because one of two columns disagrees.
  return appointment.visitType === 'FOLLOW_UP' || !!appointment.followUpForId
}

export function FollowUpBadge({
  appointment,
  iconOnly = false,
  onDark = false,
  className,
}: {
  appointment: { visitType?: VisitType | null; followUpForId?: string | null }
  iconOnly?: boolean
  /** On a dark hero, where the light pill disappears. */
  onDark?: boolean
  className?: string
}) {
  if (!isFollowUp(appointment)) return null

  if (iconOnly) {
    return (
      <CornerUpLeft
        aria-hidden="true"
        className={cn('h-3 w-3 shrink-0 text-emerald-600', className)}
      />
    )
  }

  return (
    <AppBadge
      variant={onDark ? 'outline' : 'success'}
      className={cn(
        'inline-flex items-center gap-1',
        onDark && 'border-white/30 bg-white/10 text-white',
        className
      )}
    >
      <CornerUpLeft className="h-3 w-3" aria-hidden="true" />
      {FOLLOW_UP_LABEL}
    </AppBadge>
  )
}

/**
 * The pair of markers a list row or a sheet shows, in the one order that does
 * not say the same thing twice: a follow-up's type badge would read
 * "Follow-up" and sit next to a second pill reading "Follow-up". So a
 * follow-up gets the follow-up badge, and anything else gets its type.
 */
export function VisitMarkers({
  appointment,
  onDark = false,
}: {
  appointment: { visitType?: VisitType | null; followUpForId?: string | null }
  onDark?: boolean
}) {
  if (isFollowUp(appointment)) {
    return <FollowUpBadge appointment={appointment} onDark={onDark} />
  }
  return (
    <VisitTypeBadge
      visitType={appointment.visitType}
      className={onDark ? 'border-white/30 bg-white/10 text-white' : undefined}
    />
  )
}
