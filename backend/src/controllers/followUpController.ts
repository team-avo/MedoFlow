/**
 * F2: the follow-up line on the scribe review screen.
 *
 * Provider-only, and scoped to the doctor who owns the session: another
 * clinician's proposal is reported as simply absent, as its Rx sibling does.
 */
import type { Request, Response, NextFunction } from 'express'
import * as followUpProposalService from '../services/followUpProposalService'
import * as visitService from '../services/visitService'
import { successResponse } from '../utils/apiResponse'
import { asyncHandler } from '../utils/asyncHandler'
import type { ApiError } from '../types/errors'

const providerScope = async (req: Request): Promise<{ providerId: string; clinicId: string }> => {
  const provider = await visitService.getProviderByUserId(req.user!.id)
  const clinicId = req.user!.clinicId
  if (!provider || !clinicId) {
    const err = new Error('Provider profile not found') as ApiError
    err.statusCode = 404
    err.code = 'not_found'
    throw err
  }
  return { providerId: provider.id, clinicId }
}

/** GET /follow-ups/sessions/:sessionId/proposal */
export const getProposal = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { providerId, clinicId } = await providerScope(req)
    const proposal = await followUpProposalService.getProposalForSession(
      req.params.sessionId as string,
      providerId,
      clinicId
    )
    successResponse(res, 200, 'Follow-up retrieved', { proposal })
  }
)

/** GET /follow-ups/proposals/:id/slots?date=YYYY-MM-DD: times to move it to. */
export const getSlots = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { providerId, clinicId } = await providerScope(req)
    const slots = await followUpProposalService.openSlotsForProposal(
      req.params.id as string,
      providerId,
      clinicId,
      (req.query as { date: string }).date
    )
    successResponse(res, 200, 'Slots retrieved', { slots })
  }
)

/** PUT /follow-ups/proposals/:id/slot: move the held slot to another time. */
export const changeSlot = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { providerId, clinicId } = await providerScope(req)
    const body = req.body as { startTime: string; endTime: string }
    const proposal = await followUpProposalService.changeProposalSlot(
      req.params.id as string,
      providerId,
      clinicId,
      req.user!.id,
      { startTime: new Date(body.startTime), endTime: new Date(body.endTime) }
    )
    successResponse(res, 200, 'Follow-up moved', { proposal })
  }
)

/** DELETE /follow-ups/proposals/:id: the doctor removed the line. */
export const dismiss = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const { providerId, clinicId } = await providerScope(req)
    const dismissed = await followUpProposalService.discardProposal(
      req.params.id as string,
      clinicId,
      req.user!.id,
      providerId
    )
    if (!dismissed) {
      const err = new Error('Follow-up proposal not found') as ApiError
      err.statusCode = 404
      err.code = 'not_found'
      throw err
    }
    successResponse(res, 200, 'Follow-up removed', { dismissed: true })
  }
)
