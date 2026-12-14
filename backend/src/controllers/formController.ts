import type { Request, Response, NextFunction } from 'express'
import type { Prisma } from '@prisma/client'
import * as formService from '../services/formService'
import * as formRequestService from '../services/formRequestService'
import { requestMeta } from '../services/auditService'
import prisma from '../config/prisma'
import { successResponse } from '../utils/apiResponse'
import { asyncHandler } from '../utils/asyncHandler'
import { getClinicWhere } from '../middleware/clinicScope'
import type { ApiError } from '../types/errors'
import { assertAnswersMatchTemplate, type FormAnswers } from '../validation/clinicalRecordsSchemas'

export const createTemplate = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.user!.clinicId!
    const template = await formService.createTemplate(
      req.body as formService.CreateTemplateData,
      clinicId,
      req.user!.id
    )
    successResponse(res, 201, 'Form template created', { template })
  }
)

export const listTemplates = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const where = getClinicWhere(req)
    const templates = await formService.listTemplates(where)
    successResponse(res, 200, 'Templates retrieved', { templates })
  }
)

export const updateTemplate = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const where = getClinicWhere(req)
    const template = await formService.updateTemplate(
      id,
      req.body as Partial<formService.CreateTemplateData>,
      where,
      req.user!.id
    )
    successResponse(res, 200, 'Template updated', { template })
  }
)

export const disableTemplate = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const where = getClinicWhere(req)
    if (Object.keys(where).length === 0) {
      const err = new Error('Clinic scope required') as ApiError
      err.statusCode = 400
      throw err
    }
    await formService.disableTemplate(id, where, req.user!.id)
    successResponse(res, 200, 'Template disabled')
  }
)

export const submitResponse = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    // Shape validated by formResponseSubmitSchema (B3.3).
    const { templateId, appointmentId, patientId, responses } = req.body as {
      templateId: string
      appointmentId?: string | null
      patientId?: string
      responses: FormAnswers
    }
    const resolvedPatientId = req.user!.id
    if (patientId && patientId !== resolvedPatientId) {
      const err = new Error('Patients can only submit for themselves') as ApiError
      err.statusCode = 403
      throw err
    }
    const template = await formService.getTemplateById(templateId, {})
    if (!template) {
      const err = new Error('Form template not found') as ApiError
      err.statusCode = 404
      throw err
    }
    // Answers must satisfy the template's own field definitions.
    assertAnswersMatchTemplate(template.fields, responses)
    const response = await formService.submitResponse({
      clinicId: template.clinicId,
      templateId,
      patientId: resolvedPatientId,
      appointmentId: appointmentId || undefined,
      responses: responses as Prisma.InputJsonValue,
      performedById: req.user!.id,
    })
    successResponse(res, 201, 'Response submitted', { response })
  }
)

export const getTemplatesForAppointment = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const appointmentId = req.params.appointmentId as string
    if (req.user!.role !== 'PATIENT') {
      const err = new Error('Only patients can fetch templates for appointment') as ApiError
      err.statusCode = 403
      throw err
    }
    const templates = await formService.getTemplatesForAppointment(appointmentId, req.user!.id)
    successResponse(res, 200, 'Templates retrieved', { templates })
  }
)

export const getResponsesByPatient = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const patientId = req.params.patientId as string
    if (req.user!.role === 'PATIENT' && patientId !== req.user!.id) {
      const err = new Error('Patients can only access their own form responses') as ApiError
      err.statusCode = 403
      throw err
    }
    let clinicId = req.clinicId ?? (req.query.clinicId as string | undefined)
    if (req.user!.role === 'PATIENT' && !clinicId) {
      const membership = await formService.getPatientPrimaryClinic(patientId)
      clinicId = membership?.clinicId ?? undefined
    }
    if (!clinicId) {
      const err = new Error(
        'Clinic scope required. Provide clinicId or ensure patient has clinic membership.'
      ) as ApiError
      err.statusCode = 400
      err.code = 'validation_error'
      throw err
    }
    const isStaff =
      req.user!.role === 'SUPER_ADMIN' ||
      req.user!.role === 'FRONT_DESK' ||
      req.user!.role === 'PROVIDER'
    const responses = await formService.getResponsesByPatient(clinicId, patientId, isStaff)
    successResponse(res, 200, 'Responses retrieved', { responses })
  }
)

