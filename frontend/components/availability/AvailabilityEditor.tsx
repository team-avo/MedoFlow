'use client'

/**
 * F16: the weekly hours and time-off editor, shared by the admin screen
 * (/dashboard/providers/[id]/availability) and the doctor's own screen
 * (/dashboard/provider/availability). One implementation, two scopes: the
 * only difference is whether the requests carry a provider id or go to
 * /providers/me, which `AvailabilityScope` decides.
 *
 * Two things this deliberately does differently from the screen it replaces.
 *
 * I10, the alignment: the old rows were `flex flex-wrap items-end` with fixed
 * `sm:w-44`/`sm:w-32` columns, and the first column carried a line of helper
 * text under its input. Because the row is bottom-aligned, that extra ~22px
 * pushed the date field up and nothing in the row shared a baseline. Here the
 * controls sit in a grid and any helper text lives on its own row underneath,
 * so it cannot move them whatever it says.
 *
 * The honesty fix: the old form labelled its field "Effective Date" and the
 * rows said "Weekday", but both only read `getDay()` off the date and sent a
 * weekday -- the date itself was discarded and the change applied to every
 * following week. Hours here are plainly weekly ("Every Thursday"), and a
 * single date is changed by blocking time off, which is what the data can
 * actually express.
 */

import React, { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarOff, Clock, Plus, Trash2 } from 'lucide-react'
import {
  addAvailabilityWindow,
  addTimeOff,
  availabilityScopeKey,
  editAvailabilityWindow,
  listAvailabilityWindows,
  listTimeOff,
  removeAvailabilityWindow,
  removeTimeOff,
  type AvailabilityScope,
  type AvailabilityWindow,
  type TimeOffBlock,
} from '@/lib/availabilityApi'
import {
  AppBadge,
  AppButton,
  AppCard,
  AppCardContent,
  AppCardHeader,
  AppCardTitle,
  AppFormField,
  AppInput,
  AppSelect,
} from '@/components/ui-system'
import { ImpactModal } from '@/components/ImpactModal'
import { useAppToast } from '@/hooks/useAppToast'
import { formatDateKey } from '@/lib/timezone'

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

/** The server refuses a window shorter than one appointment. */
const MIN_SLOT_MINUTES = 30
const TIME_INPUT_STEP_SECONDS = 30 * 60

function minutesBetween(startTime: string, endTime: string) {
  const [sh, sm] = startTime.split(':').map(Number)
  const [eh, em] = endTime.split(':').map(Number)
  return (eh ?? 0) * 60 + (em ?? 0) - ((sh ?? 0) * 60 + (sm ?? 0))
}

