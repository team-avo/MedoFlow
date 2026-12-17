'use client'

/**
 * F18: what kind of visit this is, as a pill beside the patient's name.
 *
 * A row booked before the visitType column existed has no value at all. That
 * is not the same as "consultation", and labelling it one would be inventing
 * a fact, so an unset type renders nothing. The backfill in
 * 20261216000000_visit_type_and_follow_up_link only labels follow-ups, which
 * it can prove; every other historical row keeps the CONSULTATION default the
 * column was added with, and those do render.
 */

import React from 'react'
import { AppBadge } from '@/components/ui-system'
import type { VisitType } from '@/lib/patientApi'

export const VISIT_TYPE_LABELS: Record<VisitType, string> = {
  CONSULTATION: 'Consultation',
  PROCEDURE: 'Procedure',
  FOLLOW_UP: 'Follow-up',
}

const VARIANTS: Record<VisitType, 'neutral' | 'accent' | 'success'> = {
  CONSULTATION: 'neutral',
  PROCEDURE: 'accent',
  FOLLOW_UP: 'success',
}

export function VisitTypeBadge({
  visitType,
  className,
}: {
  visitType?: VisitType | null
  className?: string
}) {
  if (!visitType) return null
  return (
    <AppBadge variant={VARIANTS[visitType]} className={className}>
      {VISIT_TYPE_LABELS[visitType]}
    </AppBadge>
  )
}
