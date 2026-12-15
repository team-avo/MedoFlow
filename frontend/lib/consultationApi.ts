import api from './api'
import type { LiveSegmentResult, LiveSpeaker, LiveTurn } from '@/hooks/useLiveTranscription'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ConsultationStatus =
  | 'NOT_STARTED'
  | 'READY'
  | 'LIVE'
  | 'RECORDING'
  | 'ENDED'
  | 'PROCESSING'
  | 'TRANSCRIPT_READY'
  | 'FAILED'

export type RecordingStatus =
  | 'NOT_STARTED'
  | 'RECORDING'
  | 'STOPPED'
  | 'UPLOADING'
  | 'STORED'
  | 'FAILED'

export type ConsentStatus = 'PENDING' | 'GRANTED' | 'DECLINED'

export interface ConsultationSession {
  id: string
  clinicId: string
  appointmentId: string
  providerId: string
  patientId: string
  status: ConsultationStatus
  recordingStatus: RecordingStatus
  consentStatus: ConsentStatus
  consentGrantedAt: string | null
  joinToken: string
  recordingUrl: string | null
  transcriptText: string | null
  transcriptStatus: string
  aiScribeSessionId: string | null
  meetingRoomUrl: string | null
  meetingRoomName: string | null
  startedAt: string | null
  endedAt: string | null
  errorMessage: string | null
  createdAt: string
  updatedAt: string
  appointment?: {
    id: string
    startTime: string
    endTime: string
    status?: string
    meetLink?: string | null
    /** CTO-31: in person (audio only) or a video visit. */
    mode?: 'IN_PERSON' | 'VIRTUAL'
  }
  provider?: {
    id: string
    firstName: string
    lastName: string
  }
  patient?: {
    id: string
    name: string
    email?: string
  }
  aiScribeSession?: {
    id: string
    status: string
    transcript: string | null
    aiDraft: unknown
    patientSummary: unknown
    patientSummaryPublished: boolean
    errorMessage: string | null
  }
}

export interface TranscriptResult {
  sessionId: string
  transcriptStatus: string
  transcript: string | null
  aiScribeStatus: string | null
  aiDraft: unknown
  timeline: unknown
  errorMessage: string | null
}

export interface ConvertResult {
  aiScribeSessionId: string
  aiScribeStatus: string
}

// ---------------------------------------------------------------------------
// API calls
// ---------------------------------------------------------------------------

type ApiRes<T> = { success: boolean; data: T }

/** POST /appointments/:id/consultation/start */
export const startConsultation = async (
  appointmentId: string,
  clinicId?: string
): Promise<ConsultationSession> => {
  const body = clinicId ? { clinicId } : {}
  const { data } = await api.post<ApiRes<{ session: ConsultationSession }>>(
    `/appointments/${appointmentId}/consultation/start`,
    body
  )
  return data.data.session
}

/** GET /consultations/:id */
export const getSession = async (sessionId: string): Promise<ConsultationSession> => {
  const { data } = await api.get<ApiRes<{ session: ConsultationSession }>>(
    `/consultations/${sessionId}`
  )
  return data.data.session
}

/** GET /consultations/join/:token */
export const joinByToken = async (token: string): Promise<ConsultationSession> => {
  const { data } = await api.get<ApiRes<{ session: ConsultationSession }>>(
    `/consultations/join/${token}`
  )
  return data.data.session
}

/** GET /consultations/appointment/:appointmentId */
export const getByAppointment = async (
  appointmentId: string
): Promise<ConsultationSession | null> => {
  try {
    const { data } = await api.get<ApiRes<{ session: ConsultationSession }>>(
      `/consultations/appointment/${appointmentId}`
    )
    return data.data.session
  } catch {
    return null
  }
}

/** POST /consultations/:id/consent */
export const grantConsent = async (sessionId: string): Promise<ConsultationSession> => {
  const { data } = await api.post<ApiRes<{ session: ConsultationSession }>>(
    `/consultations/${sessionId}/consent`
  )
  return data.data.session
}

/** POST /consultations/:id/consent/attest: the provider records the patient's spoken consent (in person). */
export const attestConsent = async (sessionId: string): Promise<ConsultationSession> => {
  const { data } = await api.post<ApiRes<{ session: ConsultationSession }>>(
    `/consultations/${sessionId}/consent/attest`
  )
  return data.data.session
}

/** POST /consultations/:id/video/auto-ended (CTO-35): audited, ids only. */
export const videoAutoEnded = async (sessionId: string): Promise<void> => {
  await api.post(`/consultations/${sessionId}/video/auto-ended`)
}

/**
 * POST /consultations/:id/recording/auto-ended (F7): a silent recording ended
 * itself. Audited with ids and the silence window only.
 */
export const recordingAutoEnded = async (
  sessionId: string,
  afterSeconds: number
): Promise<void> => {
  await api.post(`/consultations/${sessionId}/recording/auto-ended`, { afterSeconds })
}

/** POST /consultations/:id/recording/start */
export const startRecording = async (
  sessionId: string,
  clinicId?: string,
  /** CTO-30/39: where the scribe was started from (usage analytics only). */
  source?: string
): Promise<ConsultationSession> => {
  const body = { ...(clinicId ? { clinicId } : {}), ...(source ? { source } : {}) }
  const { data } = await api.post<ApiRes<{ session: ConsultationSession }>>(
    `/consultations/${sessionId}/recording/start`,
    body
  )
  return data.data.session
}

/** POST /consultations/:id/recording/stop */
export const stopRecording = async (
  sessionId: string,
  clinicId?: string
): Promise<ConsultationSession> => {
  const body = clinicId ? { clinicId } : {}
  const { data } = await api.post<ApiRes<{ session: ConsultationSession }>>(
    `/consultations/${sessionId}/recording/stop`,
    body
  )
  return data.data.session
}