/** POST /forms/templates/default (CTO-21): the default intake form, once. */
export const addDefaultTemplate = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const result = await formService.ensureDefaultIntakeTemplate(req.clinicId!, req.user!.id)
    successResponse(res, result.created ? 201 : 200, 'Default intake form ready', result)
  }
)

// ── F1: onboarding and per-doctor intake ───────────────────────────────────

const forbidden = (message: string, code: string): ApiError => {
  const err = new Error(message) as ApiError
  err.statusCode = 403
  err.code = code
  return err
}

/** The signed-in user's own provider profile in this clinic. */
const ownProviderId = async (req: Request): Promise<string> => {
  const provider = await prisma.provider.findFirst({
    where: { userId: req.user!.id, clinicId: req.clinicId! },
    select: { id: true },
  })
  if (!provider) {
    throw forbidden(
      'Intake forms belong to a doctor. Your account has no doctor profile in this clinic.',
      'no_provider_profile'
    )
  }
  return provider.id
}

/** GET /forms/my-intake: the doctor's own intake form, made from the default on first use. */
export const getMyIntake = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const template = await formService.ensureProviderIntakeTemplate(
    await ownProviderId(req),
    req.user!.id
  )
  successResponse(res, 200, 'Intake form', { template })
})

/** PUT /forms/my-intake: fields, lead time, and whether it is sent before visits. */
export const updateMyIntake = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const template = await formService.updateProviderIntakeTemplate(
    await ownProviderId(req),
    req.body as formService.MyIntakeUpdate,
    req.user!.id
  )
  successResponse(res, 200, 'Intake form saved', { template })
})

/** POST /forms/templates/onboarding/default: the clinic's onboarding form, once. */
export const addDefaultOnboarding = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const result = await formService.ensureOnboardingTemplate(req.clinicId!, req.user!.id)
    successResponse(res, result.created ? 201 : 200, 'Onboarding form ready', result)
  }
)

/** GET /forms/onboarding/me?clinicId=: the patient's own onboarding form and whether it is done. */
export const getMyOnboarding = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  let clinicId = req.query.clinicId as string | undefined
  if (!clinicId) {
    const membership = await formService.getPatientPrimaryClinic(req.user!.id)
    clinicId = membership?.clinicId
  }
  if (!clinicId) {
    const err = new Error('Clinic scope required') as ApiError
    err.statusCode = 400
    err.code = 'validation_error'
    throw err
  }
  const onboarding = await formService.getMyOnboarding(req.user!.id, clinicId)
  successResponse(res, 200, 'Onboarding form', onboarding)
})

/** GET /forms/onboarding/appointment/:appointmentId: the room's onboarding card. */
export const getOnboardingForAppointment = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const result = await formService.getOnboardingForAppointment({
      appointmentId: req.params.appointmentId as string,
      clinicId: req.clinicId!,
      user: { id: req.user!.id, role: req.user!.role },
    })
    successResponse(res, 200, 'Onboarding status', result)
  }
)

/** POST /forms/onboarding/patient/:patientId: "Fill in now", with the patient. */
export const submitOnboardingForPatient = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const { responses } = req.body as { responses: FormAnswers }
    const response = await formService.submitOnboardingForPatient({
      clinicId: req.clinicId!,
      patientId: req.params.patientId as string,
      responses,
      performedById: req.user!.id,
    })
    successResponse(res, 201, 'Onboarding form saved', {
      response: { id: response.id, createdAt: response.createdAt },
    })
  }
)

/** POST /forms/onboarding/patient/:patientId/send: "Send to patient". */
export const sendOnboardingToPatient = asyncHandler(
  async (req: Request, res: Response): Promise<void> => {
    const result = await formRequestService.sendOnboardingToPatient({
      clinicId: req.clinicId!,
      patientId: req.params.patientId as string,
      performedById: req.user!.id,
      meta: requestMeta(req),
    })
    successResponse(
      res,
      201,
      result.sent ? 'Onboarding form sent' : 'Onboarding link ready',
      result
    )
  }
)
