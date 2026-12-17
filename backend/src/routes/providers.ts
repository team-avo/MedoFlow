import { Router } from 'express'
import { z } from 'zod'
import * as providerController from '../controllers/providerController'
import * as availabilityController from '../controllers/availabilityController'
import * as providerProfileService from '../services/providerProfileService'
import { protect, authorize, authorizeRolesOrPermission } from '../middleware/auth'
import { requireClinic } from '../middleware/requireClinic'
import { validateRequest } from '../middleware/validateRequest'
import { asyncHandler } from '../utils/asyncHandler'
import { successResponse } from '../utils/apiResponse'
import { Role } from '@prisma/client'
import {
  availabilityCreateSchema,
  availabilityDeleteSchema,
  availabilityPreviewSchema,
  availabilityUpdateSchema,
  providerCreateSchema,
  providerServiceCreateSchema,
  providerServiceUpdateSchema,
  providerUpdateSchema,
  unavailabilityCreateSchema,
  unavailabilityDeleteSchema,
} from '../validation/module1Schemas'

const router = Router()

// Every route here is authenticated. The public, go-live-gated way to read
// open slots is GET /public/availability; there is deliberately no
// unauthenticated provider-slots route (see availabilityController).
router.use(protect)
router.use(requireClinic)

// Provider self-service profile (must come before /:id catchalls)
const profileUpdateSchema = {
  body: z.object({
    bio: z.string().max(2000).nullable().optional(),
    headshotUrl: z.string().max(5_000_000).nullable().optional(),
    signatureUrl: z.string().max(5_000_000).nullable().optional(),
    licenseNumber: z.string().max(100).nullable().optional(),
    languages: z.array(z.string().min(1).max(50)).max(20).optional(),
    phone: z.string().max(50).nullable().optional(),
    scribeTemplateId: z.string().nullable().optional(),
    scribeTone: z.enum(['CONCISE', 'DETAILED']).optional(),
    scribeIncludeCoding: z.boolean().optional(),
  }),
}

router.get(
  '/me/profile',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const profile = await providerProfileService.getMyProfile(req.user!.id)
    successResponse(res, 200, 'Profile', profile)
  })
)

router.put(
  '/me/profile',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  validateRequest(profileUpdateSchema),
  asyncHandler(async (req, res) => {
    const profile = await providerProfileService.updateMyProfile(
      req.user!.id,
      req.body as providerProfileService.ProviderProfileUpdate
    )
    successResponse(res, 200, 'Profile updated', profile)
  })
)

// ── F16, F19: the signed-in clinician's own provider row ───────────────────
// The admin routes further down take a provider id in the path; these take
// none. The provider is resolved from the signed-in user, so a doctor cannot
// reach a colleague's hours by changing an id -- there is no id to change.
// `req.params.id` is filled in here because every handler below is shared
// with the admin routes, which is also what keeps the two from drifting.
//
// It must run BEFORE validateRequest, which reassigns req.params from its own
// schema: with the order reversed, every save 400s on a missing id.
const resolveMyProvider = asyncHandler(async (req, _res, next) => {
  req.params.id = await providerProfileService.requireMyProviderId(req.user!.id)
  next()
})

// A clinician reads and sets their own rates here. The admin route that takes
// a provider id in the URL stays SUPER_ADMIN only: "a provider may edit their
// own prices" must not become an ownership check bolted onto that route,
// because authorize() short-circuits for SUPER_ADMIN and PLATFORM_ADMIN and a
// second middleware would be skipped for them.
//
// Deliberately no POST or DELETE: which services a clinician offers is the
// clinic's call. F19 grants price editing only.
router.get(
  '/me/services',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  resolveMyProvider,
  providerController.listServices
)

router.put(
  '/me/services/:serviceId',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  resolveMyProvider,
  validateRequest(providerServiceUpdateSchema),
  providerController.updateService
)

router.get(
  '/me/scribe-templates',
  authorize(Role.PROVIDER, Role.SUPER_ADMIN),
  asyncHandler(async (req, res) => {
    const templates = await providerProfileService.listAvailableTemplates(req.user!.id)
    successResponse(res, 200, 'Templates', { items: templates })
  })
)