/** POST /consultations/:id/recording/upload */
export const uploadRecording = async (
  sessionId: string,
  file: Blob,
  clinicId?: string
): Promise<ConsultationSession> => {
  const formData = new FormData()
  formData.append('audio', file, 'recording.webm')
  if (clinicId) formData.append('clinicId', clinicId)
  const { data } = await api.post<ApiRes<{ session: ConsultationSession }>>(
    `/consultations/${sessionId}/recording/upload`,
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } }
  )
  return data.data.session
}

/** A speaker label we are willing to show; anything else is treated as unknown. */
const SPEAKERS = new Set<LiveSpeaker>(['PROVIDER', 'PATIENT'])

/**
 * Normalises the server's turns at the boundary, once, so no unvalidated model
 * output reaches the DOM: an unrecognised speaker becomes "unknown" rather
 * than being rendered, and empty turns are dropped.
 */
function normalizeTurns(raw: unknown): LiveTurn[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const turns: LiveTurn[] = []
  for (const item of raw) {
    const text = String((item as { text?: unknown })?.text ?? '').trim()
    if (!text) continue
    const speaker = (item as { speaker?: unknown })?.speaker
    turns.push({
      speaker:
        typeof speaker === 'string' && SPEAKERS.has(speaker as LiveSpeaker)
          ? (speaker as LiveSpeaker)
          : null,
      text,
    })
  }
  return turns.length > 0 ? turns : undefined
}

/**
 * POST /consultations/:id/live-transcript: one live-caption segment while
 * recording (WS2). The text is a preview; nothing is stored server-side.
 *
 * CTO-41: `turns` splits the text by speaker where the speech-to-text provider
 * supports it. It is optional, so a server without it (or Whisper, which
 * cannot diarize) simply yields an unlabelled caption as before.
 */
export const liveTranscript = async (
  sessionId: string,
  segment: Blob,
  seq: number
): Promise<LiveSegmentResult> => {
  const formData = new FormData()
  formData.append('segment', String(seq))
  formData.append('audio', segment, 'segment.webm')
  const { data } = await api.post<
    ApiRes<{
      text: string
      segment: number
      turns?: Array<{ speaker?: string | null; text?: string }>
    }>
  >(`/consultations/${sessionId}/live-transcript`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  const turns = normalizeTurns(data.data.turns)
  return { text: data.data.text, ...(turns ? { turns } : {}) }
}

/** POST /consultations/:id/transcribe */
export const startTranscription = async (
  sessionId: string,
  clinicId?: string
): Promise<{ session: ConsultationSession; aiScribeSessionId: string }> => {
  const body = clinicId ? { clinicId } : {}
  const { data } = await api.post<
    ApiRes<{ session: ConsultationSession; aiScribeSessionId: string }>
  >(`/consultations/${sessionId}/transcribe`, body)
  return data.data
}

/** GET /consultations/:id/transcript */
export const getTranscript = async (
  sessionId: string,
  clinicId?: string
): Promise<TranscriptResult> => {
  const params = clinicId ? `?clinicId=${clinicId}` : ''
  const { data } = await api.get<ApiRes<TranscriptResult>>(
    `/consultations/${sessionId}/transcript${params}`
  )
  return data.data
}

// ---------------------------------------------------------------------------
// Jitsi (JaaS / 8x8.vc) Video Room
// ---------------------------------------------------------------------------

export interface VideoRoomResult {
  /** "8x8.vc" when JaaS is configured, "meet.jit.si" otherwise */
  domain: string
  roomUrl: string
  roomName: string
  /** Signed JWT from the backend, empty string when JaaS is not configured */
  jwt: string
  jaasEnabled: boolean
}

/** POST /consultations/:id/video-room: Create (or reuse) the 8x8 JaaS call room */
export const createVideoRoom = async (
  sessionId: string,
  clinicId?: string
): Promise<VideoRoomResult> => {
  const body = clinicId ? { clinicId } : {}
  const { data } = await api.post<ApiRes<VideoRoomResult>>(
    `/consultations/${sessionId}/video-room`,
    body
  )
  return data.data
}

/** GET /consultations/:id/video-token: Get meeting token (authenticated) */
export const getVideoToken = async (sessionId: string): Promise<VideoRoomResult> => {
  const { data } = await api.get<ApiRes<VideoRoomResult>>(`/consultations/${sessionId}/video-token`)
  return data.data
}

/** GET /consultations/join/:token/video-token: Get meeting token via join token (for patients) */
export const getVideoTokenByJoinToken = async (joinToken: string): Promise<VideoRoomResult> => {
  const { data } = await api.get<ApiRes<VideoRoomResult>>(
    `/consultations/join/${joinToken}/video-token`
  )
  return data.data
}

/** POST /consultations/:id/convert-to-template */
export const convertToTemplate = async (
  sessionId: string,
  clinicId?: string
): Promise<ConvertResult> => {
  const body = clinicId ? { clinicId } : {}
  const { data } = await api.post<ApiRes<ConvertResult>>(
    `/consultations/${sessionId}/convert-to-template`,
    body
  )
  return data.data
}

/**
 * The next session state, keeping the related records the room already has
 * when a response leaves them out (e.g. consent or recording calls return
 * the bare row). Without this, a visit loses `appointment.mode` and an
 * in-person room would switch to video.
 */
export function withSessionContext(
  prev: ConsultationSession | null,
  next: ConsultationSession | null
): ConsultationSession | null {
  if (!next || !prev || prev.id !== next.id) return next
  return {
    ...next,
    appointment: next.appointment ? { ...prev.appointment, ...next.appointment } : prev.appointment,
    provider: next.provider ?? prev.provider,
    patient: next.patient ?? prev.patient,
  }
}
