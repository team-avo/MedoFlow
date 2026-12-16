/**
 * The signed-in user's own notifications (CTO-30): the bell and the Command
 * Center "starting soon" card, and from F11 the patient's own list in the
 * portal. Users only ever see and mark their own.
 *
 * No requireClinic: a patient's clinic is not on their user row, it is their
 * memberships, and clinicScope() already resolves both. Staff behaviour is
 * unchanged, because the route only ever passed req.user.clinicId on.
 */
import { Router } from 'express'
import { z } from 'zod'
import { protect } from '../middleware/auth'
import { validateRequest } from '../middleware/validateRequest'
import { asyncHandler } from '../utils/asyncHandler'
import { successResponse } from '../utils/apiResponse'
import * as providerReminderService from '../services/providerReminderService'

const router = Router()
router.use(protect)

router.get(
  '/',
  validateRequest({ query: z.object({ limit: z.coerce.number().int().min(1).optional() }) }),
  asyncHandler(async (req, res) => {
    const { limit } = req.query as unknown as { limit?: number }
    const data = await providerReminderService.listMyNotifications(req.user!.id, limit)
    successResponse(res, 200, 'Notifications', data)
  })
)

router.post(
  '/read-all',
  asyncHandler(async (req, res) => {
    const updated = await providerReminderService.markRead(req.user!.id)
    successResponse(res, 200, 'Marked read', { updated })
  })
)

router.post(
  '/:id/read',
  asyncHandler(async (req, res) => {
    const updated = await providerReminderService.markRead(req.user!.id, String(req.params['id']))
    successResponse(res, 200, 'Marked read', { updated })
  })
)

export default router
