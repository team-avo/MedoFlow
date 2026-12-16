'use client'

import React, { useState, useEffect, useCallback, useRef } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import * as consultationApi from '@/lib/consultationApi'
import * as aiScribeApi from '@/lib/aiScribeApi'
import {
  contactLabel,
  createVisitRecord,
  getPatientEntitlements,
  getVisitByAppointment,
} from '@/lib/patientApi'
import { EntitlementsBadge } from '@/components/patient/EntitlementsBadge'
import { SilentRecordingPrompt } from '@/components/consultation/SilentRecordingPrompt'
import { useSilentRecordingPrompt } from '@/hooks/useSilentRecordingPrompt'
import { DEFAULT_SILENCE_MS } from '@/lib/idleRecording'
import { apiErrorOf, type ApiErrorInfo } from '@/lib/apiError'
import { startConsultationRecordingFlow } from '@/lib/consultationRecordingFlow'
import { useAudioRecorder } from '@/hooks/useAudioRecorder'
import { useAppToast } from '@/hooks/useAppToast'
import { useScribeCapabilities, useScribeSession } from '@/hooks/useScribeSession'
import { JitsiVideoCall } from '@/components/consultation/JitsiVideoCall'
import {
  ConsultControls,
  type RecordingControlState,
} from '@/components/consultation/ConsultControls'
import { LiveTranscriptPanel } from '@/components/consultation/LiveTranscriptPanel'
import { useLiveTranscription } from '@/hooks/useLiveTranscription'
import { ScribeWorkspace } from '@/components/aiScribe/ScribeWorkspace'

// UI System Components
import { PageContainer } from '@/components/layout/PageContainer'
import {
  AppCard,
  AppCardHeader,
  AppCardTitle,
  AppCardContent,
} from '@/components/ui-system/AppCard'
import { AppButton } from '@/components/ui-system/AppButton'
import { ManualNoteModal } from '@/components/visit/ManualNoteModal'
import { OnboardingGateCard } from '@/components/consultation/OnboardingGateCard'
import { IntakeFormsSection } from '@/components/intake/IntakeFormsSection'
import { getPatientForms } from '@/lib/formsApi'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  Video,
  Sparkles,
  Copy,
  Lock,
  Activity,
  AlertTriangle,
  PencilLine,
  ShieldX,
} from 'lucide-react'
import { cn } from '@/lib/utils'
// The room header must agree with the calendar: both read the clinic's zone.
import { formatDateTime } from '@/lib/timezone'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
}

function statusLabel(status: string): string {
  const map: Record<string, string> = {
    NOT_STARTED: 'Not Started',
    READY: 'Ready',
    LIVE: 'Live',
    RECORDING: 'Recording',
    ENDED: 'Ended',
    PROCESSING: 'Processing',
    TRANSCRIPT_READY: 'Transcript Ready',
    FAILED: 'Failed',
    STOPPED: 'Stopped',
    UPLOADING: 'Uploading…',
    STORED: 'Stored',
    PENDING: 'Pending',
    GRANTED: 'Granted',
    DECLINED: 'Declined',
    TRANSCRIBING: 'Transcribing…',
    DRAFT_GENERATED: 'Draft Ready',
    EDITED: 'Edited',
    APPROVED: 'Approved',
  }
  return map[status] || status
}