function todayKey() {
  const d = new Date()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

export interface AvailabilityEditorProps {
  scope: AvailabilityScope
  /** "your" on the doctor's own screen, "this clinician's" for an admin. */
  possessive?: string
}

export function AvailabilityEditor({ scope, possessive = 'your' }: AvailabilityEditorProps) {
  const queryClient = useQueryClient()
  const toast = useAppToast()
  const scopeKey = availabilityScopeKey(scope)
  const hoursKey = useMemo(() => ['availability', scopeKey], [scopeKey])
  const timeOffKey = useMemo(() => ['time-off', scopeKey], [scopeKey])

  const [pendingImpact, setPendingImpact] = useState<
    | { kind: 'edit'; id: string; payload: { startTime: string; endTime: string }; count: number }
    | { kind: 'remove'; id: string; count: number }
    | null
  >(null)

  const hours = useQuery({ queryKey: hoursKey, queryFn: () => listAvailabilityWindows(scope) })
  const timeOff = useQuery({ queryKey: timeOffKey, queryFn: () => listTimeOff(scope) })

  const refreshHours = () => {
    void queryClient.invalidateQueries({ queryKey: hoursKey })
    // The admin screen reads the provider record too, which embeds the hours.
    void queryClient.invalidateQueries({ queryKey: ['provider'] })
  }

  const addWindow = useMutation({
    mutationFn: (payload: { weekday: number; startTime: string; endTime: string }) =>
      addAvailabilityWindow(scope, payload),
    onSuccess: () => {
      refreshHours()
      toast.success('Hours added.')
    },
    onError: (e: Error) => toast.error(e.message || 'Those hours could not be added.'),
  })

  const editWindow = useMutation({
    mutationFn: (vars: {
      id: string
      payload: { startTime: string; endTime: string }
      force?: boolean
    }) => editAvailabilityWindow(scope, vars.id, vars.payload, { force: vars.force }),
    onSuccess: (result, vars) => {
      if ('requiresConfirmation' in result && result.requiresConfirmation) {
        setPendingImpact({
          kind: 'edit',
          id: vars.id,
          payload: vars.payload,
          count: result.affectedCount,
        })
        return
      }
      setPendingImpact(null)
      refreshHours()
      toast.success('Hours updated.')
    },
    onError: (e: Error) => toast.error(e.message || 'Those hours could not be saved.'),
  })

  const dropWindow = useMutation({
    mutationFn: (vars: { id: string; force?: boolean }) =>
      removeAvailabilityWindow(scope, vars.id, { force: vars.force }),
    onSuccess: (result, vars) => {
      if ('requiresConfirmation' in result && result.requiresConfirmation) {
        setPendingImpact({ kind: 'remove', id: vars.id, count: result.affectedCount })
        return
      }
      setPendingImpact(null)
      refreshHours()
      toast.success('Hours removed.')
    },
    onError: (e: Error) => toast.error(e.message || 'Those hours could not be removed.'),
  })

  const addBlock = useMutation({
    mutationFn: (payload: {
      date: string
      startTime?: string
      endTime?: string
      reason?: string
    }) => addTimeOff(scope, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: timeOffKey })
      toast.success('Time off added.')
    },
    onError: (e: Error) => toast.error(e.message || 'That time off could not be added.'),
  })

  const dropBlock = useMutation({
    mutationFn: (id: string) => removeTimeOff(scope, id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: timeOffKey })
      toast.success('Time off removed.')
    },
    onError: (e: Error) => toast.error(e.message || 'That time off could not be removed.'),
  })

  const confirmImpact = () => {
    if (!pendingImpact) return
    if (pendingImpact.kind === 'edit') {
      editWindow.mutate({ id: pendingImpact.id, payload: pendingImpact.payload, force: true })
    } else {
      dropWindow.mutate({ id: pendingImpact.id, force: true })
    }
  }

  const byWeekday = useMemo(() => {
    const groups = new Map<number, AvailabilityWindow[]>()
    for (const window of hours.data ?? []) {
      const list = groups.get(window.weekday) ?? []
      list.push(window)
      groups.set(window.weekday, list)
    }
    return groups
  }, [hours.data])

  return (
    <div className="space-y-6">
      <AppCard>
        <AppCardHeader>
          <AppCardTitle>Weekly hours</AppCardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            The hours {possessive === 'your' ? 'you are' : 'this clinician is'} available, every
            week. Patients are only offered times inside them. To change a single date, block time
            off below.
          </p>
        </AppCardHeader>
        <AppCardContent>
          {hours.isLoading ? (
            <p className="py-6 text-sm text-muted-foreground">Loading hours...</p>
          ) : hours.isError ? (
            <p role="alert" className="py-6 text-sm font-semibold text-danger">
              Those hours could not be loaded. Reload the page to try again.
            </p>
          ) : (
            <div className="space-y-5">
              {WEEKDAY_NAMES.map((name, weekday) => (
                <WeekdayRow
                  key={name}
                  weekday={weekday}
                  name={name}
                  windows={byWeekday.get(weekday) ?? []}
                  onSave={(id, payload) => editWindow.mutate({ id, payload })}
                  onRemove={(id) => dropWindow.mutate({ id })}
                  onAdd={(payload) => addWindow.mutate({ weekday, ...payload })}
                  isBusy={addWindow.isPending || editWindow.isPending || dropWindow.isPending}
                />
              ))}
            </div>
          )}
        </AppCardContent>
      </AppCard>

      <AppCard>
        <AppCardHeader>
          <AppCardTitle>Time off</AppCardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            A single date, or part of one, when {possessive === 'your' ? 'you are' : 'they are'} not
            seeing patients. This does not change the weekly hours above.
          </p>
        </AppCardHeader>
        <AppCardContent className="space-y-5">
          <TimeOffList
            blocks={timeOff.data ?? []}
            isLoading={timeOff.isLoading}
            isError={timeOff.isError}
            onRemove={(id) => dropBlock.mutate(id)}
            isBusy={dropBlock.isPending}
          />
          <AddTimeOffForm onSubmit={(p) => addBlock.mutate(p)} isBusy={addBlock.isPending} />
        </AppCardContent>
      </AppCard>

      {pendingImpact && (
        <ImpactModal
          isOpen
          onClose={() => setPendingImpact(null)}
          affectedCount={pendingImpact.count}
          action={pendingImpact.kind === 'remove' ? 'removal' : 'update'}
          confirmLabel={pendingImpact.kind === 'remove' ? 'Remove anyway' : 'Save anyway'}
          onForceUpdate={confirmImpact}
          onCancel={() => setPendingImpact(null)}
          isForceLoading={editWindow.isPending || dropWindow.isPending}
        />
      )}
    </div>
  )
}

