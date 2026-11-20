/**
 * CTO-37: a doctor's own Google Calendar connection. Each user connects their
 * own Google account, so these are open to any clinic-scoped role that takes
 * appointments or sets them up; there is no clinic-wide calendar.
 *
 * The Meet import routes (/sync, /events, /events/:id/*) are gone with that
 * surface: video and AI Scribe start from the appointment (CTO-02).
 */
import type { Request, Response, NextFunction } from 'express'
import { Router } from 'express'
import { protect, authorize, requireClinicScope } from '../middleware/auth'
import { validateRequest } from '../middleware/validateRequest'
import { Role } from '@prisma/client'
import * as googleCalendarController from '../controllers/googleCalendarController'
import { googleConnectSchema } from '../validation/googleCalendarSchemas'

const router = Router()

router.use(protect)

// requireClinicScope gives a platform admin a clear "act on behalf of a
// clinic" error; this then puts that clinic on the request.
const setClinicFromUser = (req: Request, _res: Response, next: NextFunction): void => {
  req.clinicId = req.user?.clinicId ?? null
  next()
}

const calendarUser = [
  authorize(Role.PROVIDER, Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinicScope,
  setClinicFromUser,
] as const

router.get('/auth-url', ...calendarUser, googleCalendarController.getAuthUrl)

router.post(
  '/connect',
  ...calendarUser,
  validateRequest(googleConnectSchema),
  googleCalendarController.connect
)

router.get('/status', ...calendarUser, googleCalendarController.status)

router.delete('/disconnect', ...calendarUser, googleCalendarController.disconnect)

router.post('/busy/refresh', ...calendarUser, googleCalendarController.refreshBusy)

export default router
