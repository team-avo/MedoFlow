import type { Request, Response, NextFunction } from 'express'
import * as packageUsageService from '../services/packageUsageService'
import * as membershipService from '../services/membershipService'
import prisma from '../config/prisma'
import { successResponse } from '../utils/apiResponse'
import { asyncHandler } from '../utils/asyncHandler'
import * as clinicPatientService from '../services/clinicPatientService'
import * as patientSummaryService from '../services/patientSummaryService'
import { logRead } from '../services/auditService'

export const getMyPackages = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId!
    const patientId = req.user!.id
    const packages = await packageUsageService.getAvailablePatientPackages(clinicId, patientId)
    successResponse(res, 200, 'Patient packages retrieved', { packages })
  }
)

export const listClinicPatients = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId!
    const memberships = await prisma.patientClinicMembership.findMany({
      where: {
        clinicId,
        isActive: true,
      },
      include: {
        patient: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
      orderBy: {
        patient: {
          name: 'asc',
        },
      },
    })
    const patients = memberships.map((membership) => membership.patient)
    successResponse(res, 200, 'Patients retrieved', { patients })
  }
)

export const getMyEntitlements = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId!
    const patientId = req.user!.id
    const entitlements = await membershipService.getPatientEntitlementSummary(clinicId, patientId)
    successResponse(res, 200, 'Patient entitlements retrieved', { entitlements })
  }
)

export const getPatientEntitlements = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId!
    const patientId = req.params.patientId as string
    const entitlements = await membershipService.getPatientEntitlementSummary(clinicId, patientId)
    successResponse(res, 200, 'Patient entitlements retrieved', { entitlements })
  }
)

/** CTO-24: staff add a patient for a walk-in or phone booking. */
export const createClinicPatient = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const result = await clinicPatientService.createClinicPatient(
      req.clinicId!,
      req.body as clinicPatientService.CreateClinicPatientInput,
      req.user!.id
    )
    successResponse(res, result.created ? 201 : 200, 'Patient ready', result)
  }
)

/**
 * GET /patients/:patientId/collective-summary (F12)
 *
 * The stored AI summary of this patient's history, the visits it was built
 * from, and every appointment the clinic has for them so the modal can label
 * each one.
 *
 * Reading it is reading a patient's whole clinical history at once, so every
 * visit record behind it is audited individually, exactly as the scribe's
 * longitudinal endpoint does. This never generates: a read must not spend a
 * model call, and opening the modal twice must show the same text.
 */
export const getCollectiveSummary = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId!
    const patientId = req.params.patientId as string
    await patientSummaryService.assertMayReadSummary(req.user!.id, clinicId)

    const view = await patientSummaryService.getSummaryView(patientId, clinicId)
    for (const visitRecordId of view.readVisitRecordIds) {
      await logRead(req, { entityType: 'VisitRecord', entityId: visitRecordId, clinicId })
    }
    await logRead(req, {
      entityType: 'PatientCollectiveSummary',
      entityId: patientId,
      clinicId,
    })

    const { readVisitRecordIds: _audited, ...payload } = view
    successResponse(res, 200, 'Patient summary retrieved', payload)
  }
)
