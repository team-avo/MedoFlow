'use client'

import React from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import type { FormResponseItem } from '@/lib/formsApi'
import type { FormFieldDefinition } from '@/lib/formsApi'
import { format } from 'date-fns'
import {
  CONSENT_SNAPSHOT_SUFFIX,
  FOLLOW_UP_SUFFIX,
  RECORDING_CONSENT_FIELD_ID,
  type ConsentSnapshot,
} from '@/lib/schemas/clinicalRecords'

/** F9: the sibling key holding the consent wording a patient was shown. */
const CONSENT_SNAPSHOT_KEY = `${RECORDING_CONSENT_FIELD_ID}${CONSENT_SNAPSHOT_SUFFIX}`

/**
 * The wording stored with this response, if any. Responses submitted before F9
 * carry none, and fall back to the template as they always did.
 */
const consentShown = (r: FormResponseItem): ConsentSnapshot | undefined => {
  const raw = (r.responses as Record<string, unknown> | null | undefined)?.[CONSENT_SNAPSHOT_KEY]
  if (!raw || typeof raw !== 'object') return undefined
  const snap = raw as Partial<ConsentSnapshot>
  if (typeof snap.label !== 'string') return undefined
  return { label: snap.label, options: Array.isArray(snap.options) ? snap.options : [] }
}

function renderFieldValue(value: unknown, fieldDef?: FormFieldDefinition): React.ReactNode {
  if (value === null || value === undefined) return 'Not answered'
  // CTO-21: "which conditions?" answers: the chosen options as badges, plus "Other".
  if (
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray((value as { selected?: unknown }).selected)
  ) {
    const v = value as { selected: string[]; other?: string }
    const labels = new Map((fieldDef?.followUp?.options ?? []).map((o) => [o.value, o.label]))
    return (
      <div className="flex flex-wrap gap-1" data-testid="followup-answer">
        {v.selected.map((s) => (
          <Badge key={s} variant="outline" className="text-xs">
            {labels.get(s) ?? s}
          </Badge>
        ))}
        {v.other?.trim() && (
          <Badge variant="outline" className="text-xs">
            Other: {v.other}
          </Badge>
        )}
      </div>
    )
  }
  if (typeof value === 'string' && fieldDef?.type === 'select') {
    return (
      <p className="text-sm">{fieldDef.options?.find((o) => o.value === value)?.label ?? value}</p>
    )
  }
  if (typeof value === 'boolean') {
    return <Badge variant={value ? 'default' : 'secondary'}>{value ? 'Yes' : 'No'}</Badge>
  }
  if (Array.isArray(value)) {
    return (
      <div className="flex flex-wrap gap-1">
        {value.map((v, i) => (
          <Badge key={i} variant="outline" className="text-xs">
            {String(v)}
          </Badge>
        ))}
      </div>
    )
  }
  if (typeof value === 'number') return String(value)
  return <p className="whitespace-pre-wrap text-sm">{String(value)}</p>
}

interface IntakeFormsSectionProps {
  responses: FormResponseItem[]
  appointmentId: string
  isLoading?: boolean
}

export function IntakeFormsSection({
  responses,
  appointmentId,
  isLoading,
}: IntakeFormsSectionProps) {
  // This visit's forms (a doctor's intake form, any general form) and, F1, the
  // patient's onboarding form: answered once per clinic, so it belongs to no
  // visit. The latest one counts (staff can update the consent answer).
  const forVisit = responses.filter(
    (r) =>
      r.template?.kind !== 'ONBOARDING' &&
      (r.appointmentId === appointmentId || r.appointment?.id === appointmentId)
  )
  const onboarding = responses
    .filter((r) => r.template?.kind === 'ONBOARDING')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  const filtered = onboarding ? [onboarding, ...forVisit] : forVisit

  if (isLoading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Intake Forms</CardTitle>
        </CardHeader>
        <CardContent className="p-6">
          <div className="space-y-3">
            <div className="h-10 animate-pulse rounded bg-muted" />
            <div className="h-10 animate-pulse rounded bg-muted" />
            <div className="h-10 animate-pulse rounded bg-muted" />
          </div>
        </CardContent>
      </Card>
    )
  }

  if (filtered.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Intake Forms</CardTitle>
        </CardHeader>
        <CardContent className="p-6">
          <p className="text-sm text-muted-foreground">
            No intake forms submitted for this appointment.
          </p>
        </CardContent>
      </Card>
    )
  }

  const fields = (t: { fields?: unknown }) =>
    (Array.isArray(t?.fields) ? t.fields : []) as FormFieldDefinition[]

  return (
    <Card>
      <CardHeader>
        <CardTitle>Intake Forms</CardTitle>
      </CardHeader>
      <CardContent className="p-6">
        <Accordion type="single" collapsible className="w-full">
          {filtered.map((r) => {
            const templateFields = fields(r.template as { fields?: unknown })
            const fieldMap = new Map(templateFields.map((f) => [f.id, f]))
            return (
              <AccordionItem key={r.id} value={r.id}>
                {/* A form name, not a link: no underline on hover. */}
                <AccordionTrigger className="hover:no-underline">
                  <span className="flex items-center gap-2">
                    {(r.template as { name?: string })?.name ?? 'Form'}
                    {r.template?.kind === 'ONBOARDING' && (
                      <Badge variant="secondary" className="text-xs">
                        Onboarding
                      </Badge>
                    )}
                    <span className="text-xs font-normal text-muted-foreground">
                      · {format(new Date(r.createdAt), 'MMM d, yyyy')}
                    </span>
                  </span>
                </AccordionTrigger>
                <AccordionContent>
                  <div className="space-y-4 pt-2">
                    {Object.entries(r.responses ?? {}).map(([fieldId, value]) => {
                      // F9: the consent wording this patient actually saw. It is a
                      // sibling key, not an answer, so it is never a row of its own:
                      // renderFieldValue has no branch for its shape and would print
                      // "[object Object]".
                      if (fieldId === CONSENT_SNAPSHOT_KEY) return null
                      // A follow-up answer is shown under its own question's label.
                      const parentId = fieldId.endsWith(FOLLOW_UP_SUFFIX)
                        ? fieldId.slice(0, -FOLLOW_UP_SUFFIX.length)
                        : null
                      const parent = parentId ? fieldMap.get(parentId) : undefined
                      const def = parent ?? fieldMap.get(fieldId)
                      // F9: for the consent answer, the wording stored with the
                      // response beats the template's current wording, which the
                      // clinic may have rewritten since. Both the question and the
                      // option labels, or a historical 'yes' would be shown against
                      // today's label for 'yes'.
                      const shown =
                        fieldId === RECORDING_CONSENT_FIELD_ID ? consentShown(r) : undefined
                      const consentDef =
                        shown?.options.length && def ? { ...def, options: shown.options } : def
                      const label = shown?.label ?? parent?.followUp?.label ?? def?.label ?? fieldId
                      return (
                        <div key={fieldId}>
                          <p className="font-medium text-sm text-gray-700">{label}</p>
                          <div className="mt-1">{renderFieldValue(value, consentDef)}</div>
                        </div>
                      )
                    })}
                  </div>
                </AccordionContent>
              </AccordionItem>
            )
          })}
        </Accordion>
      </CardContent>
    </Card>
  )
}
