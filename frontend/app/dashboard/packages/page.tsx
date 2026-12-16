'use client'

/**
 * F19: the clinic's package catalogue.
 *
 * This screen used to tell the account administrator that catalogue setup was
 * "managed by your account administrator". The routes were always there and
 * always owner-only; nothing in the UI called them, so a package could only be
 * created by someone with database access. The owner can now add, edit and
 * withdraw one here. Every other role still gets the read-only view.
 */
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Edit2, Plus, Trash2 } from 'lucide-react'
import {
  AppCard,
  AppCardContent,
  AppCardHeader,
  AppCardTitle,
  AppButton,
  AppInput,
  AppPageHeader,
  AppEmptyState,
  AppErrorState,
} from '@/components/ui-system'
import { PageContainer } from '@/components/layout'
import { BookingSetupSteps } from '@/components/dashboard/BookingSetupSteps'
import {
  createPackage,
  deactivatePackage,
  getPackageOperationalSummary,
  getPackages,
  updatePackage,
  type CreatePackagePayload,
  type PackageCatalogRecord,
  type UpdatePackagePayload,
} from '@/lib/packageApi'
import { apiErrorOf } from '@/lib/apiError'
import { useAppToast } from '@/hooks/useAppToast'
import { useSystemModal } from '@/hooks/useSystemModal'
import { useAuth } from '@/contexts/AuthContext'
import { LoadingSkeleton } from '@/components/ui-system/LoadingSkeleton'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

function formatMoney(value?: string | number | null) {
  return `$${Number(value ?? 0).toFixed(2)}`
}

// Mirrors the server's zod rules in backend/src/validation/packageSchemas.ts,
// so the form refuses exactly what the API would refuse.
const packageSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120, 'Name is too long'),
  description: z.string().trim().max(2000, 'Description is too long').optional(),
  price: z
    .string()
    .trim()
    .min(1, 'Price is required')
    .regex(/^\d+(\.\d{1,2})?$/, 'Enter an amount, 0 or more, with at most two decimals'),
  totalSessions: z.string().trim().regex(/^\d*$/, 'Enter a whole number of sessions').optional(),
  expiresInDays: z.string().trim().regex(/^\d*$/, 'Enter a whole number of days').optional(),
})

type PackageFormData = z.infer<typeof packageSchema>

