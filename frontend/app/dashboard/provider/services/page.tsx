'use client'

/**
 * F19: the prices a clinician is responsible for, in one place they can reach
 * themselves.
 *
 * Until now a clinician's own rate could only be changed by the owner, on
 * /dashboard/providers/[id]/availability, which is owner-only by route. This
 * screen shows, per service they offer: what the clinic charges, what the
 * clinic charges for a follow-up, and their own two prices, each editable in
 * place.
 *
 * What they cannot do here is change the clinic's prices, or add and drop
 * services. Which services a clinician offers is the clinic's call.
 */
import * as React from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getMyServicePrices,
  updateMyServicePrice,
  type MyServicePrice,
  type MyServicePriceUpdate,
} from '@/lib/providerPricingApi'
import { apiErrorOf } from '@/lib/apiError'
import { useAppToast } from '@/hooks/useAppToast'
import { PageContainer } from '@/components/layout'
import {
  AppCard,
  AppCardContent,
  AppCardHeader,
  AppCardTitle,
  AppEmptyState,
  AppErrorState,
  AppPageHeader,
  AppTable,
  LoadingSkeleton,
} from '@/components/ui-system'
import { PriceControl } from '@/components/common/PriceControl'

export default function MyServicePricesPage() {
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const [savingKey, setSavingKey] = React.useState<string | null>(null)

  const {
    data: rows = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['myServicePrices'],
    queryFn: getMyServicePrices,
    retry: false,
  })

  const save = useMutation({
    mutationFn: ({ serviceId, update }: { serviceId: string; update: MyServicePriceUpdate }) =>
      updateMyServicePrice(serviceId, update),
    onSuccess: () => {
      toast.success('Price saved')
      void queryClient.invalidateQueries({ queryKey: ['myServicePrices'] })
    },
    onError: (err) => toast.error(apiErrorOf(err).message),
    onSettled: () => setSavingKey(null),
  })

  const savePrice = (
    row: MyServicePrice,
    field: 'priceOverride' | 'followUpPriceOverride',
    price: number | null
  ) => {
    setSavingKey(`${row.serviceId}:${field}`)
    // Only the field being edited is sent, so the other price is left alone.
    save.mutate({ serviceId: row.serviceId, update: { [field]: price } })
  }

  return (
    <PageContainer className="space-y-8">
      <AppPageHeader
        title="My services and prices"
        description="What you charge for the services you offer. Leave a price blank to use the clinic's."
      />

      <AppCard className="border-none shadow-sm">
        <AppCardHeader>
          <AppCardTitle>Your prices</AppCardTitle>
        </AppCardHeader>
        <AppCardContent className="p-0">
          {isLoading ? (
            <div className="p-6">
              <LoadingSkeleton variant="card" count={3} />
            </div>
          ) : error ? (
            <div className="p-6">
              <AppErrorState
                description={apiErrorOf(error).message}
                onRetry={() => void refetch()}
              />
            </div>
          ) : rows.length === 0 ? (
            <div className="p-6">
              <AppEmptyState
                title="No services yet"
                description="Ask your clinic to assign you a service, and its prices will appear here."
              />
            </div>
          ) : (
            <AppTable<MyServicePrice>
              mobileCardMode
              columns={[
                {
                  key: 'service',
                  header: 'Service',
                  mobilePrimary: true,
                  render: (row) => (
                    <div>
                      <p className="font-bold text-slate-900">{row.service.name}</p>
                      <p className="mt-0.5 text-xs text-slate-400">
                        {row.service.duration} min
                        {row.service.discipline ? ` / ${row.service.discipline.name}` : ''}
                      </p>
                    </div>
                  ),
                },
                {
                  key: 'clinicPrice',
                  header: 'Clinic price',
                  render: (row) => (
                    <span className="text-sm font-medium text-slate-600">
                      ${row.service.defaultPrice}
                    </span>
                  ),
                },
                {
                  key: 'clinicFollowUp',
                  header: 'Clinic follow-up',
                  render: (row) => (
                    <span className="text-sm font-medium text-slate-600">
                      {row.service.followUpPrice === null ? (
                        <span className="italic text-slate-400">Same as first visit</span>
                      ) : (
                        `$${row.service.followUpPrice}`
                      )}
                    </span>
                  ),
                },
                {
                  key: 'myPrice',
                  header: 'My price',
                  render: (row) => (
                    <PriceControl
                      id={`my-price-${row.serviceId}`}
                      label={`My price for ${row.service.name}`}
                      value={row.priceOverride}
                      inheritedLabel={`Clinic price, $${row.service.defaultPrice}`}
                      canEdit
                      allowEmpty
                      isSaving={savingKey === `${row.serviceId}:priceOverride`}
                      onSave={(price) => savePrice(row, 'priceOverride', price)}
                    />
                  ),
                },
                {
                  key: 'myFollowUp',
                  header: 'My follow-up price',
                  render: (row) => (
                    <PriceControl
                      id={`my-follow-up-${row.serviceId}`}
                      label={`My follow-up price for ${row.service.name}`}
                      value={row.followUpPriceOverride}
                      inheritedLabel={
                        row.service.followUpPrice === null
                          ? 'Same as my price'
                          : `Clinic follow-up, $${row.service.followUpPrice}`
                      }
                      canEdit
                      allowEmpty
                      isSaving={savingKey === `${row.serviceId}:followUpPriceOverride`}
                      onSave={(price) => savePrice(row, 'followUpPriceOverride', price)}
                    />
                  ),
                },
              ]}
              data={rows}
              keyExtractor={(row) => row.id}
            />
          )}
        </AppCardContent>
      </AppCard>

      <p className="text-sm text-slate-500">
        A follow-up booked from a consultation is charged your follow-up price if you have set one,
        then the clinic&apos;s, then your standard price. Clearing a price is not the same as
        setting it to zero: zero means you see that visit for nothing.
      </p>
    </PageContainer>
  )
}
