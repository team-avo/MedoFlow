import { Router } from 'express'
import { protect } from '../middleware/auth'
import { requireClinic } from '../middleware/requireClinic'
import * as patientController from '../controllers/patientController'
import { authorize, authorizeRolesOrPermission } from '../middleware/auth'
import { validateRequest } from '../middleware/validateRequest'
import { clinicPatientCreateSchema } from '../validation/module2Schemas'
import { Role } from '@prisma/client'

const router = Router()

router.use(protect)
router.use(requireClinic)

router.get(
  '/',
  authorizeRolesOrPermission([Role.FRONT_DESK, Role.PROVIDER], 'patients.view'),
  patientController.listClinicPatients
)

// CTO-24: add a walk-in or phone patient at the desk (no password needed).
router.post(
  '/',
  authorizeRolesOrPermission([Role.FRONT_DESK], 'patients.create'),
  validateRequest(clinicPatientCreateSchema),
  patientController.createClinicPatient
)

router.get('/packages', authorize(Role.PATIENT), patientController.getMyPackages)
router.get('/entitlements', authorize(Role.PATIENT), patientController.getMyEntitlements)
router.get(
  '/:patientId/entitlements',
  authorize(Role.FRONT_DESK, Role.SUPER_ADMIN, Role.PROVIDER),
  patientController.getPatientEntitlements
)

/**
 * F12: the patient summary modal.
 *
 * PROVIDER and SUPER_ADMIN are let as far as the handler, which then checks
 * that the caller actually has a provider row in this clinic: an owner is a
 * SUPER_ADMIN who also has one (that is how onboarding sets them up), and the
 * decision was clinicians and the owner. Front desk is refused, in the route
 * and again in the service.
 */
router.get(
  '/:patientId/collective-summary',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  patientController.getCollectiveSummary
)

export default router
