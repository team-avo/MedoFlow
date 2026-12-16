'use client'

/**
 * An admin's view of one clinician's hours.
 *
 * F16: the weekly-hours and time-off editing that used to live in this file
 * now comes from `AvailabilityEditor`, which the doctor's own screen
 * (/dashboard/provider/availability) renders too. One implementation, so the
 * two cannot drift, and the alignment fix (I10) and the new remove paths
 * reach both. What stays here is what only an admin does: the profile, the
 * services, and deactivating the provider.
 */

import React, { useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getProvider, deactivateProvider } from '@/lib/availabilityApi'
import { ProviderServicesCard } from '@/components/providers/ProviderServicesCard'
import { EditProviderDialog } from '@/components/providers/EditProviderDialog'
import { AvailabilityEditor } from '@/components/availability/AvailabilityEditor'
import { AppButton, AppPageHeader } from '@/components/ui-system'
import { PageContainer } from '@/components/layout'
import { ChevronLeft, UserCog, PowerOff } from 'lucide-react'

export default function ProviderAvailabilityPage() {
  const params = useParams()
  const router = useRouter()
  const queryClient = useQueryClient()
  const providerId = params.id as string

  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [deactivateConfirm, setDeactivateConfirm] = useState(false)

  const {
    data: provider,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['provider', providerId],
    queryFn: () => getProvider(providerId),
    enabled: !!providerId,
  })

  const deactivateMutation = useMutation({
    mutationFn: () => deactivateProvider(providerId),
  })

  const handleDeactivate = async () => {
    if (!deactivateConfirm) {
      setDeactivateConfirm(true)
      return
    }
    try {
      await deactivateMutation.mutateAsync()
      void queryClient.invalidateQueries({ queryKey: ['providers'] })
      router.push('/dashboard/staff')
    } catch {
      setDeactivateConfirm(false)
    }
  }

  if (isLoading || !provider) {
    if (error) {
      return (
        <PageContainer className="space-y-6">
          <BackLink />
          <div
            role="alert"
            className="rounded-2xl border border-destructive/20 bg-destructive/5 p-6 text-sm font-medium text-destructive"
          >
            That clinician could not be loaded. Reload the page to try again.
          </div>
        </PageContainer>
      )
    }
    return (
      <PageContainer className="flex min-h-[40vh] items-center justify-center">
        <div
          role="status"
          aria-label="Loading"
          className="h-8 w-8 animate-spin rounded-full border-4 border-border border-t-accent"
        />
      </PageContainer>
    )
  }

  return (
    <PageContainer className="space-y-8">
      <div className="space-y-4">
        <BackLink />
        <AppPageHeader
          title={`Availability: ${provider.firstName} ${provider.lastName}`}
          description={
            provider.disciplines?.length
              ? provider.disciplines.map((pd) => pd.discipline.name).join(' · ')
              : (provider.discipline?.name ?? 'Clinical Staff')
          }
          actions={
            <div className="flex flex-wrap gap-3">
              <AppButton
                variant="outline"
                size="sm"
                onClick={() => setEditDialogOpen(true)}
                className="rounded-full font-bold"
              >
                <UserCog className="mr-2 h-4 w-4" aria-hidden="true" /> Edit Profile
              </AppButton>
              <AppButton
                variant="outline"
                size="sm"
                className={
                  deactivateConfirm
                    ? 'rounded-full border-rose-500 text-rose-600 bg-rose-50 hover:bg-rose-100 font-bold'
                    : 'rounded-full border-slate-200 text-slate-500 font-bold'
                }
                onClick={handleDeactivate}
                disabled={deactivateMutation.isPending}
              >
                <PowerOff className="mr-2 h-4 w-4" aria-hidden="true" />
                {deactivateConfirm ? 'Confirm Deactivation' : 'Deactivate'}
              </AppButton>
            </div>
          }
        />
      </div>

      <EditProviderDialog
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
        provider={provider}
      />

      <ProviderServicesCard providerId={providerId} />

      <AvailabilityEditor scope={{ kind: 'provider', providerId }} possessive="this clinician's" />
    </PageContainer>
  )
}

/**
 * Back to the Team screen. This used to point at /dashboard/providers, which
 * has no page of its own: the provider list lives at /dashboard/staff, and
 * that link 404'd (F16 UI pass).
 */
function BackLink() {
  return (
    <Link
      href="/dashboard/staff"
      className="flex items-center gap-1 text-sm font-bold text-accent transition-colors hover:text-accent/80"
    >
      <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Back to Team
    </Link>
  )
}
