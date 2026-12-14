import type { Request, Response, NextFunction } from 'express'
import { Router } from 'express'
import * as formController from '../controllers/formController'
import { protect, authorize } from '../middleware/auth'
import { requireClinic } from '../middleware/requireClinic'
import { Role } from '@prisma/client'
import { validateRequest } from '../middleware/validateRequest'
import {
  formTemplateCreateSchema,
  formTemplateUpdateSchema,
  formResponseSubmitSchema,
  idParamsSchema,
  patientIdParamsSchema,
  appointmentIdParamsSchema,
  clinicIdQuerySchema,
  myIntakeUpdateSchema,
  onboardingStaffSubmitSchema,
} from '../validation/clinicalRecordsSchemas'

const router = Router()

router.use(protect)

const setClinicFromUser = (req: Request, _res: Response, next: NextFunction): void => {
  req.clinicId = req.user?.clinicId ?? null
  next()
}

router.post(
  '/templates',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  validateRequest({ body: formTemplateCreateSchema }),
  formController.createTemplate
)

// CTO-21: add the default patient intake form (idempotent).
router.post(
  '/templates/default',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  formController.addDefaultTemplate
)

router.get(
  '/templates',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  formController.listTemplates
)

router.put(
  '/templates/:id',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  validateRequest({ params: idParamsSchema, body: formTemplateUpdateSchema }),
  formController.updateTemplate
)

router.delete(
  '/templates/:id',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  validateRequest({ params: idParamsSchema }),
  formController.disableTemplate
)

router.get(
  '/templates/for-appointment/:appointmentId',
  authorize(Role.PATIENT),
  formController.getTemplatesForAppointment
)

router.post(
  '/respond',
  authorize(Role.PATIENT),
  validateRequest({ body: formResponseSubmitSchema }),
  formController.submitResponse
)

router.get(
  '/patient/:patientId',
  authorize(Role.PROVIDER, Role.PATIENT, Role.SUPER_ADMIN, Role.FRONT_DESK),
  setClinicFromUser,
  validateRequest({ params: patientIdParamsSchema }),
  formController.getResponsesByPatient
)

// ── F1: onboarding and per-doctor intake ───────────────────────────────────

/** Who may see the room's onboarding card, fill it in with the patient, or send it. */
const ONBOARDING_STAFF = [Role.PROVIDER, Role.FRONT_DESK, Role.SUPER_ADMIN] as const

// A doctor's own intake form. SUPER_ADMIN too, for an owner who also sees patients.
router.get(
  '/my-intake',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  requireClinic,
  formController.getMyIntake
)
router.put(
  '/my-intake',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  requireClinic,
  validateRequest({ body: myIntakeUpdateSchema }),
  formController.updateMyIntake
)

router.post(
  '/templates/onboarding/default',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK),
  requireClinic,
  formController.addDefaultOnboarding
)

router.get(
  '/onboarding/me',
  authorize(Role.PATIENT),
  validateRequest({ query: clinicIdQuerySchema }),
  formController.getMyOnboarding
)

router.get(
  '/onboarding/appointment/:appointmentId',
  authorize(...ONBOARDING_STAFF),
  requireClinic,
  validateRequest({ params: appointmentIdParamsSchema }),
  formController.getOnboardingForAppointment
)

router.post(
  '/onboarding/patient/:patientId',
  authorize(...ONBOARDING_STAFF),
  requireClinic,
  validateRequest({ params: patientIdParamsSchema, body: onboardingStaffSubmitSchema }),
  formController.submitOnboardingForPatient
)

router.post(
  '/onboarding/patient/:patientId/send',
  authorize(...ONBOARDING_STAFF),
  requireClinic,
  validateRequest({ params: patientIdParamsSchema }),
  formController.sendOnboardingToPatient
)

export default router
