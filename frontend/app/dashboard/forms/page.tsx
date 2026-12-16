'use client'

import React, { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm, Controller } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { ClipboardCheck, Plus } from 'lucide-react'
import {
  listTemplates,
  createTemplate,
  addDefaultOnboardingTemplate,
  updateTemplate,
  disableTemplate,
  type FormTemplate,
  type FormFieldDefinition,
  type FormScope,
  type CreateTemplatePayload,
} from '@/lib/formsApi'
import { getCurrentClinic, updateClinic } from '@/lib/clinicAdminApi'
import { useAuth } from '@/contexts/AuthContext'
import { apiErrorOf } from '@/lib/apiError'
import { FormFieldsEditor } from '@/components/forms/FormFieldsEditor'
import { getDisciplines } from '@/lib/disciplineApi'
import {
  formTemplateCreatePayloadSchema,
  RECORDING_CONSENT_FIELD_ID,
} from '@/lib/schemas/clinicalRecords'
import { getDashboardServices } from '@/lib/serviceApi'
import { useAppToast } from '@/hooks/useAppToast'
import { useSystemModal } from '@/hooks/useSystemModal'
import {
  AppCard,
  AppCardHeader,
  AppCardContent,
  AppButton,
  AppInput,
  AppPageHeader,
  AppEmptyState,
  AppBadge,
  AppTable,
} from '@/components/ui-system'
import { PageContainer } from '@/components/layout'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'

// ── Template form schema ───────────────────────────────────────────────────────

const templateSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  description: z.string().optional(),
  scope: z.enum(['CLINIC', 'DISCIPLINE', 'SERVICE']),
  disciplineId: z.string().optional(),
  serviceId: z.string().optional(),
})

type TemplateFormData = z.infer<typeof templateSchema>

// ── Template dialog ────────────────────────────────────────────────────────────