// SUPER_ADMIN is here as well as PROVIDER because an owner who sees patients
// is a SUPER_ADMIN with a provider row (ownerProviderService), and these are
// their own hours. `requireMyProviderId` 404s for an owner who is not a
// clinician, which is the correct answer: they have no hours to set.
const selfAvailability = [authorize(Role.PROVIDER, Role.SUPER_ADMIN), resolveMyProvider] as const

router.get('/me/availability', ...selfAvailability, availabilityController.listAvailability)
router.post(
  '/me/availability',
  ...selfAvailability,
  validateRequest(availabilityCreateSchema),
  availabilityController.createAvailability
)
router.put(
  '/me/availability/:availabilityId',
  ...selfAvailability,
  validateRequest(availabilityUpdateSchema),
  availabilityController.updateAvailability
)
router.delete(
  '/me/availability/:availabilityId',
  ...selfAvailability,
  validateRequest(availabilityDeleteSchema),
  availabilityController.deleteAvailability
)
router.get('/me/unavailability', ...selfAvailability, availabilityController.listUnavailability)
router.post(
  '/me/unavailability',
  ...selfAvailability,
  validateRequest(unavailabilityCreateSchema),
  availabilityController.createUnavailability
)
router.delete(
  '/me/unavailability/:unavailabilityId',
  ...selfAvailability,
  validateRequest(unavailabilityDeleteSchema),
  availabilityController.deleteUnavailability
)

router.post(
  '/',
  authorize(Role.SUPER_ADMIN),
  validateRequest(providerCreateSchema),
  providerController.create
)
router.get(
  '/',
  // CTO-24: custom roles that book appointments need the provider list.
  authorizeRolesOrPermission([Role.FRONT_DESK, Role.PROVIDER], 'appointments.create'),
  providerController.list
)
router.get(
  '/:id/services',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK, Role.PROVIDER),
  providerController.listServices
)
router.post(
  '/:id/services',
  authorize(Role.SUPER_ADMIN),
  validateRequest(providerServiceCreateSchema),
  providerController.addService
)
router.put(
  '/:id/services/:serviceId',
  authorize(Role.SUPER_ADMIN),
  validateRequest(providerServiceUpdateSchema),
  providerController.updateService
)
router.delete(
  '/:id/services/:serviceId',
  authorize(Role.SUPER_ADMIN),
  providerController.removeService
)
router.get(
  '/:id',
  authorize(Role.SUPER_ADMIN, Role.FRONT_DESK, Role.PROVIDER),
  providerController.getById
)
// F16: these four carried no validateRequest at all, so a weekday of 11 or a
// startTime of "25:99" reached the database; the controllers only checked
// that the three keys were present.
const staffAvailability = authorize(Role.SUPER_ADMIN, Role.FRONT_DESK)

router.get('/:id/availability', staffAvailability, availabilityController.listAvailability)
router.post(
  '/:id/availability/preview',
  staffAvailability,
  validateRequest(availabilityPreviewSchema),
  availabilityController.previewAvailabilityUpdate
)
router.post(
  '/:id/availability',
  staffAvailability,
  validateRequest(availabilityCreateSchema),
  availabilityController.createAvailability
)
router.put(
  '/:id/availability/:availabilityId',
  staffAvailability,
  validateRequest(availabilityUpdateSchema),
  availabilityController.updateAvailability
)
router.delete(
  '/:id/availability/:availabilityId',
  staffAvailability,
  validateRequest(availabilityDeleteSchema),
  availabilityController.deleteAvailability
)
router.get('/:id/unavailability', staffAvailability, availabilityController.listUnavailability)
router.post(
  '/:id/unavailability',
  staffAvailability,
  validateRequest(unavailabilityCreateSchema),
  availabilityController.createUnavailability
)
router.delete(
  '/:id/unavailability/:unavailabilityId',
  staffAvailability,
  validateRequest(unavailabilityDeleteSchema),
  availabilityController.deleteUnavailability
)
router.put(
  '/:id',
  authorize(Role.SUPER_ADMIN),
  validateRequest(providerUpdateSchema),
  providerController.update
)
router.delete('/:id', authorize(Role.SUPER_ADMIN), providerController.remove)

export default router
