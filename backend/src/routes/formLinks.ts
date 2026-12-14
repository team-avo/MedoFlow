/**
 * F1: the patient opens a form link from their text or e-mail.
 *
 * Two steps are public, and both are listed in docs/PUBLIC_ROUTE_SCOPING.md:
 *  - preview: what the page needs to show the right step (clinic name, visit
 *    time, kind, whether the account still has to be set up). No answers, no
 *    questions. Rate-limited like the other public look-ups.
 *  - activate: a staff-made patient sets up their account, once (rule 3:
 *    account creation). Rate-limited like sign-in.
 *
 * Reading and answering the form need the patient signed in as the link's own
 * patient; anyone else gets 404. The token travels in the body, never the URL.
 */
import { Router } from 'express'
import { Role } from '@prisma/client'
import { protect, authorize, withPublicScope } from '../middleware/auth'
import { authRateLimit, publicLookupRateLimit } from '../middleware/rateLimit'
import { validateRequest } from '../middleware/validateRequest'
import { asyncHandler } from '../utils/asyncHandler'
import { successResponse } from '../utils/apiResponse'
import { requestMeta } from '../services/auditService'
import * as formRequestService from '../services/formRequestService'
import {
  formLinkActivateSchema,
  formLinkSubmitSchema,
  formLinkTokenSchema,
  type FormAnswers,
} from '../validation/clinicalRecordsSchemas'

const router = Router()

router.post(
  '/preview',
  withPublicScope('form_link.preview'),
  publicLookupRateLimit,
  validateRequest({ body: formLinkTokenSchema }),
  asyncHandler(async (req, res) => {
    const { token } = req.body as { token: string }
    const preview = await formRequestService.previewFormLink(token)
    successResponse(res, 200, 'Form link', preview)
  })
)

router.post(
  '/activate',
  withPublicScope('form_link.activate'),
  authRateLimit,
  validateRequest({ body: formLinkActivateSchema }),
  asyncHandler(async (req, res) => {
    const { token, email, password } = req.body as {
      token: string
      email?: string
      password: string
    }
    const result = await formRequestService.activateAccountFromLink(
      token,
      { email, password },
      requestMeta(req)
    )
    successResponse(res, 200, 'Your account is ready. Signing you in.', result)
  })
)

router.post(
  '/open',
  protect,
  authorize(Role.PATIENT),
  validateRequest({ body: formLinkTokenSchema }),
  asyncHandler(async (req, res) => {
    const { token } = req.body as { token: string }
    const form = await formRequestService.openFormLink(token, req.user!.id, requestMeta(req))
    successResponse(res, 200, 'Form', form)
  })
)

router.post(
  '/submit',
  protect,
  authorize(Role.PATIENT),
  validateRequest({ body: formLinkSubmitSchema }),
  asyncHandler(async (req, res) => {
    const { token, responses } = req.body as { token: string; responses: FormAnswers }
    const result = await formRequestService.submitFormLink(token, req.user!.id, responses)
    successResponse(res, 201, 'Thank you. Your answers have been sent to the clinic.', result)
  })
)

export default router
