'use client'

/**
 * The question builder for a form template: one row per question, add and
 * remove. Shared by Settings > Forms and a doctor's own intake form (F1).
 *
 * F1 / F9: `lockedFieldIds` rows get the ConsentFieldRow below instead of the
 * ordinary editor (in practice, the onboarding form's recording-consent
 * question). They can't be removed or retyped, and they always sort last, but
 * F9 makes their wording the clinic's to edit: the question and both answer
 * labels. The API enforces the same split.
 */
import React, { useState } from 'react'
import { GripVertical, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import type { FormFieldDefinition } from '@/lib/formsApi'
import { LIMITS } from '@/lib/schemas/clinicalRecords'
import { AppButton, AppInput } from '@/components/ui-system'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Checkbox } from '@/components/ui/checkbox'

let _idCounter = 0
const genId = () => `field_${Date.now()}_${++_idCounter}`

// ── Field type options ─────────────────────────────────────────────────────────

const FIELD_TYPES = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Long text' },
  { value: 'number', label: 'Number' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'select', label: 'Dropdown' },
  { value: 'terms', label: 'Information / terms (no answer)' },
] as const

type FieldType = FormFieldDefinition['type']

// ── Field editor row ───────────────────────────────────────────────────────────

export function FieldRow({
  field,
  index,
  onChange,
  onRemove,
}: {
  field: FormFieldDefinition
  index: number
  onChange: (updated: FormFieldDefinition) => void
  onRemove: () => void
}) {
  const [optionsText, setOptionsText] = useState(
    field.options?.map((o) => o.label).join('\n') ?? ''
  )

  // CTO-21: "which ones?" asked when this yes/no question is answered Yes.
  const yesNo =
    field.type === 'checkbox' ||
    (field.type === 'select' && (field.options ?? []).some((o) => o.value === 'yes'))
  const [followUpText, setFollowUpText] = useState(
    field.followUp?.options.map((o) => o.label).join('\n') ?? ''
  )
  const followUpOptions = (text: string) =>
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({ value: line.toLowerCase().replace(/\s+/g, '_'), label: line }))

  const handleOptionsBlur = () => {
    const options = optionsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({ value: line.toLowerCase().replace(/\s+/g, '_'), label: line }))
    onChange({ ...field, options })
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
      <div className="flex items-start gap-3">
        <GripVertical className="mt-2 h-4 w-4 shrink-0 text-slate-400" />
        <div className="flex-1 space-y-3">
          <div className="flex flex-wrap gap-3">
            <div className="flex-1 min-w-[180px]">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {field.type === 'terms' ? 'Heading' : 'Field label'}
              </label>
              <AppInput
                value={field.label}
                onChange={(e) => onChange({ ...field, label: e.target.value })}
                placeholder={`Field ${index + 1}`}
              />
            </div>
            <div className="w-40">
              <label className="block text-xs font-medium text-slate-600 mb-1">Type</label>
              <Select
                value={field.type}
                onValueChange={(val) =>
                  onChange({
                    ...field,
                    type: val as FieldType,
                    options: val === 'select' ? [] : undefined,
                    // F9: a terms block takes no answer and everything else
                    // takes no body text, so a type change must not carry
                    // either across. The schema would refuse the save, with a
                    // message pointing at a field the editor no longer shows.
                    content: val === 'terms' ? (field.content ?? '') : undefined,
                    required: val === 'terms' ? undefined : field.required,
                    placeholder: val === 'terms' ? undefined : field.placeholder,
                    followUp: val === 'terms' ? undefined : field.followUp,
                  })
                }
              >
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FIELD_TYPES.map((t) => (
                    <SelectItem key={t.value} value={t.value}>
                      {t.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {field.type !== 'terms' && (
              <div className="flex items-end pb-1">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <Checkbox
                    checked={field.required ?? false}
                    onCheckedChange={(checked) =>
                      onChange({ ...field, required: checked === true })
                    }
                  />
                  Required
                </label>
              </div>
            )}
          </div>
          {field.type === 'terms' && (
            <div>
              <label
                className="block text-xs font-medium text-slate-600 mb-1"
                htmlFor={`content-${field.id}`}
              >
                Text the patient reads
              </label>
              <textarea
                id={`content-${field.id}`}
                rows={6}
                value={field.content ?? ''}
                onChange={(e) => onChange({ ...field, content: e.target.value })}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                placeholder="The notice, terms or explanation this form shows the patient."
              />
              <p className="mt-1 text-right text-[11px] text-slate-400">
                {(field.content ?? '').length} / {LIMITS.fieldContentMax}
              </p>
            </div>
          )}
          {field.type !== 'checkbox' && field.type !== 'terms' && (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Placeholder</label>
              <AppInput
                value={field.placeholder ?? ''}
                onChange={(e) => onChange({ ...field, placeholder: e.target.value })}
                placeholder="Optional placeholder text"
              />
            </div>
          )}
          {field.type === 'select' && (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Options (one per line)
              </label>
              <textarea
                rows={3}
                value={optionsText}
                onChange={(e) => setOptionsText(e.target.value)}
                onBlur={handleOptionsBlur}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                placeholder="Option one&#10;Option two&#10;Option three"
              />
            </div>
          )}
          {yesNo && (
            <div className="space-y-2 rounded-lg border border-dashed border-slate-300 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                <Checkbox
                  checked={!!field.followUp}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...field,
                      followUp:
                        checked === true
                          ? {
                              label: 'Which ones?',
                              options: followUpOptions(followUpText),
                              allowOther: true,
                              required: true,
                            }
                          : undefined,
                    })
                  }
                />
                When the answer is Yes, ask which ones
              </label>
              {field.followUp && (
                <>
                  <AppInput
                    aria-label="Follow-up question"
                    value={field.followUp.label}
                    onChange={(e) =>
                      onChange({
                        ...field,
                        followUp: { ...field.followUp!, label: e.target.value },
                      })
                    }
                  />
                  <textarea
                    rows={3}
                    aria-label="Follow-up options (one per line)"
                    value={followUpText}
                    onChange={(e) => setFollowUpText(e.target.value)}
                    onBlur={() =>
                      onChange({
                        ...field,
                        followUp: { ...field.followUp!, options: followUpOptions(followUpText) },
                      })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
                    placeholder="Diabetes&#10;High blood pressure"
                  />
                  <label className="flex items-center gap-2 text-xs text-slate-600">
                    <Checkbox
                      checked={field.followUp.allowOther ?? false}
                      onCheckedChange={(checked) =>
                        onChange({
                          ...field,
                          followUp: { ...field.followUp!, allowOther: checked === true },
                        })
                      }
                    />
                    Include &quot;Other&quot; with free text
                  </label>
                </>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="Remove question"
          onClick={onRemove}
          className="mt-1 rounded p-1 text-slate-400 hover:bg-danger/10 hover:text-danger"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}

// ── The recording-consent row (F1, reworked by F9) ──────────────────────────

/**
 * Mandatory, rewordable, undeletable. The clinic writes the question and both
 * answers; the answer values stay 'yes' and 'no', in that order, because they
 * are what decides whether the patient's visits can be recorded.
 *
 * Deliberately offers no type picker, no Required box, no follow-up and no
 * Remove button.
 */
function ConsentFieldRow({
  field,
  onChange,
}: {
  field: FormFieldDefinition
  onChange: (f: FormFieldDefinition) => void
}) {
  const options = field.options ?? []
  const setOptionLabel = (i: number, label: string) =>
    onChange({ ...field, options: options.map((o, j) => (j === i ? { ...o, label } : o)) })

  return (
    <div
      className="rounded-lg border border-slate-200 bg-white p-4"
      data-testid={`locked-field-${field.id}`}
      data-field-kind="consent"
    >
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
        <div className="flex-1 space-y-3" data-testid={`consent-field-${field.id}`}>
          <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            Required &middot; can&rsquo;t be removed
          </span>

          <div>
            <label
              className="block text-xs font-medium text-slate-600 mb-1"
              htmlFor={`consent-label-${field.id}`}
            >
              The question
            </label>
            <textarea
              id={`consent-label-${field.id}`}
              rows={2}
              aria-label="Recording-consent question"
              value={field.label}
              onChange={(e) => onChange({ ...field, label: e.target.value })}
              className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
            />
            <p className="mt-1 text-right text-[11px] text-slate-400">
              {field.label.length} / {LIMITS.fieldLabelMax}
            </p>
          </div>

          <div className="flex flex-wrap gap-3">
            {options.map((o, i) => (
              <div key={o.value} className="flex-1 min-w-[160px]">
                <label
                  className="block text-xs font-medium text-slate-600 mb-1"
                  htmlFor={`consent-option-${field.id}-${o.value}`}
                >
                  {o.value === 'yes' ? 'Yes answer' : 'No answer'}{' '}
                  <code className="rounded bg-slate-100 px-1 font-mono text-[10px] text-slate-500">
                    {o.value}
                  </code>
                </label>
                <AppInput
                  id={`consent-option-${field.id}-${o.value}`}
                  aria-label={o.value === 'yes' ? 'Yes answer' : 'No answer'}
                  value={o.label}
                  onChange={(e) => setOptionLabel(i, e.target.value)}
                />
              </div>
            ))}
          </div>

          <p className="text-xs text-slate-500">
            Always asked, and can&rsquo;t be removed. You can reword the question and the two
            answers: the answer still has to be Yes or No, because it decides whether this
            patient&rsquo;s visits can be recorded. We store the exact wording each patient agreed
            to.
          </p>
          <p className="text-xs italic text-slate-400">
            Writing a long consent notice? Put it in an Information / terms block above this
            question.
          </p>
        </div>
      </div>
    </div>
  )
}

// ── The editor ───────────────────────────────────────────────────────────────

export function FormFieldsEditor({
  fields,
  onChange,
  lockedFieldIds = [],
}: {
  fields: FormFieldDefinition[]
  onChange: (fields: FormFieldDefinition[]) => void
  lockedFieldIds?: string[]
}) {
  const locked = new Set(lockedFieldIds)
  const listRef = React.useRef<HTMLDivElement | null>(null)
  const [addedId, setAddedId] = useState<string | null>(null)

  // A new question goes above the first locked one (the onboarding form's
  // consent question stays last), and is scrolled to and focused: on a long
  // form it would otherwise appear off-screen and the click look dead.
  const addField = () => {
    const field: FormFieldDefinition = { id: genId(), type: 'text', label: '', required: false }
    const at = fields.findIndex((f) => locked.has(f.id))
    onChange(at === -1 ? [...fields, field] : [...fields.slice(0, at), field, ...fields.slice(at)])
    setAddedId(field.id)
  }
  React.useEffect(() => {
    if (!addedId) return
    const row = listRef.current?.querySelector<HTMLElement>(`[data-field-id="${addedId}"]`)
    if (!row) return
    row.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    row.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
    setAddedId(null)
  }, [addedId, fields])
  const updateField = (index: number, updated: FormFieldDefinition) =>
    onChange(fields.map((f, i) => (i === index ? updated : f)))
  const removeField = (index: number) => onChange(fields.filter((_, i) => i !== index))

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="block text-sm font-medium text-slate-700">
          Questions <span className="font-normal text-slate-400">({fields.length})</span>
        </span>
        <AppButton type="button" size="sm" variant="outline" onClick={addField}>
          <Plus className="h-3.5 w-3.5" />
          Add question
        </AppButton>
      </div>
      {fields.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 py-8 text-center text-sm text-slate-500">
          No questions yet. Add one to get started.
        </div>
      ) : (
        <div className="space-y-3" ref={listRef}>
          {fields.map((field, i) => (
            <div key={field.id} data-field-id={field.id}>
              {locked.has(field.id) ? (
                <ConsentFieldRow field={field} onChange={(updated) => updateField(i, updated)} />
              ) : (
                <FieldRow
                  field={field}
                  index={i}
                  onChange={(updated) => updateField(i, updated)}
                  onRemove={() => removeField(i)}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
