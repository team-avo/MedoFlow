import { Router } from 'express'
import { Role } from '@prisma/client'
import { protect, authorize, requireClinicScope } from '../middleware/auth'
import { validateRequest } from '../middleware/validateRequest'
import * as followUpController from '../controllers/followUpController'
import {
  followUpIdParamSchema,
  followUpSessionParamSchema,
  followUpSlotSchema,
  followUpSlotsQuerySchema,
} from '../validation/followUpSchemas'

// F2: the follow-up the scribe heard, on the provider's review screen.
// Patients never reach these; the patient's own cancel/rebook link is public
// and token-scoped, and lives elsewhere.
const router = Router()

router.use(protect, requireClinicScope, authorize(Role.PROVIDER))

router.get(
  '/sessions/:sessionId/proposal',
  validateRequest({ params: followUpSessionParamSchema }),
  followUpController.getProposal
)
router.get(
  '/proposals/:id/slots',
  validateRequest({ params: followUpIdParamSchema, query: followUpSlotsQuerySchema }),
  followUpController.getSlots
)
router.put(
  '/proposals/:id/slot',
  validateRequest({ params: followUpIdParamSchema, body: followUpSlotSchema }),
  followUpController.changeSlot
)
router.delete(
  '/proposals/:id',
  validateRequest({ params: followUpIdParamSchema }),
  followUpController.dismiss
)

export default router
