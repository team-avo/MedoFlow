/**
 * F2: the patient opens the cancel / rebook link from their SMS or e-mail.
 *
 * They must be signed in as the appointment's own patient; anyone else gets
 * 404. The link is a shortcut to the self-service controls they already have,
 * never a way round signing in.
 */
import { Router } from 'express'
import { z } from 'zod'
import { AppointmentLinkKind, Role } from '@prisma/client'
import { protect, authorize } from '../middleware/auth'
import { validateRequest } from '../middleware/validateRequest'
import { asyncHandler } from '../utils/asyncHandler'
import { successResponse } from '../utils/apiResponse'
import { openAppointmentLink } from '../services/followUpLinkService'

const router = Router()

router.post(
  '/open',
  protect,
  authorize(Role.PATIENT),
  validateRequest({
    body: z.object({
      token: z.string().trim().min(1).max(128),
      // F11: which link this is. The page says what it was sent for, and a
      // token minted for the other purpose is refused as not valid.
      kind: z.nativeEnum(AppointmentLinkKind).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { token, kind } = req.body as { token: string; kind?: AppointmentLinkKind }
    const result = await openAppointmentLink(token, req.user!.id, kind)
    successResponse(res, 200, 'Appointment link', result)
  })
)

export default router
