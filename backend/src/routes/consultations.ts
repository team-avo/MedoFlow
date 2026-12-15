import { Router } from 'express'
import * as consultationController from '../controllers/consultationController'
import { protect, authorize, optionalProtect } from '../middleware/auth'
import { audioUpload, liveSegmentUpload } from '../config/audioUpload'
import { liveTranscriptRateLimit } from '../middleware/rateLimit'
import { requireClinic } from '../middleware/requireClinic'
import { Role } from '@prisma/client'

const router = Router()

// --- Public routes (optional auth) ---
router.get('/join/:token', optionalProtect, consultationController.joinByToken)

// Public: get video token using the join token (for patients who may not be fully authenticated)
router.get(
  '/join/:token/video-token',
  optionalProtect,
  consultationController.getVideoTokenByJoinToken
)

// --- All below require authentication ---
router.use(protect)

// --- Start consultation from appointment (provider only, needs clinic) ---
router.get(
  '/appointment/:appointmentId',
  authorize(Role.PROVIDER, Role.PATIENT),
  consultationController.getByAppointment
)

// --- Patient consent ---
router.post('/:id/consent', authorize(Role.PATIENT), consultationController.grantConsent)

router.post('/:id/consent/decline', authorize(Role.PATIENT), consultationController.declineConsent)

// In person (CTO-30/31): the provider records the patient's spoken consent.
router.post(
  '/:id/consent/attest',
  authorize(Role.PROVIDER),
  requireClinic,
  consultationController.attestConsent
)

// --- Provider recording controls ---
router.post(
  '/:id/recording/start',
  requireClinic,
  authorize(Role.PROVIDER),
  consultationController.startRecording
)

router.post(
  '/:id/recording/stop',
  requireClinic,
  authorize(Role.PROVIDER),
  consultationController.stopRecording
)

router.post(
  '/:id/recording/upload',
  requireClinic,
  authorize(Role.PROVIDER),
  audioUpload.single('audio'),
  consultationController.uploadRecording
)

// --- Live captions while recording (WS2): nothing is stored ---
router.post(
  '/:id/live-transcript',
  requireClinic,
  authorize(Role.PROVIDER),
  liveTranscriptRateLimit,
  liveSegmentUpload.single('audio'),
  consultationController.liveTranscript
)

// --- Transcription ---
router.post(
  '/:id/transcribe',
  requireClinic,
  authorize(Role.PROVIDER),
  consultationController.startTranscription
)

router.get(
  '/:id/transcript',
  requireClinic,
  authorize(Role.PROVIDER),
  consultationController.getTranscript
)

// --- Convert to template ---
router.post(
  '/:id/convert-to-template',
  requireClinic,
  authorize(Role.PROVIDER),
  consultationController.convertToTemplate
)

// --- Video call room (8x8 JaaS) ---
router.post(
  '/:id/video-room',
  requireClinic,
  authorize(Role.PROVIDER),
  consultationController.createVideoRoom
)

router.get(
  '/:id/video-token',
  authorize(Role.PROVIDER, Role.PATIENT),
  consultationController.getVideoToken
)

// --- Get session by ID (provider or patient) ---
// CTO-35: an idle call ended itself (audited, ids only).
router.post(
  '/:id/video/auto-ended',
  authorize(Role.PROVIDER, Role.PATIENT),
  consultationController.videoAutoEnded
)

// F7: a silent recording ended itself (audited, ids and the reason only).
// Provider only: only a provider's browser records.
router.post(
  '/:id/recording/auto-ended',
  authorize(Role.PROVIDER),
  consultationController.recordingAutoEnded
)

router.get('/:id', authorize(Role.PROVIDER, Role.PATIENT), consultationController.getSession)

export default router

// Separate router for appointment-scoped start
export const appointmentConsultationRouter = Router()
appointmentConsultationRouter.use(protect)
appointmentConsultationRouter.use(requireClinic)

appointmentConsultationRouter.post(
  '/:id/consultation/start',
  authorize(Role.PROVIDER),
  consultationController.startSession
)
