import type { Request, Response, NextFunction } from 'express'
import { Router } from 'express'
import * as appointmentController from '../controllers/appointmentController'
import * as publicController from '../controllers/publicController'
import { protect, authorize, authorizeRolesOrPermission } from '../middleware/auth'
import { requireClinic } from '../middleware/requireClinic'
import { validateRequest } from '../middleware/validateRequest'
import { paymentReminderRateLimit } from '../middleware/rateLimit'
import { Role } from '@prisma/client'
import {
  appointmentCreateSchema,
  appointmentRecurringSchema,
  appointmentRescheduleSchema,
  appointmentSeriesCancelSchema,
  staffSlotHoldSchema,
} from '../validation/module2Schemas'

const router = Router()

router.use(protect)

const setClinicFromUser = (req: Request, _res: Response, next: NextFunction): void => {
  req.clinicId = req.user?.clinicId ?? null
  next()
}

// CTO-24: anyone with admin access books: the owner (often the doctor), the
// front desk, and custom roles holding `appointments.create`.
router.post(
  '/',
  authorizeRolesOrPermission([Role.PATIENT, Role.FRONT_DESK], 'appointments.create'),
  setClinicFromUser,
  validateRequest(appointmentCreateSchema),
  appointmentController.create
)

// CTO-24: open slots for staff booking from the dashboard (not behind the
// go-live gate, unlike /public/availability).
// F2: PROVIDER joins the list. A doctor proposing a follow-up from the scribe
// screen has to see their own open slots, and got 403 here before.
router.get(
  '/availability',
  authorizeRolesOrPermission([Role.FRONT_DESK, Role.PROVIDER], 'appointments.create'),
  setClinicFromUser,
  publicController.getStaffAvailability
)

// F2: authenticated slot holds. The only hold route was the public one, which
// is behind the go-live gate and takes clinicId from the body, so a doctor
// could not hold a slot for an agreed follow-up at all.
router.post(
  '/slots/hold',
  authorizeRolesOrPermission([Role.FRONT_DESK, Role.PROVIDER], 'appointments.create'),
  setClinicFromUser,
  requireClinic,
  validateRequest(staffSlotHoldSchema),
  appointmentController.createHold
)

router.delete(
  '/slots/hold/:holdId',
  authorizeRolesOrPermission([Role.FRONT_DESK, Role.PROVIDER], 'appointments.create'),
  setClinicFromUser,
  requireClinic,
  appointmentController.releaseHold
)

router.post(
  '/recurring',
  authorize(Role.PATIENT, Role.SUPER_ADMIN, Role.FRONT_DESK),
  setClinicFromUser,
  validateRequest(appointmentRecurringSchema),
  appointmentController.createRecurring
)

// F1.2: staff cancel every upcoming visit of a recurring series in one action.
router.post(
  '/recurring/:seriesId/cancel',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  setClinicFromUser,
  validateRequest(appointmentSeriesCancelSchema),
  appointmentController.cancelSeries
)

// F2: the calendar. One route for every clinic-side role; the controller pins
// a doctor to their own appointments and lets admins, front desk and booking
// staff name a doctor or omit one for the whole clinic.
router.get(
  '/calendar',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN, Role.FRONT_DESK, Role.STAFF),
  setClinicFromUser,
  requireClinic,
  appointmentController.getCalendar
)

router.get('/my', authorize(Role.PATIENT), setClinicFromUser, appointmentController.getMy)

router.get('/provider', authorize(Role.PROVIDER), requireClinic, appointmentController.getProvider)

router.get(
  '/patient/:patientId',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  appointmentController.getByPatient
)

router.get(
  '/clinic',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  appointmentController.getClinic
)

router.get(
  '/:id/timeline',
  authorize(Role.PATIENT, Role.PROVIDER, Role.SUPER_ADMIN, Role.FRONT_DESK),
  setClinicFromUser,
  appointmentController.getTimeline
)

router.get(
  '/:id',
  authorize(Role.PATIENT, Role.PROVIDER, Role.SUPER_ADMIN, Role.FRONT_DESK),
  setClinicFromUser,
  appointmentController.getById
)

router.put(
  '/:id/status',
  authorize(Role.PATIENT, Role.PROVIDER, Role.SUPER_ADMIN, Role.FRONT_DESK),
  setClinicFromUser,
  appointmentController.updateStatus
)

router.post(
  '/:id/cancel',
  authorize(Role.PATIENT, Role.PROVIDER, Role.FRONT_DESK),
  setClinicFromUser,
  appointmentController.cancel
)

router.post(
  '/:id/reschedule',
  authorize(Role.PATIENT, Role.PROVIDER, Role.FRONT_DESK),
  setClinicFromUser,
  validateRequest(appointmentRescheduleSchema),
  appointmentController.reschedule
)

// F11: Remind patient, on a visit that has not been paid for. Patients are
// not on this list: a patient reminding themselves is the pay link they
// already have. Rate limited on the staff member and the appointment together.
router.post(
  '/:id/remind',
  authorize(Role.PROVIDER, Role.FRONT_DESK, Role.SUPER_ADMIN),
  requireClinic,
  paymentReminderRateLimit,
  appointmentController.remindToPay
)

export default router
