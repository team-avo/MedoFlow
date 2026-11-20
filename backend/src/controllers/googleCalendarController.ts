/**
 * CTO-37. The redirect URI is derived server-side, so no handler accepts one
 * from the browser any more, and the OAuth state is verified in the service
 * (signed and expiring) rather than by decoding unsigned base64 here.
 */
import type { Request, Response, NextFunction } from 'express'
import * as googleCalendarService from '../services/googleCalendarService'
import { successResponse } from '../utils/apiResponse'
import { asyncHandler } from '../utils/asyncHandler'
import { requestMeta } from '../services/auditService'
import type { ApiError } from '../types/errors'

const requireClinic = (req: Request): string => {
  const clinicId = req.clinicId
  if (!clinicId) {
    const err = new Error('Clinic ID is required') as ApiError
    err.statusCode = 400
    throw err
  }
  return clinicId
}

const actorOf = (req: Request) => requestMeta(req)

export const getAuthUrl = asyncHandler(
  (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = requireClinic(req)
    const result = googleCalendarService.getAuthUrl(req.user!.id, clinicId)
    successResponse(res, 200, 'Google auth URL generated', result)
    return Promise.resolve()
  }
)

export const connect = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = requireClinic(req)
    const { code, state } = req.body as { code?: string; state?: string }
    if (!code) {
      const err = new Error('code is required') as ApiError
      err.statusCode = 400
      err.code = 'validation_error'
      throw err
    }
    const connection = await googleCalendarService.connect(
      req.user!.id,
      clinicId,
      code,
      state,
      actorOf(req)
    )
    successResponse(res, 200, 'Google Calendar connected', { connection })
  }
)

export const status = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = requireClinic(req)
    const status = await googleCalendarService.getStatus(req.user!.id, clinicId)
    successResponse(res, 200, 'Google Calendar connection status', { status })
  }
)

export const disconnect = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = requireClinic(req)
    const result = await googleCalendarService.disconnectGoogleCalendar(
      req.user!.id,
      clinicId,
      actorOf(req)
    )
    successResponse(res, 200, 'Google Calendar disconnected', result)
  }
)

/** Pull this doctor's busy windows now, instead of waiting for the sweep. */
export const refreshBusy = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = requireClinic(req)
    const result = await googleCalendarService.refreshMyBusy(req.user!.id, clinicId)
    successResponse(res, 200, 'Busy windows refreshed', result)
  }
)