function TemplateDialog({
  open,
  onOpenChange,
  editing,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  editing: FormTemplate | null
}) {
  const queryClient = useQueryClient()
  const toast = useAppToast()

  const [fields, setFields] = useState<FormFieldDefinition[]>(editing?.fields ?? [])

  const { data: disciplines = [] } = useQuery({
    queryKey: ['disciplines'],
    queryFn: getDisciplines,
    enabled: open,
  })

  const { data: services = [] } = useQuery({
    queryKey: ['services'],
    queryFn: getDashboardServices,
    enabled: open,
  })

  const {
    register,
    handleSubmit,
    watch,
    control,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<TemplateFormData>({
    // F21: errors appear when a field is left, not only when the form is
    // submitted. No form in the repo set `mode`, which is why a staff member
    // filled in a whole dialog before being told what was wrong with the
    // first field.
    mode: 'onTouched',
    resolver: zodResolver(templateSchema),
    defaultValues: {
      name: editing?.name ?? '',
      description: editing?.description ?? '',
      scope: (editing?.scope as FormScope) ?? 'CLINIC',
      disciplineId: editing?.discipline?.id ?? '',
      serviceId: editing?.service?.id ?? '',
    },
  })

  const scope = watch('scope')
  // F1: the onboarding form and a doctor's intake form are always clinic-wide.
  const kind = editing?.kind ?? 'GENERAL'
  const fixedScope = kind !== 'GENERAL'

  // Reset form + fields when dialog opens/closes or editing target changes
  React.useEffect(() => {
    if (open) {
      reset({
        name: editing?.name ?? '',
        description: editing?.description ?? '',
        scope: (editing?.scope as FormScope) ?? 'CLINIC',
        disciplineId: editing?.discipline?.id ?? '',
        serviceId: editing?.service?.id ?? '',
      })
      setFields(editing?.fields ?? [])
    }
  }, [open, editing, reset])

  const saveMutation = useMutation({
    mutationFn: (payload: CreateTemplatePayload | Omit<CreateTemplatePayload, 'kind'>) =>
      editing
        ? updateTemplate(editing.id, payload)
        : createTemplate(payload as CreateTemplatePayload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['formTemplates'] })
      onOpenChange(false)
      toast.success(editing ? 'Template updated' : 'Template created')
    },
    onError: (err) => toast.error(apiErrorOf(err).message || 'Failed to save template'),
  })

  const onSubmit = (data: TemplateFormData) => {
    if (fields.length === 0) {
      toast.error('Add at least one field')
      return
    }
    const payload: CreateTemplatePayload = {
      name: data.name,
      description: data.description || undefined,
      scope: fixedScope ? 'CLINIC' : data.scope,
      fields,
      ...(kind === 'ONBOARDING' ? { kind: 'ONBOARDING' as const } : {}),
      ...(!fixedScope && data.scope === 'DISCIPLINE' && data.disciplineId
        ? { disciplineId: data.disciplineId }
        : {}),
      ...(!fixedScope && data.scope === 'SERVICE' && data.serviceId
        ? { serviceId: data.serviceId }
        : {}),
    }
    // Same rules as the API (F3.2): every field labelled, selects have options.
    const checked = formTemplateCreatePayloadSchema.safeParse(payload)
    if (!checked.success) {
      toast.error(checked.error.issues[0]?.message ?? 'Please check the form fields')
      return
    }
    // The update route takes no kind: it is fixed once a form exists.
    const { kind: _kind, ...update } = payload
    saveMutation.mutate(editing ? update : payload)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {kind === 'ONBOARDING'
              ? 'Edit the onboarding form'
              : kind === 'INTAKE'
                ? 'Edit a doctor\u2019s intake form'
                : editing
                  ? 'Edit Template'
                  : 'New Form Template'}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5 pt-2">
          {/* Name */}
          <div>
            <label className="block text-sm font-medium text-slate-700">Name</label>
            <AppInput className="mt-1" {...register('name')} />
            {errors.name && <p className="mt-1 text-sm text-danger">{errors.name.message}</p>}
          </div>

          {/* Description */}
          <div>
            <label className="block text-sm font-medium text-slate-700">
              Description <span className="font-normal text-slate-400">(optional)</span>
            </label>
            <textarea
              rows={2}
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
              {...register('description')}
            />
          </div>

          {/* Scope */}
          {fixedScope ? (
            <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
              {kind === 'ONBOARDING'
                ? 'Asked once of every patient, before their first consultation at this clinic.'
                : `Sent ${editing?.leadMinutes ?? 30} minutes before this doctor\u2019s visits, after a patient\u2019s first. The doctor sets the time on their own Intake form page.`}
            </p>
          ) : (
            <div>
              <label className="block text-sm font-medium text-slate-700">Scope</label>
              <p className="text-xs text-slate-500 mb-1">
                Controls when this form is shown to patients.
              </p>
              <Controller
                control={control}
                name="scope"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger className="h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CLINIC">Clinic-wide (all bookings)</SelectItem>
                      <SelectItem value="DISCIPLINE">Discipline (specific discipline)</SelectItem>
                      <SelectItem value="SERVICE">Service (specific service)</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          )}

          {/* Discipline selector */}
          {!fixedScope && scope === 'DISCIPLINE' && (
            <div>
              <label className="block text-sm font-medium text-slate-700">Discipline</label>
              <Controller
                control={control}
                name="disciplineId"
                render={({ field }) => (
                  <Select value={field.value ?? ''} onValueChange={field.onChange}>
                    <SelectTrigger className="mt-1 h-9">
                      <SelectValue placeholder="Select discipline" />
                    </SelectTrigger>
                    <SelectContent>
                      {disciplines.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          )}

          {/* Service selector */}
          {!fixedScope && scope === 'SERVICE' && (
            <div>
              <label className="block text-sm font-medium text-slate-700">Service</label>
              <Controller
                control={control}
                name="serviceId"
                render={({ field }) => (
                  <Select value={field.value ?? ''} onValueChange={field.onChange}>
                    <SelectTrigger className="mt-1 h-9">
                      <SelectValue placeholder="Select service" />
                    </SelectTrigger>
                    <SelectContent>
                      {services.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          )}

          {/* Field builder */}
          <FormFieldsEditor
            fields={fields}
            onChange={setFields}
            lockedFieldIds={kind === 'ONBOARDING' ? [RECORDING_CONSENT_FIELD_ID] : []}
          />

          {/* Actions */}
          <div className="flex justify-end gap-2 border-t pt-4">
            <AppButton type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </AppButton>
            <AppButton type="submit" disabled={isSubmitting || saveMutation.isPending}>
              {saveMutation.isPending ? 'Saving...' : editing ? 'Save Changes' : 'Create Template'}
            </AppButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ── Main page ──────────────────────────────────────────────────────────────────

const SCOPE_LABELS: Record<string, string> = {
  CLINIC: 'Clinic-wide',
  DISCIPLINE: 'Discipline',
  SERVICE: 'Service',
}

/** F1: what a form is for, at a glance. */
function KindBadge({ template: t }: { template: FormTemplate }) {
  if (t.kind === 'ONBOARDING')
    return (
      <AppBadge variant="secondary" className="w-fit">
        Onboarding
      </AppBadge>
    )
  if (t.kind === 'INTAKE')
    return (
      <div className="flex flex-col gap-1">
        <AppBadge variant="secondary" className="w-fit">
          Doctor&rsquo;s intake
        </AppBadge>
        <span className="text-xs text-slate-500">
          {t.provider ? `${t.provider.firstName} ${t.provider.lastName}` : 'A doctor'} ·{' '}
          {t.leadMinutes ?? 30} min before
          {t.isActive ? '' : ' · off'}
        </span>
      </div>
    )
  return <span className="text-xs text-slate-500">General</span>
}

export default function FormsPage() {
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const { showModal } = useSystemModal()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<FormTemplate | null>(null)

  const { user } = useAuth()
  const isOwner = user?.role === 'SUPER_ADMIN'

  const addOnboarding = async () => {
    try {
      const { created } = await addDefaultOnboardingTemplate()
      await queryClient.invalidateQueries({ queryKey: ['formTemplates'] })
      toast.success(created ? 'Onboarding form added' : 'The onboarding form is already here')
    } catch (err) {
      toast.error(apiErrorOf(err).message || 'Could not add the onboarding form')
    }
  }

  // F1: the clinic setting that relaxes the consultation-room check.
  const { data: clinic } = useQuery({
    queryKey: ['currentClinic'],
    queryFn: getCurrentClinic,
    enabled: isOwner,
  })
  const requireMutation = useMutation({
    mutationFn: (requireOnboardingForm: boolean) => updateClinic({ requireOnboardingForm }),
    onSuccess: (_d, value) => {
      queryClient.invalidateQueries({ queryKey: ['currentClinic'] })
      toast.success(
        value
          ? 'Consultations now wait for the onboarding form'
          : 'Consultations no longer wait for the onboarding form'
      )
    },
    onError: () => toast.error('Could not change the setting'),
  })

  const {
    data: templates,
    isLoading,
    error,
  } = useQuery({
    queryKey: ['formTemplates'],
    queryFn: listTemplates,
  })

  const onboarding = templates?.find((t) => t.kind === 'ONBOARDING' && t.isActive) ?? null

  const disableMutation = useMutation({
    mutationFn: disableTemplate,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['formTemplates'] })
      toast.success('Template disabled')
    },
    onError: () => toast.error('Failed to disable template'),
  })

  const handleEdit = (template: FormTemplate) => {
    setEditingTemplate(template)
    setDialogOpen(true)
  }

  const handleDisable = (id: string, name: string) => {
    showModal({
      title: 'Disable Template',
      description: `Disable "${name}"? It will no longer be shown to patients but historical responses are preserved.`,
      actionLabel: 'Disable',
      onAction: () => disableMutation.mutate(id),
    })
  }

  const formatDate = (str: string) =>
    new Date(str).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })

  return (
    <PageContainer className="space-y-8">
      <AppPageHeader
        title="Form Templates"
        description="The onboarding form every patient fills in once, each doctor's intake form, and any other forms shown to patients."
        actions={
          <div className="flex flex-wrap gap-2">
            <AppButton
              onClick={() => {
                setEditingTemplate(null)
                setDialogOpen(true)
              }}
              className="rounded-full shadow-md px-6"
            >
              <Plus className="h-4 w-4 mr-2" />
              New Template
            </AppButton>
          </div>
        }
      />

      {/* F1: the onboarding form and the consultation-room check */}
      {!isLoading && !error && (
        <AppCard className="border-none shadow-sm" data-testid="onboarding-card">
          <AppCardContent className="space-y-4 p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <ClipboardCheck className="mt-0.5 h-5 w-5 text-accent" aria-hidden />
                <div>
                  <h2 className="text-lg font-bold text-slate-900">Onboarding form</h2>
                  <p className="text-sm text-slate-600">
                    Filled in once by every patient, before their first consultation. It always asks
                    for their recording consent. You can reword that question, but it can&rsquo;t be
                    removed.
                  </p>
                  {onboarding && (
                    <p className="mt-1 text-xs text-slate-500">
                      {onboarding.name} · {onboarding.fields.length} questions
                    </p>
                  )}
                </div>
              </div>
              {onboarding ? (
                <AppButton variant="outline" onClick={() => handleEdit(onboarding)}>
                  Edit questions
                </AppButton>
              ) : (
                <AppButton onClick={() => void addOnboarding()}>Add the onboarding form</AppButton>
              )}
            </div>
            {isOwner && clinic && (
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm text-slate-700">
                <Checkbox
                  aria-label="Require the onboarding form before a consultation"
                  checked={clinic.requireOnboardingForm !== false}
                  disabled={requireMutation.isPending}
                  onCheckedChange={(checked) => requireMutation.mutate(checked === true)}
                />
                <span>
                  <span className="font-medium text-slate-900">
                    Require the onboarding form before a consultation
                  </span>
                  <span className="block text-xs text-slate-500">
                    When on, a doctor can&rsquo;t open the consultation room, start a video call or
                    use the AI scribe until the patient&rsquo;s form is done. Staff can send it or
                    fill it in with the patient from the room.
                  </span>
                </span>
              </label>
            )}
          </AppCardContent>
        </AppCard>
      )}

      <AppCard className="border-none shadow-sm overflow-hidden">
        <AppCardHeader className="bg-slate-50/50 border-b-0 py-6 px-8">
          <h2 className="text-lg font-bold text-slate-900">All Templates</h2>
        </AppCardHeader>
        <AppCardContent className="p-0">
          {isLoading && (
            <div className="p-8 space-y-3">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-10 w-full rounded-xl" />
              ))}
            </div>
          )}

          {error && (
            <div className="m-8 rounded-2xl border border-danger/20 bg-danger/5 p-6 text-sm text-danger">
              Failed to load templates. Please try again.
            </div>
          )}

          {!isLoading && !error && (!templates || templates.length === 0) && (
            <div className="p-12">
              <AppEmptyState
                title="No form templates yet"
                description="Create a template to collect patient information before or after appointments."
                actionLabel="New Template"
                onAction={() => {
                  setEditingTemplate(null)
                  setDialogOpen(true)
                }}
              />
            </div>
          )}

          {!isLoading && !error && templates && templates.length > 0 && (
            <AppTable<FormTemplate>
              mobileCardMode
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  mobilePrimary: true,
                  render: (t) => <span className="font-bold text-slate-900">{t.name}</span>,
                },
                {
                  key: 'kind',
                  header: 'Kind',
                  render: (t) => <KindBadge template={t} />,
                },
                {
                  key: 'scope',
                  header: 'Scope',
                  render: (t) => (
                    <div className="flex flex-col gap-1">
                      <AppBadge variant="secondary" className="w-fit">
                        {/* A doctor's intake form is theirs, not clinic-wide. */}
                        {t.kind === 'INTAKE' ? 'This doctor' : (SCOPE_LABELS[t.scope] ?? t.scope)}
                      </AppBadge>
                      {t.discipline && (
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-tighter">
                          {t.discipline.name}
                        </span>
                      )}
                      {t.service && (
                        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-tighter">
                          {t.service.name}
                        </span>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'fields',
                  header: 'Fields',
                  render: (t) => (
                    <span className="text-slate-600 font-medium">
                      {t.fields.length} field{t.fields.length !== 1 ? 's' : ''}
                    </span>
                  ),
                },
                {
                  key: 'created',
                  header: 'Created',
                  render: (t) => (
                    <span className="text-slate-500 text-xs font-medium">
                      {formatDate(t.createdAt)}
                    </span>
                  ),
                },
                {
                  key: 'actions',
                  header: '',
                  className: 'text-right',
                  render: (t) => (
                    <div className="flex justify-end gap-2 pr-4">
                      <AppButton
                        variant="ghost"
                        size="sm"
                        onClick={() => handleEdit(t)}
                        className="rounded-full font-bold"
                      >
                        Edit
                      </AppButton>
                      {t.kind !== 'ONBOARDING' && (
                        <AppButton
                          variant="ghost"
                          size="sm"
                          className="text-danger hover:bg-danger/10 rounded-full font-bold"
                          onClick={() => handleDisable(t.id, t.name)}
                          disabled={disableMutation.isPending}
                        >
                          Disable
                        </AppButton>
                      )}
                    </div>
                  ),
                },
              ]}
              data={templates}
              keyExtractor={(t) => t.id}
            />
          )}
        </AppCardContent>
      </AppCard>

      <TemplateDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open)
          if (!open) setEditingTemplate(null)
        }}
        editing={editingTemplate}
      />
    </PageContainer>
  )
}