function WeekdayRow({
  weekday,
  name,
  windows,
  onSave,
  onRemove,
  onAdd,
  isBusy,
}: {
  weekday: number
  name: string
  windows: AvailabilityWindow[]
  onSave: (id: string, payload: { startTime: string; endTime: string }) => void
  onRemove: (id: string) => void
  onAdd: (payload: { startTime: string; endTime: string }) => void
  isBusy: boolean
}) {
  const [adding, setAdding] = useState(false)

  return (
    <section
      aria-labelledby={`weekday-${weekday}`}
      className="rounded-2xl border border-slate-100 p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 id={`weekday-${weekday}`} className="text-sm font-black uppercase tracking-widest">
          {name}
        </h3>
        {windows.length === 0 && !adding && (
          <AppBadge variant="neutral" className="text-[10px] font-bold uppercase">
            Not working
          </AppBadge>
        )}
      </div>

      <div className="mt-4 space-y-4">
        {windows.map((window) => (
          <WindowFields
            key={window.id}
            window={window}
            onSave={(payload) => onSave(window.id, payload)}
            onRemove={() => onRemove(window.id)}
            isBusy={isBusy}
          />
        ))}

        {adding ? (
          <WindowFields
            onSave={(payload) => {
              onAdd(payload)
              setAdding(false)
            }}
            onCancel={() => setAdding(false)}
            isBusy={isBusy}
          />
        ) : (
          <AppButton
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setAdding(true)}
            className="rounded-full font-bold"
          >
            <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
            Add hours on {name}
          </AppButton>
        )}
      </div>
    </section>
  )
}

/**
 * One window's start and end. The controls sit in a grid, and the helper line
 * is a row of its own beneath them: that is the I10 fix. Putting the helper
 * inside a bottom-aligned flex column is what knocked the old inputs out of
 * line with each other.
 */
function WindowFields({
  window,
  onSave,
  onRemove,
  onCancel,
  isBusy,
}: {
  window?: AvailabilityWindow
  onSave: (payload: { startTime: string; endTime: string }) => void
  onRemove?: () => void
  onCancel?: () => void
  isBusy: boolean
}) {
  const [startTime, setStartTime] = useState(window?.startTime ?? '09:00')
  const [endTime, setEndTime] = useState(window?.endTime ?? '17:00')
  const fieldId = window?.id ?? 'new'

  const span = minutesBetween(startTime, endTime)
  const tooShort = span < MIN_SLOT_MINUTES
  const unchanged = !!window && startTime === window.startTime && endTime === window.endTime
  const error = tooShort
    ? span <= 0
      ? 'The end time must be after the start time.'
      : `A window has to be at least ${MIN_SLOT_MINUTES} minutes.`
    : undefined

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (tooShort) return
        onSave({ startTime, endTime })
      }}
      className="rounded-xl bg-slate-50/60 p-4"
    >
      <div className="grid gap-4 sm:grid-cols-[10rem_10rem_1fr] sm:items-end">
        <AppFormField label="From" htmlFor={`start-${fieldId}`} required>
          <AppInput
            id={`start-${fieldId}`}
            type="time"
            step={TIME_INPUT_STEP_SECONDS}
            value={startTime}
            aria-invalid={tooShort || undefined}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setStartTime(e.target.value)}
          />
        </AppFormField>
        <AppFormField label="To" htmlFor={`end-${fieldId}`} required error={error}>
          <AppInput
            id={`end-${fieldId}`}
            type="time"
            step={TIME_INPUT_STEP_SECONDS}
            value={endTime}
            aria-invalid={tooShort || undefined}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEndTime(e.target.value)}
          />
        </AppFormField>
        <div className="flex flex-wrap gap-2 sm:justify-end">
          <AppButton
            type="submit"
            size="sm"
            disabled={isBusy || tooShort || unchanged}
            className="rounded-full font-bold"
          >
            {window ? 'Save' : 'Add'}
          </AppButton>
          {onRemove && (
            <AppButton
              type="button"
              size="sm"
              variant="ghost"
              disabled={isBusy}
              onClick={onRemove}
              className="rounded-full font-bold text-danger"
            >
              <Trash2 className="mr-1 h-4 w-4" aria-hidden="true" />
              Remove
            </AppButton>
          )}
          {onCancel && (
            <AppButton
              type="button"
              size="sm"
              variant="outline"
              onClick={onCancel}
              className="rounded-full font-bold"
            >
              Cancel
            </AppButton>
          )}
        </div>
      </div>
      {window?.location && (
        <p className="mt-3 flex items-center gap-1 text-[11px] font-bold uppercase tracking-tight text-slate-400">
          <Clock className="h-3 w-3" aria-hidden="true" />
          {window.location.name} · times in {window.location.timezone}
        </p>
      )}
    </form>
  )
}

