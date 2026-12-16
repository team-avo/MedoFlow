'use client'

/**
 * Staff: book one appointment from the dashboard (CTO-24). For the owner (who
 * is often the doctor), the front desk, or a custom role with
 * `appointments.create`: a walk-in or a phone booking, with no website needed.
 *
 * Find the patient, or add one with a name and an email or phone (no password;
 * an optional invite link is shown for copying). Pick the service, clinician,
 * location and a time from real availability, or press "Walk-in, now" for the
 * next free time today. A prepay service can be marked "collect at desk".
 */
import React, { useId, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { cn } from '@/lib/utils'
import { Copy, Globe, UserPlus, Zap } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AppCombobox, AppFormField, SlotPicker } from '@/components/ui-system'
import {
  dateKeyInZone,
  displayTimeZoneAbbreviation,
  formatSlotTime,
  isTodayKey,
  systemTimeZone,
} from '@/lib/timezone'
import { useDisplayTimeZone } from '@/contexts/DisplayTimeZoneContext'
import { buildZoneOptions } from '@/lib/constants/timezones'
import { getClinicPatients, contactLabel, type ClinicPatient } from '@/lib/patientApi'
import {
  createClinicPatient,
  createStaffAppointment,
  getStaffLocations,
  getStaffProviders,
  getStaffServices,
  getStaffSlots,
  walkInStart,
  type StaffBookingSource,
} from '@/lib/staffBookingApi'
import { bookingErrorMessage } from '@/lib/bookingErrors'
import { apiErrorOf } from '@/lib/apiError'
import { useAppToast } from '@/hooks/useAppToast'
import { getOnboardingForAppointment } from '@/lib/formsApi'
import { OnboardingFillDialog, SendOnboardingButton } from '@/components/forms/OnboardingActions'
import type { TimeSlot } from '@/lib/types/booking'

/**
 * F21: the message both contact fields show. The server's rule is a single
 * `.refine` on clinicPatientCreateSchema whose message is attached to
 * `email`, so a staff member filling in a phone and no email would have been
 * told the email was wrong. Said once, on both.
 */
const CONTACT_REQUIRED = 'Enter an email or a phone number.'

interface NewAppointmentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onBooked: () => void
  /** Pre-select a clinician, e.g. the owner-doctor's own provider. */
  defaultProviderId?: string | null
}

const selectClass =
  'h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

