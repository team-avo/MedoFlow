/**
 * Availability management for a clinic's own staff. Every handler here is
 * reached through routes/providers.ts, which is authenticated end to end.
 *
 * There used to be a `getProviderAvailability` serving open slots to anyone:
 * it was mounted before `protect`, read across tenants under
 * `withTenantBypass`, and never called `assertClinicLive`, so a caller
 * holding a provider id could read the schedule of a clinic still in review,
 * which is exactly what the gate on /public/availability exists to prevent.
 * Nothing called it. Reading slots publicly is GET /public/availability, and
 * staff read them through GET /appointments/availability.
 */
import type { Request, Response, NextFunction } from 'express'
import * as availabilityService from '../services/availabilityService'
import { successResponse } from '../utils/apiResponse'
import { asyncHandler } from '../utils/asyncHandler'
import type { ApiError } from '../types/errors'

export const previewAvailabilityUpdate = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const providerId = req.params.id as string
    const { weekday, startTime, endTime } = req.body as {
      weekday?: number | string
      startTime?: string
      endTime?: string
    }
    if (weekday === undefined || startTime === undefined || endTime === undefined) {
      const err = new Error('weekday, startTime and endTime are required') as ApiError
      err.statusCode = 400
      throw err
    }
    const result = await availabilityService.previewAvailabilityUpdate({
      providerId,
      weekday: Number(weekday),
      newStartTime: String(startTime),
      newEndTime: String(endTime),
    })
    successResponse(res, 200, 'Availability impact preview', result)
  }
)

export const createAvailability = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const providerId = req.params.id as string
    const clinicId = req.user!.clinicId!
    if (!clinicId) {
      const err = new Error('Clinic ID is required') as ApiError
      err.statusCode = 400
      throw err
    }
    const availability = await availabilityService.createAvailability(
      {
        ...(req.body as Omit<availabilityService.CreateAvailabilityData, 'providerId'>),
        providerId,
      },
      clinicId,
      req.user!.id
    )
    successResponse(res, 201, 'Availability created', { availability })
  }
)

export const updateAvailability = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.availabilityId as string
    const clinicId = req.user!.clinicId!
    if (!clinicId) {
      const err = new Error('Clinic ID is required') as ApiError
      err.statusCode = 400
      throw err
    }
    const { force, ...data } = req.body as {
      force?: boolean
      weekday?: number
      startTime?: string
      endTime?: string
    }
    const result = await availabilityService.updateAvailability(id, data, clinicId, req.user!.id, {
      force: Boolean(force),
    })
    if ('requiresConfirmation' in result && result.requiresConfirmation) {
      successResponse(res, 200, 'Confirmation required', {
        requiresConfirmation: true,
        affectedCount: result.affectedCount,
        affectedAppointmentIds: result.affectedAppointmentIds,
      })
      return
    }
    successResponse(res, 200, 'Availability updated', { availability: result })
  }
)

export const createUnavailability = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const providerId = req.params.id as string
    const clinicId = req.user!.clinicId!
    if (!clinicId) {
      const err = new Error('Clinic ID is required') as ApiError
      err.statusCode = 400
      throw err
    }
    const unavailability = await availabilityService.createUnavailability(
      {
        ...(req.body as Omit<availabilityService.CreateUnavailabilityData, 'providerId'>),
        providerId,
      },
      clinicId,
      req.user!.id
    )
    successResponse(res, 201, 'Unavailability created', { unavailability })
  }
)