function statusColor(status: string): string {
  const colors: Record<string, string> = {
    READY: 'bg-blue-100 text-blue-800',
    LIVE: 'bg-emerald-100 text-emerald-800',
    RECORDING: 'bg-red-100 text-red-800',
    ENDED: 'bg-slate-100 text-slate-800',
    PROCESSING: 'bg-amber-100 text-amber-800',
    TRANSCRIPT_READY: 'bg-emerald-100 text-emerald-800',
    FAILED: 'bg-red-100 text-red-800',
    GRANTED: 'bg-emerald-100 text-emerald-800',
    PENDING: 'bg-amber-100 text-amber-800',
    STORED: 'bg-emerald-100 text-emerald-800',
    DRAFT_GENERATED: 'bg-blue-100 text-blue-800',
    APPROVED: 'bg-emerald-100 text-emerald-800',
  }
  return colors[status] || 'bg-slate-100 text-slate-800'
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/** CTO-30/39: where this scribe was started from (`?from=`), for usage analytics. */
const SCRIBE_ORIGINS = ['command_center', 'appointments_list', 'reminder']
function scribeOrigin(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const from = new URLSearchParams(window.location.search).get('from')
  return from && SCRIBE_ORIGINS.includes(from) ? from : undefined
}

export default function ConsultationRoomPage() {
  const params = useParams()
  const router = useRouter()
  const appointmentId = params.id as string

  const [session, setSessionState] = useState<consultationApi.ConsultationSession | null>(null)
  // Responses that omit the appointment keep the one already loaded (mode!).
  const setSession = useCallback(
    (next: React.SetStateAction<consultationApi.ConsultationSession | null>) =>
      setSessionState((prev) =>
        consultationApi.withSessionContext(prev, typeof next === 'function' ? next(prev) : next)
      ),
    []
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<ApiErrorInfo | null>(null)
  const [uploading, setUploading] = useState(false)
  const [transcribing, setTranscribing] = useState(false)
  const [manualNoteOpen, setManualNoteOpen] = useState(false)
  // A demo session (synthetic conversation) when no recording fed the scribe.
  const [demoSessionId, setDemoSessionId] = useState<string | null>(null)
  const [simulating, setSimulating] = useState(false)
  // When the provider leaves the Jitsi call while recording, we stop the
  // MediaRecorder and flag that we're waiting for the final blob to arrive.
  // A watching effect then auto-uploads + transcribes it. Without this
  // indirection we'd try to read `recorder.audioBlob` before React has set
  // it from the MediaRecorder `onstop` callback.
  const [autoUploadPending, setAutoUploadPending] = useState(false)
  const initialized = useRef(false)

  // ----- Video call state -----
  const [videoRoom, setVideoRoom] = useState<consultationApi.VideoRoomResult | null>(null)
  const [videoLoading, setVideoLoading] = useState(false)
  const [videoActive, setVideoActive] = useState(false)
  // Handlers are defined further down; the autostart effect calls the latest.
  const handleStartRecordingRef = useRef<() => Promise<void>>(async () => undefined)
  const handleStartVideoCallRef = useRef<() => Promise<void>>(async () => undefined)
  // F7 reaches the end chain through this: handleCallEnded is rebuilt every
  // render, and the silence hook must not depend on its identity.
  const handleCallEndedRef = useRef<() => void>(() => undefined)

  const recorder = useAudioRecorder()
  const toast = useAppToast()
  const { data: caps } = useScribeCapabilities()

  // The AI scribe session behind this consultation: everything after the
  // recording is the shared review core (F2.1).
  const scribeSessionId = session?.aiScribeSessionId ?? demoSessionId
  const scribe = useScribeSession({ by: 'id', sessionId: scribeSessionId })
  const scribeStatus = scribe.session?.status

  const showError = useCallback((err: unknown) => setError(apiErrorOf(err)), [])

  // F1: the patient's onboarding answers and this visit's intake form.
  const { data: patientForms = [], isLoading: patientFormsLoading } = useQuery({
    queryKey: ['forms', 'patient', session?.patientId, session?.clinicId],
    queryFn: () => getPatientForms(session!.patientId, session?.clinicId),
    enabled: !!session?.patientId,
  })

  // F6 (H11): entitlements feed the badge beside the patient's name.
  const { data: entitlements } = useQuery({
    queryKey: ['patient-entitlements', session?.patientId],
    queryFn: () => getPatientEntitlements(session!.patientId),
    enabled: !!session?.patientId,
  })

  // ----- Live captions while recording (WS2) -----
  const liveSessionId = session?.id
  const live = useLiveTranscription({
    stream: recorder.stream,
    enabled:
      !!liveSessionId && session?.consentStatus === 'GRANTED' && caps?.liveTranscription !== false,
    transcribe: (segment, seq) => consultationApi.liveTranscript(liveSessionId!, segment, seq),
    // CTO-41: the server owns the cadence bounds, the hook owns the policy.
    ...(caps?.liveSegmentMs ? { segmentMs: caps.liveSegmentMs } : {}),
    ...(caps?.liveSegmentMinMs ? { minSegmentMs: caps.liveSegmentMinMs } : {}),
    ...(caps?.liveSegmentMaxMs ? { maxSegmentMs: caps.liveSegmentMaxMs } : {}),
  })

  // ----- Load or create session -----
  const initSession = useCallback(async () => {
    if (initialized.current) return
    try {
      initialized.current = true
      setLoading(true)
      setError(null)
      const s = await consultationApi.startConsultation(appointmentId)
      setSession(s)
    } catch (err: unknown) {
      initialized.current = false
      showError(err)
    } finally {
      setLoading(false)
    }
  }, [appointmentId, showError, setSession])

  useEffect(() => {
    initSession()
  }, [initSession])

  // ----- Refresh session -----
  const sessionId = session?.id
  const consentStatus = session?.consentStatus
  const refreshSession = useCallback(async () => {
    if (!sessionId) return
    try {
      const s = await consultationApi.getSession(sessionId)
      setSession(s)
    } catch {
      // ignore
    }
  }, [sessionId, setSession])

  // ----- Poll for the patient's consent decision -----
  useEffect(() => {
    if (!sessionId || consentStatus === 'GRANTED' || consentStatus === 'DECLINED') return

    const poll = setInterval(() => {
      refreshSession()
    }, 3000)

    return () => clearInterval(poll)
  }, [sessionId, consentStatus, refreshSession])

  // ----- The consultation follows the scribe (TRANSCRIPT_READY / FAILED) -----
  useEffect(() => {
    if (scribeStatus && scribeStatus !== 'TRANSCRIBING' && scribeStatus !== 'RECORDING') {
      setTranscribing(false)
      void refreshSession()
    }
  }, [scribeStatus, refreshSession])

  // ----- Upload + transcribe a finished recording -----
  const uploadAndTranscribe = useCallback(
    async (blob: Blob) => {
      if (!session) return
      try {
        setError(null)
        setUploading(true)
        const uploaded = await consultationApi.uploadRecording(session.id, blob)
        setSession(uploaded)
        setUploading(false)

        setTranscribing(true)
        const result = await consultationApi.startTranscription(session.id)
        setSession(result.session)
        scribe.restartPolling()
      } catch (err: unknown) {
        showError(err)
        setTranscribing(false)
        await refreshSession()
      } finally {
        setUploading(false)
      }
    },
    [session, scribe, showError, refreshSession, setSession]
  )

  // ----- "Start scribe" from a list (CTO-30): ?autostart=1 -----
  // Straight into recording once consent is in: audio only in person, the
  // video call (which records once joined) for a video visit.
  const autoStarted = useRef(false)
  const wantsAutostart =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('autostart') === '1'
  useEffect(() => {
    if (!wantsAutostart || autoStarted.current || !session) return
    if (session.consentStatus !== 'GRANTED' || session.recordingStatus !== 'NOT_STARTED') return
    autoStarted.current = true
    if (session.appointment?.mode === 'IN_PERSON') void handleStartRecordingRef.current()
    else void handleStartVideoCallRef.current()
  }, [wantsAutostart, session])

  // ----- Auto-upload the captured blob when the call ends -----
  // `autoUploadPending` is flipped on by `handleCallEnded`; we wait here
  // for MediaRecorder's async onstop to populate `recorder.audioBlob` and
  // then kick the upload → transcription chain without any user click.
  useEffect(() => {
    if (!autoUploadPending || !recorder.audioBlob || !session) return

    const blob = recorder.audioBlob
    setAutoUploadPending(false)

    void (async () => {
      // Let the backend know recording is done (best-effort).
      await consultationApi.stopRecording(session.id).catch(() => null)
      toast.success('Transcribing the call. Hold tight')
      await uploadAndTranscribe(blob)
    })()
  }, [autoUploadPending, recorder.audioBlob, session, toast, uploadAndTranscribe])

  // ----- In-person consent (CTO-30/31) -----
  const handleAttestConsent = async () => {
    if (!session) return
    try {
      setError(null)
      setSession(await consultationApi.attestConsent(session.id))
    } catch (err: unknown) {
      showError(err)
    }
  }

  // ----- Video Call Controls -----
  const handleStartVideoCall = async () => {
    if (!session) return
    try {
      setVideoLoading(true)
      setError(null)
      const room = await consultationApi.createVideoRoom(session.id)
      setVideoRoom(room)
      setVideoActive(true)
    } catch (err: unknown) {
      showError(err)
    } finally {
      setVideoLoading(false)
    }
  }

  // ----- Auto-Scribe wiring -----
  // When the provider enters the Jitsi conference, we start capturing mic
  // audio right away: assuming consent was granted (which is now the
  // default on any appointment booked with the consent checkbox on).
  const handleMeetingStarted = async () => {
    if (!session) return
    // Say why the AI scribe did not start; the Start recording button stays
    // available (with its reason) in the controls bar.
    if (session.consentStatus !== 'GRANTED') {
      toast.info(
        session.consentStatus === 'DECLINED'
          ? 'Not recording: the patient declined AI recording'
          : 'Not recording yet: waiting for the patient’s consent'
      )
      return
    }
    if (caps && !caps.available) {
      toast.info('Not recording: the AI scribe is not set up on this server')
      return
    }
    if (recorder.isRecording || session.recordingStatus === 'RECORDING') return
    try {
      const updated = await startConsultationRecordingFlow({
        startBrowserCapture: () => recorder.startRecording(),
        markRecordingStarted: () =>
          consultationApi.startRecording(session.id, undefined, scribeOrigin()),
        rollbackBrowserCapture: async () => {
          recorder.cancelRecording()
        },
      })
      setSession(updated)
      toast.success('AI Scribe started recording')
    } catch (err: unknown) {
      // A microphone problem is shown by recorder.error; anything else here.
      if (!recorder.error) showError(err)
    }
  }

  // Provider leaves the Jitsi call. If a recording was running, flag
  // `autoUploadPending` so the watcher effect below uploads the final
  // blob once MediaRecorder's onstop handler has populated
  // `recorder.audioBlob` in state.
  const handleCallEnded = () => {
    setVideoActive(false)
    if (recorder.isRecording) {
      setAutoUploadPending(true)
      recorder.stopRecording() // async via MediaRecorder.onstop
      toast.success('Call ended. AI Scribe is finishing up')
    } else if (recorder.audioBlob) {
      // Already have a blob buffered (e.g. manual recorder was used);
      // kick the same path.
      setAutoUploadPending(true)
    } else {
      toast.success('Video call ended')
    }
  }

  // ----- Recording controls (fallback manual recording) -----
  const handleStartRecording = async () => {
    if (!session) return
    try {
      setError(null)
      const updated = await startConsultationRecordingFlow({
        startBrowserCapture: () => recorder.startRecording(),
        markRecordingStarted: () =>
          consultationApi.startRecording(session.id, undefined, scribeOrigin()),
        rollbackBrowserCapture: async () => {
          recorder.cancelRecording()
        },
      })
      setSession(updated)
    } catch (err: unknown) {
      // A microphone problem is shown by recorder.error; anything else here.
      if (!recorder.error) showError(err)
    }
  }

  handleStartRecordingRef.current = handleStartRecording
  handleStartVideoCallRef.current = handleStartVideoCall
  handleCallEndedRef.current = handleCallEnded

  /**
   * F7: a recording nobody stopped.
   *
   * Gated off while a Jitsi call is live. There the patient only reaches the
   * microphone as speaker bleed, so a provider on headphones produces none at
   * all and an ordinary consultation reads as silence; participant presence is
   * the honest signal, and CTO-35 already watches it. F7 owns in-person and
   * audio-only, CTO-35 owns video.
   */
  const silence = useSilentRecordingPrompt({
    stream: recorder.stream,
    active: recorder.isRecording && !videoActive,
    onAutoEnd: () => {
      const after = Math.round(DEFAULT_SILENCE_MS / 1000)
      if (session) {
        void consultationApi.recordingAutoEnded(session.id, after).catch(() => undefined)
      }
      toast.info('Nobody was speaking, so the recording ended and is being written up')
      handleCallEndedRef.current()
    },
  })

  // A new caption line is independent evidence that someone spoke, and costs
  // nothing. Only ever used as a positive signal, never its absence.
  // Depends on the caption count and on `note` alone. `silence` itself is a
  // fresh object every render, and this page re-renders once a second while
  // recording, so depending on it would mark activity every second and the
  // room would never fall silent at all.
  const captionCount = live.lines.length
  const noteSpeech = silence.note
  useEffect(() => {
    if (captionCount > 0) noteSpeech()
  }, [captionCount, noteSpeech])

  const handleStopRecording = async () => {
    if (!session) return
    try {
      setError(null)
      recorder.stopRecording()
      await consultationApi.stopRecording(session.id)
      setSession((prev) => (prev ? { ...prev, status: 'ENDED', recordingStatus: 'STOPPED' } : prev))
    } catch (err: unknown) {
      showError(err)
    }
  }

  // The provider ends the call from our controls (Jitsi's own hang-up
  // button reaches handleCallEnded through onCallEnded).
  const handleEndVideoCall = () => handleCallEnded()

  // ----- Upload + Transcribe (manual recording) -----
  const handleUploadAndTranscribe = async () => {
    if (recorder.audioBlob) await uploadAndTranscribe(recorder.audioBlob)
  }

  // ----- Demo: a synthetic conversation, when the server allows it -----
  const handleSimulate = async () => {
    if (!session) return
    try {
      setSimulating(true)
      setError(null)
      const existing = await getVisitByAppointment(appointmentId)
      const visit =
        existing?.visitRecord ??
        (await createVisitRecord(appointmentId, { patientId: session.patientId }))
      const started = await aiScribeApi.startSession(visit.id)
      const simulated = await aiScribeApi.simulateSession(started.id)
      setDemoSessionId(started.id)
      scribe.setSession({ ...started, ...simulated })
      toast.success('Demo conversation loaded (synthetic)')
    } catch (err: unknown) {
      showError(err)
    } finally {
      setSimulating(false)
    }
  }

  // ----- Render -----

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="animate-spin h-8 w-8 border-4 border-blue-600 border-t-transparent rounded-full" />
      </div>
    )
  }

  if (error && !session && error.code === 'onboarding_incomplete') {
    // F1: the patient's onboarding form (with their recording consent) comes
    // first. Send it or fill it in with them; the room then opens by itself.
    return (
      <PageContainer>
        <OnboardingGateCard appointmentId={appointmentId} onCompleted={initSession} />
      </PageContainer>
    )
  }

  if (error && !session) {
    // F3.2: this used to be a red box headed "Error" with the raw string and
    // one Go Back button, a dead end. Three of the four ways to land here are
    // ordinary, explainable situations, not faults: the appointment is another
    // clinician's, its consultation day has passed, or the signed-in account is
    // not a clinician at all. Each gets a plain heading and a way onward to the
    // visit itself.
    //
    // Matched on the explicit code only. Deliberately NOT on status 404 or on
    // the message text: appointmentController throws a code-less 404 reading
    // "Provider profile not found" for an unrelated situation, and sniffing
    // messages is how this block ends up with four overlapping conditions.
    const isAnotherClinician = error.code === 'forbidden'
    const isClosedWindow = error.code === 'consultation_window_closed'
    // An owner or platform admin with no Provider row of their own. They get
    // here because authorize lets SUPER_ADMIN past any role check.
    const isNoProviderProfile = error.code === 'no_provider_profile'
    const expected = isAnotherClinician || isClosedWindow || isNoProviderProfile
    const heading = isAnotherClinician
      ? error.providerName
        ? `This appointment is ${error.providerName}'s`
        : 'This appointment is another clinician’s'
      : isClosedWindow
        ? 'This consultation has closed'
        : isNoProviderProfile
          ? 'This account does not treat patients'
          : 'Error'

    return (
      <PageContainer>
        <AppCard
          className={`mx-auto max-w-2xl ${expected ? 'border-slate-200' : 'border-red-200'}`}
        >
          <AppCardContent className={`p-8 text-center ${expected ? '' : 'bg-red-50/50'}`}>
            <h2
              className={`mb-2 text-lg font-semibold ${expected ? 'text-slate-900' : 'text-red-800'}`}
            >
              {heading}
            </h2>
            <p className={`mb-6 ${expected ? 'text-slate-600' : 'text-red-700'}`}>
              {error.message}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <AppButton variant="outline" asChild>
                <Link href={`/dashboard/provider/appointments/${appointmentId}`}>
                  View visit details
                </Link>
              </AppButton>
              <AppButton variant={expected ? 'outline' : 'danger'} onClick={() => router.back()}>
                Go back
              </AppButton>
            </div>
          </AppCardContent>
        </AppCard>
      </PageContainer>
    )
  }

  if (!session) return null

  const hasVideoRoom = videoActive && videoRoom
  // CTO-31: an in-person visit records audio only; no video controls.
  const inPerson = session.appointment?.mode === 'IN_PERSON'

  // One state for the recording control, so it is never just hidden.
  const recordingState: RecordingControlState = recorder.isRecording
    ? 'recording'
    : uploading
      ? 'uploading'
      : transcribing
        ? 'transcribing'
        : recorder.audioBlob && session.recordingStatus !== 'STORED'
          ? 'recorded'
          : session.recordingStatus === 'STORED' || session.aiScribeSessionId
            ? 'done'
            : 'idle'
  const recordingBlockedReason =
    session.consentStatus === 'DECLINED'
      ? 'The patient declined AI recording. Document this visit manually.'
      : session.consentStatus !== 'GRANTED'
        ? inPerson
          ? 'Ask the patient for consent, then record it below.'
          : 'Waiting for the patient’s consent. Share the join link; recording unlocks once they accept.'
        : caps && !caps.available
          ? 'The AI scribe is not set up on this server.'
          : session.recordingStatus !== 'NOT_STARTED' && session.recordingStatus !== 'FAILED'
            ? 'This visit’s recording has already finished.'
            : null

  // The note's own state outranks consent here. Consent governs what may be
  // RECORDED, so it is the right thing to show while nothing has been captured
  // -- but once a draft exists, saying "Awaiting consent" beside a finished
  // SOAP note makes the page contradict itself. The demo conversation
  // (POST /ai-scribe/session/:id/simulate) produces exactly that: it writes a
  // DRAFT_GENERATED session and deliberately never touches consentStatus,
  // because consent is a record of something a patient actually did and the
  // demo must not forge one. That a demo draft is synthetic is said where it
  // matters -- the toast on loading it, and the review screen's provenance
  // line -- so this chip's job is to report the note, not consent.
  const overallStatusLabel = videoActive
    ? 'Live call'
    : recorder.isRecording
      ? 'Recording'
      : scribeStatus === 'APPROVED'
        ? 'Approved'
        : scribeStatus === 'DRAFT_GENERATED' || scribeStatus === 'EDITED'
          ? 'Draft ready'
          : scribeStatus === 'TRANSCRIBING' || session.recordingStatus === 'STORED'
            ? 'AI drafting'
            : session.consentStatus === 'PENDING'
              ? 'Awaiting consent'
              : session.consentStatus === 'DECLINED'
                ? 'Consent declined'
                : 'Ready to start'

  return (
    <PageContainer className="space-y-8">
      {/* Hero header: gradient band with back + live status + start video */}
      <div className="relative overflow-clip rounded-3xl border border-[#E5E7EB] bg-gradient-to-br from-[#1E3A5F] via-[#23436B] to-[#0F766E] text-white">
        <div className="relative flex flex-col gap-6 p-8 lg:p-10">
          <div className="flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => router.back()}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/70 transition-colors hover:text-white"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </button>
          </div>

          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <div className="space-y-3">
              <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/80">
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    videoActive || recorder.isRecording
                      ? 'animate-pulse bg-[#14B8A6]'
                      : 'bg-[#14B8A6]'
                  )}
                />
                {overallStatusLabel}
              </div>
              <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Consultation Room</h1>
              <div className="flex flex-wrap items-center gap-3">
                <p className="max-w-xl text-sm leading-relaxed text-white/70 sm:text-base">
                  {session.patient?.name ?? 'Patient'}
                  {session.appointment?.startTime
                    ? ` · ${formatDateTime(session.appointment.startTime)}`
                    : ''}
                </p>
                {/* F6 (H11): the same entitlements badge the appointment page shows. */}
                <EntitlementsBadge entitlements={entitlements} onDark />
              </div>
            </div>

            {/* Status strip */}
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/15 bg-white/10 p-3">
              {[
                { label: 'Consent', value: session.consentStatus },
                { label: 'Recording', value: session.recordingStatus },
                ...(scribeStatus ? [{ label: 'Scribe', value: scribeStatus }] : []),
              ].map((s) => (
                <div
                  key={s.label}
                  className="flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-[11px] font-semibold text-white/85"
                >
                  <span className="uppercase tracking-[0.14em] text-white/55">{s.label}</span>
                  <span className="text-white">{statusLabel(s.value)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Video + recording: both always visible, side by side (WS2) */}
      <ConsultControls
        video={
          inPerson
            ? undefined
            : {
                active: videoActive,
                loading: videoLoading,
                onStart: () => void handleStartVideoCall(),
                onEnd: handleEndVideoCall,
              }
        }
        recording={{
          state: recordingState,
          duration: recorder.duration,
          blockedReason: recordingBlockedReason,
          onStart: () => void handleStartRecording(),
          onStop: () => void handleStopRecording(),
          onUpload: () => void handleUploadAndTranscribe(),
        }}
      />

      {/* F7: asks before ending a recording nobody is talking into. Below the
          sticky controls in normal flow, so it never covers Stop recording. */}
      <div className="mb-6">
        <SilentRecordingPrompt
          secondsLeft={silence.secondsLeft}
          onKeep={silence.keepRecording}
          onEnd={silence.endNow}
        />
      </div>

      {/* Error banner */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 flex items-start gap-3 mb-6">
          <span className="text-red-500 text-lg">⚠</span>
          <div>
            <p className="text-sm text-red-800">{error.message}</p>
            <button
              onClick={() => setError(null)}
              className="text-xs text-red-500 hover:text-red-700 underline mt-1"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Recorder error */}
      {recorder.error && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 mb-6">
          <p className="text-sm text-amber-800">{recorder.error}</p>
        </div>
      )}

      {/* Main Layout: Video + Scribe side-by-side when video is active */}
      <div
        className={`grid gap-8 ${hasVideoRoom ? 'grid-cols-1 xl:grid-cols-5' : 'grid-cols-1 lg:grid-cols-3'}`}
      >
        {/* Left Column: Video + Recording Controls */}
        <div className={hasVideoRoom ? 'xl:col-span-3 space-y-6' : 'lg:col-span-2 space-y-6'}>
          {/* Jitsi Video Call: active while call is live */}
          {hasVideoRoom && (
            <JitsiVideoCall
              roomName={videoRoom.roomName}
              domain={videoRoom.domain}
              jwt={videoRoom.jwt}
              userName={session?.provider ? `Dr. ${session.provider.lastName}` : 'Provider'}
              onRetry={() => void handleStartVideoCall()}
              onMeetingStarted={handleMeetingStarted}
              onCallEnded={handleCallEnded}
              // CTO-35: alone and silent, the call ends itself (audited).
              onAutoEnd={() => {
                toast.info('Everyone left, so the call ended')
                void consultationApi.videoAutoEnded(session.id).catch(() => undefined)
              }}
              height="clamp(320px, 60vh, 640px)"
              className="w-full"
            />
          )}
          {/* Captions sit below the call, never over its toolbar. */}
          {hasVideoRoom && caps?.liveTranscription !== false && (
            <LiveTranscriptPanel
              variant="strip"
              lines={live.lines}
              active={live.active}
              delayed={live.delayed}
              error={live.error}
              stats={live.stats}
            />
          )}

          {/* Post-call processing state: replaces video area while transcribing */}
          {!videoActive && videoRoom && (uploading || transcribing) && (
            <AppCard className="overflow-hidden border border-amber-200 bg-gradient-to-br from-amber-50 to-white shadow-none">
              <AppCardContent className="flex flex-col items-center gap-4 py-12 text-center">
                <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-amber-100">
                  <div className="absolute inset-0 rounded-full bg-amber-200 opacity-50" />
                  <Sparkles className="h-7 w-7 text-amber-600" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-amber-900">
                    {uploading ? 'Uploading recording…' : 'AI Scribe is processing'}
                  </h3>
                  <p className="mt-1 text-sm text-amber-700/80">
                    {uploading
                      ? 'Sending audio to the server'
                      : 'Transcribing and generating your SOAP note draft. Usually under a minute'}
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs text-amber-600">
                  <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-amber-400 border-t-transparent" />
                  <span>{uploading ? 'Uploading…' : 'Transcribing…'}</span>
                </div>
              </AppCardContent>
            </AppCard>
          )}

          {/* In person (CTO-30/31): the patient is in the room; record their spoken consent. */}
          {session.consentStatus === 'PENDING' && inPerson && (
            <AppCard
              className="overflow-hidden border border-amber-200 bg-gradient-to-br from-amber-50 to-white shadow-none"
              data-testid="in-person-consent"
            >
              <AppCardContent className="flex flex-col gap-4 p-6 sm:flex-row sm:items-center sm:p-8">
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                  <Lock className="h-5 w-5" />
                </span>
                <div className="flex-1 space-y-1">
                  <h3 className="text-base font-bold text-amber-900">Ask for consent to record</h3>
                  <p className="text-sm leading-relaxed text-amber-800/80">
                    &quot;I use an AI scribe to take notes. Is it OK if I record our
                    conversation?&quot; Record their answer; recording then starts.
                  </p>
                </div>
                <AppButton
                  onClick={() => void handleAttestConsent()}
                  className="shrink-0 rounded-full"
                >
                  The patient agreed
                </AppButton>
              </AppCardContent>
            </AppCard>
          )}

          {/* Consent Notice: only shown when patient hasn't opted in at booking */}
          {session.consentStatus === 'PENDING' && !inPerson && (
            <AppCard className="overflow-hidden border border-amber-200 bg-gradient-to-br from-amber-50 to-white shadow-none">
              <AppCardContent className="p-6 sm:p-8">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                    <Lock className="h-5 w-5" />
                  </span>
                  <div className="flex-1 space-y-2">
                    <h3 className="text-base font-bold text-amber-900">
                      Waiting for patient consent
                    </h3>
                    <p className="text-sm leading-relaxed text-amber-800/80">
                      Recording cannot start until the patient grants consent. Share the join link
                      below. Once they open it and accept, you&apos;re clear to record.
                    </p>
                    {session.joinToken && (
                      <div className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-white p-3 sm:flex-row sm:items-center">
                        <code className="flex-1 truncate text-xs text-slate-700">
                          {typeof window !== 'undefined'
                            ? `${window.location.origin}/consultation/${session.joinToken}`
                            : ''}
                        </code>
                        <AppButton
                          size="sm"
                          variant="outline"
                          className="shrink-0 rounded-full border-amber-300 text-amber-800 hover:bg-amber-50"
                          onClick={() => {
                            const link = `${window.location.origin}/consultation/${session.joinToken}`
                            navigator.clipboard.writeText(link)
                            toast.success('Join link copied')
                          }}
                        >
                          <Copy className="mr-1.5 h-3.5 w-3.5" />
                          Copy
                        </AppButton>
                      </div>
                    )}
                  </div>
                </div>
              </AppCardContent>
            </AppCard>
          )}

          {/* Consent declined: no recording for this visit */}
          {session.consentStatus === 'DECLINED' && (
            <AppCard className="overflow-hidden border border-rose-200 bg-gradient-to-br from-rose-50 to-white shadow-none">
              <AppCardContent className="p-6 sm:p-8">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-rose-100 text-rose-700">
                    <ShieldX className="h-5 w-5" />
                  </span>
                  <div className="flex-1 space-y-3">
                    <div>
                      <h3 className="text-base font-bold text-rose-900">
                        The patient declined AI recording
                      </h3>
                      <p className="mt-1 text-sm leading-relaxed text-rose-800/80">
                        This consultation will not be recorded or sent to the AI. Document the visit
                        manually.
                      </p>
                    </div>
                    <AppButton
                      onClick={() => setManualNoteOpen(true)}
                      variant="outline"
                      className="rounded-full"
                    >
                      <PencilLine className="mr-2 h-4 w-4" />
                      Write note manually
                    </AppButton>
                  </div>
                </div>
              </AppCardContent>
            </AppCard>
          )}

          {/* AI Scribe: mission control */}
          <AppCard className="overflow-hidden border border-[#E5E7EB] shadow-none">
            <AppCardHeader className="flex flex-row items-center justify-between border-b border-[#E5E7EB] bg-gradient-to-r from-white via-[#F8FAFC] to-[#F0FDFA] py-5">
              <div className="flex items-center gap-3">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#0D9488] to-[#14B8A6] text-white shadow-sm">
                  <Sparkles className="h-4 w-4" />
                </span>
                <div>
                  <AppCardTitle className="text-base font-bold">AI Scribe</AppCardTitle>
                  <p className="text-xs font-medium text-slate-500">
                    {recorder.isRecording
                      ? 'Recording in progress'
                      : uploading
                        ? 'Uploading audio…'
                        : transcribing
                          ? 'Transcribing…'
                          : recorder.audioBlob
                            ? 'Ready to transcribe'
                            : caps && !caps.available
                              ? 'Not set up on this server'
                              : // Same reason as overallStatusLabel: a session
                                // that already has a draft is not waiting on
                                // consent to record, it is done recording.
                                scribeStatus === 'APPROVED' ||
                                  scribeStatus === 'DRAFT_GENERATED' ||
                                  scribeStatus === 'EDITED'
                                ? 'Draft already captured'
                                : session.consentStatus === 'GRANTED'
                                  ? 'Ready to record'
                                  : session.consentStatus === 'DECLINED'
                                    ? 'Consent declined'
                                    : 'Consent required'}
                  </p>
                </div>
              </div>
              {recorder.isRecording && (
                <div className="inline-flex items-center gap-2 rounded-full bg-red-500/10 px-3 py-1.5 text-red-700 ring-1 ring-red-500/20">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-60" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-500" />
                  </span>
                  <span className="font-mono text-sm font-bold tabular-nums">
                    {formatDuration(recorder.duration)}
                  </span>
                </div>
              )}
            </AppCardHeader>
            <AppCardContent className="space-y-4 p-6">
              <p className="text-xs leading-relaxed text-slate-500">
                Joining the video call starts recording automatically once the patient has
                consented, and leaving it sends the audio to the AI Scribe. Use the controls above
                to record or stop at any time.
              </p>

              {caps && !caps.available && (
                <p className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  The AI scribe is not set up on this server, so the call cannot be transcribed.
                  Document the visit manually.
                </p>
              )}

              {/* Secondary row: demo simulator + recording metadata */}
              <div className="flex flex-wrap items-center gap-3">
                {caps?.demoEnabled &&
                  !scribeSessionId &&
                  !recorder.isRecording &&
                  !uploading &&
                  !transcribing && (
                    <AppButton
                      onClick={handleSimulate}
                      disabled={simulating}
                      variant="outline"
                      size="sm"
                      className="rounded-full border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                    >
                      <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                      {simulating ? 'Loading demo…' : 'Demo: simulate conversation'}
                    </AppButton>
                  )}
                {recorder.audioBlob && !recorder.isRecording && (
                  <p className="text-xs text-slate-500">
                    Recording complete ·{' '}
                    <span className="font-semibold text-slate-700">
                      {formatDuration(recorder.duration)}
                    </span>{' '}
                    · {(recorder.audioBlob.size / (1024 * 1024)).toFixed(1)} MB
                  </p>
                )}
              </div>
            </AppCardContent>
          </AppCard>

          {/* Manual documentation fallback: opens the new modal rather than routing to a dead list page */}
          {session.status === 'FAILED' && !scribe.session && (
            <AppCard className="overflow-hidden border border-amber-200 bg-gradient-to-br from-amber-50 to-white shadow-none">
              <AppCardContent className="p-6 sm:p-8">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
                    <AlertTriangle className="h-5 w-5" />
                  </span>
                  <div className="flex-1 space-y-3">
                    <div>
                      <h3 className="text-base font-bold text-amber-900">
                        Transcription didn&apos;t finish
                      </h3>
                      <p className="mt-1 text-sm leading-relaxed text-amber-800/80">
                        No problem: you can still document the visit by typing the SOAP fields
                        directly. It&apos;s the same record, just no transcript attached.
                      </p>
                    </div>
                    <AppButton
                      onClick={() => setManualNoteOpen(true)}
                      className="rounded-full bg-gradient-to-r from-amber-600 to-amber-500 text-white shadow-md shadow-amber-500/30 hover:from-amber-700 hover:to-amber-600"
                    >
                      <PencilLine className="mr-2 h-4 w-4" />
                      Document manually
                    </AppButton>
                  </div>
                </div>
              </AppCardContent>
            </AppCard>
          )}
        </div>

        {/* Right Rail */}
        <div className={hasVideoRoom ? 'xl:col-span-2 space-y-6' : 'space-y-6'}>
          {caps?.liveTranscription !== false && session.consentStatus !== 'DECLINED' && (
            <LiveTranscriptPanel
              lines={live.lines}
              active={live.active}
              delayed={live.delayed}
              error={live.error}
              stats={live.stats}
            />
          )}
          {/* F1: the patient's onboarding answers and this visit's intake form */}
          <IntakeFormsSection
            responses={patientForms}
            appointmentId={appointmentId}
            isLoading={patientFormsLoading}
          />
          {/* Patient context */}
          <AppCard className="overflow-hidden border border-[#E5E7EB] shadow-none">
            <AppCardHeader className="border-b border-[#E5E7EB] bg-gradient-to-r from-white to-[#F8FAFC] py-4">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#F0FDFA] text-[#0D9488]">
                  <Activity className="h-4 w-4" />
                </span>
                <AppCardTitle className="text-[11px] font-bold uppercase tracking-[0.18em] text-slate-600">
                  Patient Context
                </AppCardTitle>
              </div>
            </AppCardHeader>
            <AppCardContent className="space-y-3 p-5">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
                  Patient
                </label>
                <p className="mt-0.5 text-sm font-semibold text-slate-900">
                  {session.patient?.name ?? 'Unknown'}
                </p>
                {contactLabel(session.patient?.email) && (
                  <p className="text-xs text-slate-500">{contactLabel(session.patient?.email)}</p>
                )}
              </div>
              {session.provider && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
                    Provider
                  </label>
                  <p className="mt-0.5 text-sm text-slate-800">
                    Dr. {session.provider.firstName} {session.provider.lastName}
                  </p>
                </div>
              )}
              {session.appointment && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
                    Scheduled
                  </label>
                  <p className="mt-0.5 text-sm text-slate-800">
                    {formatDateTime(session.appointment.startTime)}
                  </p>
                </div>
              )}

              <div className="space-y-1.5 border-t border-slate-100 pt-4">
                <label className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">
                  Session state
                </label>
                {[
                  { key: 'consult', label: 'Consultation', value: session.status },
                  { key: 'record', label: 'Recording', value: session.recordingStatus },
                  { key: 'consent', label: 'Consent', value: session.consentStatus },
                  ...(videoActive ? [{ key: 'video', label: 'Video call', value: 'LIVE' }] : []),
                  ...(session.transcriptStatus && session.transcriptStatus !== 'NOT_STARTED'
                    ? [{ key: 'transcript', label: 'Transcript', value: session.transcriptStatus }]
                    : []),
                  ...(scribeStatus
                    ? [{ key: 'scribe', label: 'AI Scribe', value: scribeStatus }]
                    : []),
                ].map((row) => (
                  <div key={row.key} className="flex items-center justify-between">
                    <span className="text-xs text-slate-600">{row.label}</span>
                    <span
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider',
                        statusColor(row.value)
                      )}
                    >
                      {statusLabel(row.value)}
                    </span>
                  </div>
                ))}
              </div>
            </AppCardContent>
          </AppCard>
          {/* Patient join link */}
          {session.joinToken && (
            <AppCard className="relative overflow-hidden border-none bg-gradient-to-br from-[#1E3A5F] via-[#23436B] to-[#0F766E] text-white shadow-card">
              <AppCardContent className="relative space-y-3 p-5">
                <div className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-white/80">
                  <Video className="h-3 w-3" />
                  Patient join link
                </div>
                <p className="text-xs leading-relaxed text-white/70">
                  Send this to the patient. It opens their side of the consultation with no login
                  required.
                </p>
                <div className="rounded-xl border border-white/15 bg-white/10 p-3">
                  <code className="block break-all text-[11px] text-white/90 selection:bg-white/30">
                    {typeof window !== 'undefined'
                      ? `${window.location.origin}/consultation/${session.joinToken}`
                      : ''}
                  </code>
                </div>
                <AppButton
                  size="sm"
                  className="w-full rounded-full bg-white font-semibold text-[#1E3A5F] hover:bg-white/90"
                  onClick={() => {
                    const link = `${window.location.origin}/consultation/${session.joinToken}`
                    navigator.clipboard.writeText(link)
                    toast.success('Link copied to clipboard')
                  }}
                >
                  <Copy className="mr-1.5 h-3.5 w-3.5" />
                  Copy join link
                </AppButton>
              </AppCardContent>
            </AppCard>
          )}
        </div>
      </div>

      {/* Everything after the recording: the shared review core (F2.1) */}
      {scribeSessionId && (
        <ScribeWorkspace scribe={scribe} onManual={() => setManualNoteOpen(true)} />
      )}

      {/* Manual documentation modal: same as the appointment-detail page's */}
      <ManualNoteModal
        open={manualNoteOpen}
        onOpenChange={setManualNoteOpen}
        appointmentId={appointmentId}
        patientId={session.patient?.id ?? ''}
      />
    </PageContainer>
  )
}