function TimeOffList({
  blocks,
  isLoading,
  isError,
  onRemove,
  isBusy,
}: {
  blocks: TimeOffBlock[]
  isLoading: boolean
  isError: boolean
  onRemove: (id: string) => void
  isBusy: boolean
}) {
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading time off...</p>
  if (isError)
    return (
      <p role="alert" className="text-sm font-semibold text-danger">
        Time off could not be loaded. Reload the page to try again.
      </p>
    )
  if (blocks.length === 0)
    return (
      <p className="rounded-2xl border-2 border-dashed border-slate-100 py-6 text-center text-sm font-medium text-slate-400">
        No time off coming up.
      </p>
    )

  return (
    <ul className="space-y-2">
      {blocks.map((block) => (
        <li
          key={block.id}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 px-4 py-3"
        >
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-bold">
              <CalendarOff className="h-4 w-4 text-slate-400" aria-hidden="true" />
              {/* The row stores a date with no time, so it is formatted as a
                  date key: reading it as an instant would shift it a day for
                  anyone west of UTC. */}
              {formatDateKey(block.date.slice(0, 10), {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {block.startTime && block.endTime
                ? `${block.startTime} to ${block.endTime}`
                : 'All day'}
              {block.reason ? ` · ${block.reason}` : ''}
            </p>
          </div>
          <AppButton
            type="button"
            size="sm"
            variant="ghost"
            disabled={isBusy}
            onClick={() => onRemove(block.id)}
            className="rounded-full font-bold text-danger"
          >
            <Trash2 className="mr-1 h-4 w-4" aria-hidden="true" />
            Remove
          </AppButton>
        </li>
      ))}
    </ul>
  )
}

function AddTimeOffForm({
  onSubmit,
  isBusy,
}: {
  onSubmit: (payload: {
    date: string
    startTime?: string
    endTime?: string
    reason?: string
  }) => void
  isBusy: boolean
}) {
  const [date, setDate] = useState(todayKey())
  const [wholeDay, setWholeDay] = useState('all')
  const [startTime, setStartTime] = useState('13:00')
  const [endTime, setEndTime] = useState('17:00')
  const [reason, setReason] = useState('')

  const partial = wholeDay === 'part'
  // The server refuses one half of a window, because a missing end time would
  // silently become 23:59 rather than the afternoon that was meant.
  const badWindow = partial && minutesBetween(startTime, endTime) <= 0

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!date || badWindow) return
        onSubmit({
          date,
          ...(partial ? { startTime, endTime } : {}),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        })
        setReason('')
      }}
      className="rounded-2xl border border-slate-100 bg-slate-50/60 p-5"
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
        <AppFormField label="Date" htmlFor="timeoff-date" required>
          <AppInput
            id="timeoff-date"
            type="date"
            value={date}
            min={todayKey()}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDate(e.target.value)}
          />
        </AppFormField>
        {/* AppSelect wraps itself in an AppFormField when given a label, so it
            is not nested in another one. */}
        <AppSelect
          id="timeoff-span"
          label="How much of it"
          value={wholeDay}
          onValueChange={setWholeDay}
          options={[
            { label: 'The whole day', value: 'all' },
            { label: 'Part of the day', value: 'part' },
          ]}
        />
        {partial ? (
          <>
            <AppFormField label="From" htmlFor="timeoff-start" required>
              <AppInput
                id="timeoff-start"
                type="time"
                step={TIME_INPUT_STEP_SECONDS}
                value={startTime}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setStartTime(e.target.value)}
              />
            </AppFormField>
            <AppFormField
              label="To"
              htmlFor="timeoff-end"
              required
              error={badWindow ? 'The end time must be after the start time.' : undefined}
            >
              <AppInput
                id="timeoff-end"
                type="time"
                step={TIME_INPUT_STEP_SECONDS}
                value={endTime}
                aria-invalid={badWindow || undefined}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setEndTime(e.target.value)}
              />
            </AppFormField>
          </>
        ) : (
          <AppFormField label="Reason" htmlFor="timeoff-reason" descriptionBelow>
            <AppInput
              id="timeoff-reason"
              type="text"
              value={reason}
              maxLength={200}
              placeholder="Optional"
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setReason(e.target.value)}
            />
          </AppFormField>
        )}
      </div>

      {partial && (
        <div className="mt-4 max-w-sm">
          <AppFormField label="Reason" htmlFor="timeoff-reason-part" descriptionBelow>
            <AppInput
              id="timeoff-reason-part"
              type="text"
              value={reason}
              maxLength={200}
              placeholder="Optional"
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setReason(e.target.value)}
            />
          </AppFormField>
        </div>
      )}

      <div className="mt-5">
        <AppButton
          type="submit"
          disabled={isBusy || !date || badWindow}
          className="rounded-full font-bold"
        >
          {isBusy ? 'Adding...' : 'Add time off'}
        </AppButton>
      </div>
    </form>
  )
}