function PackageForm({
  defaultValues,
  onSubmit,
  isSubmitting,
  submitLabel,
}: {
  defaultValues?: Partial<PackageFormData>
  onSubmit: (data: PackageFormData) => void
  isSubmitting: boolean
  submitLabel: string
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<z.input<typeof packageSchema>, unknown, PackageFormData>({
    resolver: zodResolver(packageSchema),
    defaultValues: defaultValues ?? {
      name: '',
      description: '',
      price: '',
      totalSessions: '',
      expiresInDays: '',
    },
  })

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
      <div className="space-y-4">
        <div>
          <label htmlFor="pkg-name" className="mb-1 block text-sm font-bold text-slate-700">
            Package name
          </label>
          <AppInput
            id="pkg-name"
            placeholder="e.g. Six physio visits"
            className="rounded-xl"
            {...register('name')}
          />
          {errors.name && (
            <p className="mt-1 text-xs font-medium text-rose-600">{errors.name.message}</p>
          )}
        </div>

        <div>
          <label htmlFor="pkg-description" className="mb-1 block text-sm font-bold text-slate-700">
            Description
          </label>
          <AppInput
            id="pkg-description"
            placeholder="What the patient gets"
            className="rounded-xl"
            {...register('description')}
          />
          {errors.description && (
            <p className="mt-1 text-xs font-medium text-rose-600">{errors.description.message}</p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="pkg-price" className="mb-1 block text-sm font-bold text-slate-700">
              Price ($)
            </label>
            <AppInput
              id="pkg-price"
              inputMode="decimal"
              placeholder="0.00"
              className="rounded-xl"
              {...register('price')}
            />
            {errors.price && (
              <p className="mt-1 text-xs font-medium text-rose-600">{errors.price.message}</p>
            )}
          </div>
          <div>
            <label htmlFor="pkg-sessions" className="mb-1 block text-sm font-bold text-slate-700">
              Sessions
            </label>
            <AppInput
              id="pkg-sessions"
              inputMode="numeric"
              placeholder="Leave blank for unlimited"
              className="rounded-xl"
              {...register('totalSessions')}
            />
            {errors.totalSessions && (
              <p className="mt-1 text-xs font-medium text-rose-600">
                {errors.totalSessions.message}
              </p>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="pkg-expiry" className="mb-1 block text-sm font-bold text-slate-700">
            Expires after (days)
          </label>
          <AppInput
            id="pkg-expiry"
            inputMode="numeric"
            placeholder="Leave blank for no expiry"
            className="rounded-xl"
            {...register('expiresInDays')}
          />
          {errors.expiresInDays && (
            <p className="mt-1 text-xs font-medium text-rose-600">{errors.expiresInDays.message}</p>
          )}
        </div>
      </div>

      <DialogFooter className="border-t border-slate-100 pt-4">
        <AppButton type="submit" disabled={isSubmitting} className="rounded-full px-8 font-bold">
          {isSubmitting ? 'Saving...' : submitLabel}
        </AppButton>
      </DialogFooter>
    </form>
  )
}

/** Blank means "not set", which is null on the wire, never an empty string. */
const toPayload = (data: PackageFormData): CreatePackagePayload => ({
  name: data.name,
  description: data.description?.trim() ? data.description.trim() : null,
  price: data.price,
  totalSessions: data.totalSessions?.trim() ? Number(data.totalSessions) : null,
  expiresInDays: data.expiresInDays?.trim() ? Number(data.expiresInDays) : null,
})

export default function PackagesPage() {
  const { user } = useAuth()
  const toast = useAppToast()
  const { showModal } = useSystemModal()
  const queryClient = useQueryClient()
  const [addOpen, setAddOpen] = useState(false)
  const [editing, setEditing] = useState<PackageCatalogRecord | null>(null)

  // By role, not by route: /dashboard/packages is not in the owner-only
  // prefixes, so the client-side gate has to be the role itself.
  const canEdit = user?.role === 'SUPER_ADMIN'

  const {
    data: packages = [],
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['packages'],
    queryFn: () => getPackages(true),
  })

  const { data: summary } = useQuery({
    queryKey: ['package-operational-summary'],
    queryFn: getPackageOperationalSummary,
  })

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['packages'] })
    void queryClient.invalidateQueries({ queryKey: ['package-operational-summary'] })
  }

  const createMutation = useMutation({
    mutationFn: (payload: CreatePackagePayload) => createPackage(payload),
    onSuccess: () => {
      setAddOpen(false)
      toast.success('Package created')
      refresh()
    },
    onError: (err) => toast.error(apiErrorOf(err).message),
  })

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: UpdatePackagePayload }) =>
      updatePackage(id, payload),
    onSuccess: () => {
      setEditing(null)
      toast.success('Package updated')
      refresh()
    },
    onError: (err) => toast.error(apiErrorOf(err).message),
  })

  const deactivateMutation = useMutation({
    mutationFn: (id: string) => deactivatePackage(id),
    onSuccess: () => {
      toast.success('Package withdrawn from the catalogue')
      refresh()
    },
    onError: (err) => toast.error(apiErrorOf(err).message),
  })

  return (
    <PageContainer className="space-y-8">
      <AppPageHeader
        title="Packages"
        description="Live package catalog and patient package activity."
        actions={
          canEdit ? (
            <AppButton onClick={() => setAddOpen(true)} className="rounded-full px-6 shadow-md">
              <Plus className="mr-2 h-4 w-4" /> Add Package
            </AppButton>
          ) : undefined
        }
      />

      <BookingSetupSteps />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <AppCard>
          <AppCardHeader>
            <AppCardTitle>Active Catalog</AppCardTitle>
          </AppCardHeader>
          <AppCardContent className="text-3xl font-semibold">
            {summary?.activeCatalogPackages ?? 0}
          </AppCardContent>
        </AppCard>
        <AppCard>
          <AppCardHeader>
            <AppCardTitle>Active Patient Packages</AppCardTitle>
          </AppCardHeader>
          <AppCardContent className="text-3xl font-semibold">
            {summary?.activePatientPackageCount ?? 0}
          </AppCardContent>
        </AppCard>
        <AppCard>
          <AppCardHeader>
            <AppCardTitle>Exhausted</AppCardTitle>
          </AppCardHeader>
          <AppCardContent className="text-3xl font-semibold text-amber-600">
            {summary?.exhaustedCount ?? 0}
          </AppCardContent>
        </AppCard>
        <AppCard>
          <AppCardHeader>
            <AppCardTitle>Expiring Soon</AppCardTitle>
          </AppCardHeader>
          <AppCardContent className="text-3xl font-semibold text-slate-700">
            {summary?.expiringSoonCount ?? 0}
          </AppCardContent>
        </AppCard>
      </div>

      {isLoading ? (
        <LoadingSkeleton variant="card" count={4} />
      ) : error ? (
        <AppErrorState
          description="We couldn't load the package catalog. Please try again."
          onRetry={() => void refetch()}
        />
      ) : packages.length === 0 ? (
        <AppEmptyState
          title="No packages yet"
          description={
            canEdit
              ? 'Add a package and it becomes sellable at the desk and in the patient portal.'
              : 'Your clinic has not published any packages yet.'
          }
          actionLabel={canEdit ? 'Add Package' : undefined}
          onAction={canEdit ? () => setAddOpen(true) : undefined}
        />
      ) : (
        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {packages.map((pkg) => (
            <AppCard key={pkg.id}>
              <AppCardHeader>
                <div className="flex items-center justify-between gap-2">
                  <AppCardTitle>{pkg.name}</AppCardTitle>
                  <span
                    className={`rounded-full px-2 py-1 text-xs font-medium ${
                      pkg.isActive
                        ? 'bg-emerald-100 text-emerald-700'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {pkg.isActive ? 'Active' : 'Inactive'}
                  </span>
                </div>
              </AppCardHeader>
              <AppCardContent>
                <p className="mb-4 text-sm text-muted-foreground">
                  {pkg.description || 'No description available.'}
                </p>
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-lg font-semibold">{formatMoney(pkg.price)}</span>
                    <span className="text-sm">Sessions: {pkg.totalSessions || 'Unlimited'}</span>
                  </div>
                  {pkg.expiresInDays ? (
                    <div className="text-xs text-muted-foreground">
                      Expires in {pkg.expiresInDays} days
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">No catalog expiry</div>
                  )}
                </div>
                {canEdit && (
                  <div className="mt-4 flex justify-end gap-2 border-t border-slate-100 pt-3">
                    <AppButton
                      variant="ghost"
                      size="sm"
                      aria-label={`Edit ${pkg.name}`}
                      onClick={() => setEditing(pkg)}
                    >
                      <Edit2 className="mr-1 h-4 w-4" /> Edit
                    </AppButton>
                    {pkg.isActive && (
                      <AppButton
                        variant="ghost"
                        size="sm"
                        className="text-slate-400 hover:text-rose-600"
                        aria-label={`Withdraw ${pkg.name}`}
                        onClick={() =>
                          showModal({
                            title: 'Withdraw package',
                            description:
                              'It stops being sellable. Patients who already hold it keep their sessions.',
                            onAction: () => deactivateMutation.mutate(pkg.id),
                          })
                        }
                      >
                        <Trash2 className="mr-1 h-4 w-4" /> Withdraw
                      </AppButton>
                    )}
                  </div>
                )}
              </AppCardContent>
            </AppCard>
          ))}
        </div>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-md overflow-hidden rounded-[2rem] border-none p-0 shadow-lg">
          <DialogHeader className="border-none bg-slate-900 p-8 text-white">
            <DialogTitle className="text-2xl font-black">Create package</DialogTitle>
          </DialogHeader>
          <div className="p-8">
            <PackageForm
              onSubmit={(data) => createMutation.mutate(toPayload(data))}
              isSubmitting={createMutation.isPending}
              submitLabel="Create package"
            />
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="max-w-md overflow-hidden rounded-[2rem] border-none p-0 shadow-lg">
          <DialogHeader className="border-none bg-slate-900 p-8 text-white">
            <DialogTitle className="text-2xl font-black">Edit package</DialogTitle>
          </DialogHeader>
          <div className="p-8">
            {editing && (
              <PackageForm
                defaultValues={{
                  name: editing.name,
                  description: editing.description ?? '',
                  price: editing.price,
                  totalSessions: editing.totalSessions == null ? '' : String(editing.totalSessions),
                  expiresInDays: editing.expiresInDays == null ? '' : String(editing.expiresInDays),
                }}
                onSubmit={(data) =>
                  updateMutation.mutate({ id: editing.id, payload: toPayload(data) })
                }
                isSubmitting={updateMutation.isPending}
                submitLabel="Save changes"
              />
            )}
          </div>
        </DialogContent>
      </Dialog>
    </PageContainer>
  )
}
