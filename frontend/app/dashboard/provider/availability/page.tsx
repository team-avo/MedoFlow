'use client'

/**
 * F16: a doctor sets their own hours.
 *
 * Khush, 2026-12-16: "that feature should be implemented immediately." Until
 * now every availability route took a provider id and was closed to the
 * PROVIDER role, so a clinician who wanted a different Thursday had to ask an
 * admin to change it for them.
 *
 * The screen is the same `AvailabilityEditor` the admin screen uses; only the
 * scope differs. This one sends no provider id at all -- the server resolves
 * it from the signed-in user, so there is nothing here that could point at a
 * colleague's hours.
 */
import React from 'react'
import { PageContainer } from '@/components/layout'
import { AppPageHeader } from '@/components/ui-system'
import { AvailabilityEditor } from '@/components/availability/AvailabilityEditor'

export default function MyAvailabilityPage() {
  return (
    <PageContainer>
      <AppPageHeader
        title="My hours"
        description="When you are available to see patients. Patients are only offered times inside these hours, so booking follows them straight away."
      />
      <AvailabilityEditor scope={{ kind: 'me' }} possessive="your" />
    </PageContainer>
  )
}