export function NewAppointmentDialog({
  open,
  onOpenChange,
  onBooked,
  defaultProviderId,
}: NewAppointmentDialogProps) {
  const toast = useAppToast()
  const [patientMode, setPatientMode] = useState<'existing' | 'new'>('existing')
  const [patientId, setPatientId] = useState('')
  const [newName, setNewName] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [newPhone, setNewPhone] = useState('')
  // F21: an error on a field nobody has touched yet is noise. These say "has
  // been left", which is react-hook-form's onTouched in a form that does not
  // use react-hook-form.
  const [nameTouched, setNameTouched] = useState(false)
  const [contactTouched, setContactTouched] = useState(false)
  const [sendInvite, setSendInvite] = useState(true)
  const [serviceId, setServiceId] = useState('')
  const [providerId, setProviderId] = useState(defaultProviderId ?? '')
  const [locationId, setLocationId] = useState('')
  const [date, setDate] = useState(() => dateKeyInZone())
  const [slot, setSlot] = useState<Pick<TimeSlot, 'start' | 'end' | 'locationId'> | null>(null)
  // F20b: the zone this dialog reads its slots in. Local on purpose, and not
  // the header's zone: changing that one remounts the page under the header
  // (see contexts/DisplayTimeZoneContext), which would close this dialog over
  // a half-filled booking. Null means the clinic's own zone, which is the
  // default the ask names. It is a reading aid only: the slot instants sent
  // to the API are untouched, so booking cannot change with it.
  const [readingZone, setReadingZone] = useState<string | null>(null)
  const [source, setSource] = useState<StaffBookingSource>('WALK_IN')
  const [collectAtDesk, setCollectAtDesk] = useState(true)
  // CTO-31: in person or a video visit; starts from the service's default.
  const [modeChoice, setModeChoice] = useState<'IN_PERSON' | 'VIRTUAL' | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [inviteLink, setInviteLink] = useState<string | null>(null)
  // A new patient's invite link, kept if the booking itself then fails.
  const [pendingInvite, setPendingInvite] = useState<string | null>(null)
  // F1: a new patient's onboarding form, offered once they are booked.
  const [onboardingFor, setOnboardingFor] = useState<{
    patientId: string
    appointmentId: string
  } | null>(null)
  const [onboardingDone, setOnboardingDone] = useState(false)
  const [filling, setFilling] = useState(false)
  const { data: onboarding } = useQuery({
    queryKey: ['appointment-onboarding', onboardingFor?.appointmentId],
    queryFn: () => getOnboardingForAppointment(onboardingFor!.appointmentId),
    enabled: !!onboardingFor,
    retry: false,
  })

  const queryClient = useQueryClient()
  const { data: patients = [] } = useQuery({
    queryKey: ['clinic-patients'],
    queryFn: getClinicPatients,
    enabled: open,
  })
  const { data: services = [] } = useQuery({
    queryKey: ['staff-services'],
    queryFn: getStaffServices,
    enabled: open,
  })
  const { data: providers = [] } = useQuery({
    queryKey: ['staff-providers'],
    queryFn: getStaffProviders,
    enabled: open,
  })
  const { data: locations = [] } = useQuery({
    queryKey: ['staff-locations'],
    queryFn: getStaffLocations,
    enabled: open,
  })
  const service = services.find((s) => s.id === serviceId)
  const mode = modeChoice ?? service?.defaultMode ?? 'IN_PERSON'
  const eligibleProviders = useMemo(
    () => providers.filter((p) => p.providerServices.some((ps) => ps.serviceId === serviceId)),
    [providers, serviceId]
  )
  const effectiveProviderId = eligibleProviders.some((p) => p.id === providerId) ? providerId : ''
  const { data: slots = [], isFetching: slotsLoading } = useQuery({
    queryKey: ['staff-slots', serviceId, effectiveProviderId, date, locationId],
    queryFn: () =>
      getStaffSlots({
        serviceId,
        providerId: effectiveProviderId,
        date,
        locationId: locationId || undefined,
      }),
    enabled: open && !!serviceId && !!effectiveProviderId && !!date,
  })

  // F3.3: the e-mail is what distinguishes two patients with the same name,
  // so it rides along as the option's hint and is searched with it. The
  // filtering, the match count and the auto-select on a sole match are all
  // gone from here: they existed to compensate for results the user could not
  // see, and the combobox shows them instead.
  const patientOptions = useMemo(
    () => patients.map((p) => ({ value: p.id, label: p.name, hint: contactLabel(p.email) })),
    [patients]
  )

  const nameValid = newName.trim().length >= 2
  const contactValid = newEmail.trim().length > 0 || newPhone.trim().length > 0
  const newPatientValid = nameValid && contactValid
  // The invite goes by email only, and the backend quietly skips it when there
  // is none -- so a ticked box with no email promised something that never
  // happened. The control now says what it will actually do.
  const hasEmail = newEmail.trim().length > 0
  const willInvite = sendInvite && hasEmail
  const patientReady = patientMode === 'existing' ? !!patientId : newPatientValid
  const canSubmit = patientReady && !!effectiveProviderId && !!serviceId && !!slot && !submitting

  // F20b: the clinic's own zone is the default, exactly as the header's
  // switcher defaults, so the two agree until someone changes one of them.
  const { clinicTimeZone } = useDisplayTimeZone()
  const viewerZone = systemTimeZone()
  const zoneOptions = useMemo(
    () => buildZoneOptions(clinicTimeZone, viewerZone),
    [clinicTimeZone, viewerZone]
  )
  // Undefined, not null, when the clinic has no zone: that is what the
  // formatters take to mean "use the active display zone", which is the
  // behaviour this dialog had before the picker existed.
  const slotZone = readingZone ?? clinicTimeZone ?? undefined
  const zoneAbbr = displayTimeZoneAbbreviation(new Date(), slotZone)
  const zoneSelectId = useId()

  const reset = () => {
    setPatientMode('existing')
    setPatientId('')
    setNewName('')
    setNewEmail('')
    setNewPhone('')
    setSendInvite(true)
    setServiceId('')
    setProviderId(defaultProviderId ?? '')
    setLocationId('')
    setDate(dateKeyInZone())
    setSlot(null)
    setReadingZone(null)
    setSource('WALK_IN')
    setCollectAtDesk(true)
    setModeChoice(null)
    setError(null)
    setInviteLink(null)
    setPendingInvite(null)
    setOnboardingFor(null)
    setOnboardingDone(false)
    setFilling(false)
  }
  const close = () => {
    reset()
    onOpenChange(false)
  }

  const pickWalkInNow = async () => {
    if (!service || !effectiveProviderId) return
    const today = dateKeyInZone()
    setDate(today)
    setSource('WALK_IN')
    let todaysSlots: Pick<TimeSlot, 'start' | 'end' | 'locationId'>[] = []
    try {
      todaysSlots = await getStaffSlots({
        serviceId,
        providerId: effectiveProviderId,
        date: today,
        locationId: locationId || undefined,
      })
    } catch {
      // No slot list: book "now"; the server still refuses an overlap.
    }
    const now = walkInStart(todaysSlots, service.duration)
    setSlot({ start: now.startTime, end: now.endTime, locationId: now.locationId })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit || !slot) return
    setSubmitting(true)
    setError(null)
    let invite = pendingInvite
    const isNewPatient = patientMode === 'new' || !!pendingInvite
    try {
      let resolvedPatientId = patientId
      if (patientMode === 'new') {
        const created = await createClinicPatient({
          name: newName.trim(),
          email: newEmail.trim() || undefined,
          phone: newPhone.trim() || undefined,
          sendInvite: willInvite,
        })
        resolvedPatientId = created.patient.id
        // The roster is cached for 60s and was never invalidated anywhere, so a
        // patient created here was missing from the list the next time the
        // dialog opened. Insert optimistically AND invalidate: the insert makes
        // them appear now, the invalidate stops the stale list being reused.
        queryClient.setQueryData<ClinicPatient[]>(['clinic-patients'], (old) =>
          old
            ? [
                {
                  id: created.patient.id,
                  name: created.patient.name,
                  // The roster type carries a plain string; a patient created
                  // with only a phone has no email.
                  email: created.patient.email ?? '',
                },
                ...old,
              ]
            : old
        )
        void queryClient.invalidateQueries({ queryKey: ['clinic-patients'] })
        invite = created.inviteLink
        setPendingInvite(created.inviteLink)
        // Keep the patient selected if the booking itself fails below.
        setPatientMode('existing')
        setPatientId(created.patient.id)
      }
      const appointment = await createStaffAppointment({
        patientId: resolvedPatientId,
        providerId: effectiveProviderId,
        serviceId,
        locationId: locationId || slot.locationId || undefined,
        startTime: slot.start,
        endTime: slot.end,
        bookingSource: source,
        mode,
        ...(service?.requirePrepayment ? { collectAtDesk } : {}),
      })
      onBooked()
      toast.success('Appointment booked')
      if (invite) setInviteLink(invite)
      // F1: a new patient hasn't filled in the onboarding form yet.
      if (isNewPatient)
        setOnboardingFor({ patientId: resolvedPatientId, appointmentId: appointment.id })
      else if (!invite) close()
    } catch (err) {
      setError(
        bookingErrorMessage(err, apiErrorOf(err).message || 'Could not book. Please try again.')
      )
    } finally {
      setSubmitting(false)
    }
  }

  const booked = !!inviteLink || !!onboardingFor

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? onOpenChange(true) : close())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{booked ? 'Appointment booked' : 'New appointment'}</DialogTitle>
          <DialogDescription className="text-slate-600">
            {!booked
              ? 'Book a walk-in or a phone call. No website or patient password needed.'
              : onboardingFor && !onboardingDone
                ? "Next: the patient's onboarding form."
                : 'It is on the calendar.'}
          </DialogDescription>
        </DialogHeader>

        {booked ? (
          <div className="space-y-4">
            {inviteLink && (
              <div className="space-y-3" data-testid="invite-link">
                <p className="text-sm text-slate-700">
                  Booked. The patient can set up their account with this link (valid 24 hours):
                </p>
                <div className="flex items-center gap-2">
                  <Input readOnly value={inviteLink} aria-label="Patient invite link" />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      void navigator.clipboard?.writeText(inviteLink)
                      toast.success('Link copied')
                    }}
                  >
                    <Copy className="mr-1 h-4 w-4" /> Copy
                  </Button>
                </div>
              </div>
            )}
            {onboardingFor && (
              <div
                className="space-y-3 rounded-lg border border-slate-200 p-3"
                data-testid="new-patient-onboarding"
              >
                {!inviteLink && <p className="text-sm text-slate-700">Booked.</p>}
                {onboardingDone ? (
                  <p className="text-sm text-emerald-700" role="status">
                    Onboarding form saved. The consultation can start.
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-slate-700">
                      <span className="font-medium">Onboarding form:</span> a new patient fills it
                      in once, with their recording consent
                      {onboarding?.status?.required === false
                        ? '.'
                        : ', before the doctor can start the consultation.'}
                    </p>
                    <div className="flex flex-wrap items-start gap-2">
                      {onboarding?.template && (
                        <Button type="button" onClick={() => setFilling(true)}>
                          Fill in now
                        </Button>
                      )}
                      <SendOnboardingButton patientId={onboardingFor.patientId} />
                      {/* With the other choices, not a lone primary button below. */}
                      <Button type="button" variant="ghost" onClick={close}>
                        Later
                      </Button>
                    </div>
                    {onboarding?.template && (
                      <OnboardingFillDialog
                        open={filling}
                        onOpenChange={setFilling}
                        patientId={onboardingFor.patientId}
                        template={onboarding.template}
                        onDone={() => setOnboardingDone(true)}
                      />
                    )}
                  </>
                )}
              </div>
            )}
            {!(onboardingFor && !onboardingDone) && (
              <DialogFooter>
                <Button type="button" onClick={close}>
                  Done
                </Button>
              </DialogFooter>
            )}
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Patient</legend>
              {/* F3.3: this was ONE button whose label named where it would
                  take you, so the screen never said which mode you were in.
                  Two buttons, each showing its own state, is unambiguous. */}
              <div
                className="flex items-center gap-2"
                role="group"
                aria-label="How to choose the patient"
              >
                {(
                  [
                    ['existing', 'Select patient'],
                    ['new', 'Add new patient'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={patientMode === value}
                    onClick={() => setPatientMode(value)}
                    className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      patientMode === value
                        ? 'border-brand bg-brand-soft text-brand-strong'
                        : 'border-border text-slate-600 hover:bg-muted'
                    }`}
                  >
                    {value === 'new' && <UserPlus className="h-3.5 w-3.5" />}
                    {label}
                  </button>
                ))}
              </div>
              {patientMode === 'existing' ? (
                <AppCombobox
                  id="appt-patient"
                  aria-label="Patient"
                  options={patientOptions}
                  value={patientId}
                  onValueChange={setPatientId}
                  placeholder="Search by name or email"
                  emptyMessage="No patients match that search."
                />
              ) : (
                /* F21: these three had aria-labels and placeholders, no
                   visible labels, no required marking and nowhere to put an
                   error, and the whole thing was gated by a dashed hint box
                   instead. They are proper fields now, and they mirror the
                   rule the server actually enforces: clinicPatientCreateSchema
                   requires a name, and an email OR a phone. Marking phone
                   required would be a lie; marking neither leaves a staff
                   member guessing which of the two is missing, so the
                   either/or is stated on both. */
                <div className="grid gap-4 sm:grid-cols-3">
                  <AppFormField
                    label="Full name"
                    htmlFor="new-patient-name"
                    required
                    error={
                      nameTouched && !nameValid ? 'Enter the patient\u2019s full name.' : undefined
                    }
                  >
                    <Input
                      id="new-patient-name"
                      placeholder="Jane Doe"
                      value={newName}
                      onBlur={() => setNameTouched(true)}
                      onChange={(e) => setNewName(e.target.value)}
                    />
                  </AppFormField>
                  <AppFormField
                    label="Email"
                    htmlFor="new-patient-email"
                    descriptionBelow
                    description="Email or phone: at least one."
                    error={contactTouched && !contactValid ? CONTACT_REQUIRED : undefined}
                  >
                    <Input
                      id="new-patient-email"
                      type="email"
                      placeholder="jane@example.com"
                      value={newEmail}
                      onBlur={() => setContactTouched(true)}
                      onChange={(e) => setNewEmail(e.target.value)}
                    />
                  </AppFormField>
                  <AppFormField
                    label="Phone"
                    htmlFor="new-patient-phone"
                    descriptionBelow
                    description="Email or phone: at least one."
                    error={contactTouched && !contactValid ? CONTACT_REQUIRED : undefined}
                  >
                    <Input
                      id="new-patient-phone"
                      type="tel"
                      placeholder="(555) 010-0100"
                      value={newPhone}
                      onBlur={() => setContactTouched(true)}
                      onChange={(e) => setNewPhone(e.target.value)}
                    />
                  </AppFormField>
                  <label className="flex items-center gap-2 text-xs text-slate-600 sm:col-span-3">
                    <input
                      type="checkbox"
                      checked={willInvite}
                      disabled={!hasEmail}
                      onChange={(e) => setSendInvite(e.target.checked)}
                    />
                    {hasEmail
                      ? 'Send an account invite (you can also copy the link)'
                      : 'Send an account invite (add an email to send one)'}
                  </label>
                </div>
              )}
            </fieldset>

            {/* F3.3: service, clinician and time follow the patient rather
                than sitting there inert, so the dialog reads as one order of
                business instead of a wall of empty selects. */}
            {!patientReady && (
              <p className="rounded-md border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                {patientMode === 'existing'
                  ? 'Choose a patient, then pick a service, clinician and time.'
                  : // F21: the fields now mark what they need and say what is
                    // wrong, so this line is back to what it is for -- saying
                    // what comes next.
                    'Then pick a service, clinician and time.'}
              </p>
            )}
            {/* Always mounted and disabled until a patient is chosen, rather
                than swapped in. These ~190 lines used to appear on the keystroke
                that completed the patient's details, which moved everything
                below the insertion point: the Location select landed under the
                pointer and took a click meant for the invite checkbox above it.
                One native `disabled` on the fieldset disables every control
                inside, so nothing needs its own flag. Tailwind's `disabled:`
                variant does not cascade, hence the explicit dimming. */}
            <fieldset
              disabled={!patientReady}
              className={cn('space-y-4 border-0 p-0', !patientReady && 'opacity-60')}
            >
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="appt-service" className="text-sm font-medium">
                      Service
                    </label>
                    <select
                      id="appt-service"
                      className={selectClass}
                      value={serviceId}
                      onChange={(e) => {
                        setServiceId(e.target.value)
                        setSlot(null)
                      }}
                    >
                      <option value="">Select a service</option>
                      {services.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.duration} min)
                        </option>
                      ))}
                    </select>
                    {services.length === 0 && (
                      <p className="text-xs text-slate-500">
                        No services yet. Add one under Commerce, Services.
                      </p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="appt-provider" className="text-sm font-medium">
                      Clinician
                    </label>
                    <select
                      id="appt-provider"
                      className={selectClass}
                      value={effectiveProviderId}
                      onChange={(e) => {
                        setProviderId(e.target.value)
                        setSlot(null)
                      }}
                      disabled={!serviceId}
                    >
                      <option value="">Select a clinician</option>
                      {eligibleProviders.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.firstName} {p.lastName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="appt-location" className="text-sm font-medium">
                      Location
                    </label>
                    <select
                      id="appt-location"
                      className={selectClass}
                      value={locationId}
                      onChange={(e) => {
                        setLocationId(e.target.value)
                        setSlot(null)
                      }}
                    >
                      <option value="">Any location</option>
                      {locations.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="appt-date" className="text-sm font-medium">
                      Date
                    </label>
                    <Input
                      id="appt-date"
                      type="date"
                      value={date}
                      min={dateKeyInZone()}
                      onChange={(e) => {
                        setDate(e.target.value)
                        setSlot(null)
                      }}
                    />
                  </div>
                </div>

                <fieldset className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <legend className="text-sm font-medium">Time</legend>
                    <div className="flex items-center gap-2">
                      {/* F20b: which zone these times are in, and a way to read
                          them in another. The dialog needs its own, because it
                          covers the header where the app-wide one lives: this
                          is the moment a receptionist is choosing between 12:00
                          and 4:30, and nothing here said in whose hours. */}
                      <label htmlFor={zoneSelectId} className="sr-only">
                        Show times in
                      </label>
                      <div className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1">
                        <Globe className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                        <select
                          id={zoneSelectId}
                          value={slotZone ?? ''}
                          onChange={(e) => {
                            // Picking the clinic's own zone clears the choice
                            // rather than pinning the same value, so the label
                            // reads as clinic time rather than a coincidence.
                            const next = e.target.value
                            setReadingZone(next === clinicTimeZone ? null : next)
                          }}
                          className="max-w-[11rem] cursor-pointer truncate border-0 bg-transparent py-0 pl-0 pr-5 text-xs font-bold text-slate-600 outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                        >
                          {zoneOptions.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                        <span
                          className={
                            readingZone && readingZone !== clinicTimeZone
                              ? 'rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-black uppercase text-amber-700'
                              : 'text-[10px] font-black uppercase tracking-wide text-slate-400'
                          }
                        >
                          {readingZone && readingZone !== clinicTimeZone
                            ? 'Not clinic time'
                            : zoneAbbr}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void pickWalkInNow()}
                        disabled={!service || !effectiveProviderId}
                        className="inline-flex items-center gap-1 rounded-full bg-brand px-3 py-1 text-xs font-semibold text-brand-foreground disabled:opacity-50"
                      >
                        <Zap className="h-3.5 w-3.5" /> Walk-in, now
                      </button>
                    </div>
                  </div>
                  {!serviceId || !effectiveProviderId ? (
                    <p className="text-sm text-slate-600">
                      Choose a service and clinician to see times.
                    </p>
                  ) : slotsLoading ? (
                    <p className="text-sm text-slate-600">Loading times…</p>
                  ) : slots.length === 0 ? (
                    <p className="text-sm text-slate-600">
                      {/* Past times are no longer offered (P0c), so this now also
                          shows late in a day whose morning was free. The walk-in
                          escape hatch is the right thing to point at -- but only
                          for today: pickWalkInNow resets the date to today, so
                          promising it on a date three weeks out was a lie. */}
                      {isTodayKey(date)
                        ? 'No open times left today. "Walk-in, now" still books a time.'
                        : 'No open times on this date.'}
                    </p>
                  ) : (
                    // Capped here, unlike the other two dialogs: this one has
                    // the most fields under it, and an all-day provider on
                    // 30-minute steps is ~48 buttons, which pushed Book off
                    // the bottom. The DialogContent already scrolls, so this
                    // is a nested scroller -- the lesser of the two evils.
                    <SlotPicker
                      slots={slots}
                      date={date}
                      selectedStart={slot?.start ?? null}
                      onSelect={setSlot}
                      columns={4}
                      maxHeight="min(38vh, 300px)"
                      timeZone={slotZone}
                    />
                  )}
                  {slot && (
                    <p className="text-xs text-slate-600" data-testid="chosen-time">
                      Booking {formatSlotTime(slot.start, date, slotZone)} ({zoneAbbr})
                    </p>
                  )}
                </fieldset>

                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <span className="font-medium">Booked by</span>
                  {(['WALK_IN', 'PHONE'] as const).map((s) => (
                    <label key={s} className="flex items-center gap-1.5">
                      <input
                        type="radio"
                        name="booking-source"
                        checked={source === s}
                        onChange={() => setSource(s)}
                      />
                      {s === 'WALK_IN' ? 'Walk-in' : 'Phone'}
                    </label>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <span className="font-medium">Visit type</span>
                  {(
                    [
                      ['IN_PERSON', 'In person'],
                      ['VIRTUAL', 'Video visit'],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value} className="flex items-center gap-1.5">
                      <input
                        type="radio"
                        name="visit-mode"
                        checked={mode === value}
                        onChange={() => setModeChoice(value)}
                      />
                      {label}
                    </label>
                  ))}
                </div>

                {service?.requirePrepayment && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={collectAtDesk}
                      onChange={(e) => setCollectAtDesk(e.target.checked)}
                    />
                    Collect payment at the desk (otherwise the patient pays online first)
                  </label>
                )}
              </>
            </fieldset>

            {error && (
              <p role="alert" className="rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">
                {error}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Close
              </Button>
              <Button type="submit" disabled={!canSubmit}>
                {submitting ? 'Booking…' : 'Book appointment'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
