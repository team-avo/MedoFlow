import type { Request, Response, NextFunction } from 'express'
import prisma from '../config/prisma'
import * as appointmentService from '../services/appointmentService'
import * as paymentLinkService from '../services/paymentLinkService'
import { successResponse } from '../utils/apiResponse'
import { asyncHandler } from '../utils/asyncHandler'
import type { ApiError } from '../types/errors'
import * as clinicVerification from '../services/clinicVerification'
import { hasPermission } from '../config/permissions'
import { BookingSource } from '@prisma/client'
import type { AppointmentStatus } from '@prisma/client'

type CreateAppointmentBody = Omit<appointmentService.CreateAppointmentData, 'patientId'> & {
  clinicId?: string
  patientId?: string
  slotHoldId?: string
  patientPackageId?: string
  bookingSource?: 'WALK_IN' | 'PHONE'
  collectAtDesk?: boolean
  allowPastStart?: boolean
  allowOutsideHours?: boolean
}

/**
 * How the booking reached the clinic. Patients book online; staff record a
 * walk-in or a phone booking (CTO-24), defaulting to "front desk". An owner
 * booking was mislabelled PUBLIC before.
 */
export function bookingSourceFor(
  role: string,
  requested?: 'WALK_IN' | 'PHONE' | null
): BookingSource {
  if (role === 'PATIENT') return BookingSource.PATIENT_PORTAL
  if (requested === 'WALK_IN') return BookingSource.WALK_IN
  if (requested === 'PHONE') return BookingSource.PHONE
  if (role === 'PROVIDER') return BookingSource.PROVIDER
  return BookingSource.FRONT_DESK
}

/** 404 unless the patient belongs to this clinic (a member, or it's their home clinic). */
async function assertClinicPatient(clinicId: string, patientId: string) {
  const [membership, home] = await Promise.all([
    prisma.patientClinicMembership.findFirst({
      where: { clinicId, patientId },
      select: { id: true },
    }),
    prisma.user.findFirst({
      where: { id: patientId, clinicId, role: 'PATIENT' },
      select: { id: true },
    }),
  ])
  if (!membership && !home) {
    const err = new Error('Patient not found') as ApiError
    err.statusCode = 404
    err.code = 'not_found'
    throw err
  }
}

/**
 * Patients book for themselves only ("book for someone else" is deferred).
 * Staff (FRONT_DESK / SUPER_ADMIN) may name any patient of their clinic.
 */
function resolveBookingPatientId(req: Request, patientId: unknown): string {
  const self = req.user!.id
  const requested = typeof patientId === 'string' && patientId ? patientId : self
  if (req.user!.role === 'PATIENT' && requested !== self) {
    const err = new Error('Patients can only book appointments for themselves') as ApiError
    err.statusCode = 403
    err.code = 'self_booking_only'
    throw err
  }
  return requested
}

interface CreateRecurringBody {
  clinicId?: string
  patientId?: string
  locationId?: string | null
  providerId?: string
  serviceId?: string
  startTime?: string
  endTime?: string
  frequency?: string
  numberOfSessions?: number | string | null
  endDate?: string | null
}

export const create = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const body = req.body as CreateAppointmentBody | undefined
    const clinicId = req.clinicId ?? (body?.clinicId as string)
    if (!clinicId) {
      const err = new Error('Clinic ID is required') as ApiError
      err.statusCode = 400
      throw err
    }
    // Patients can't book a clinic that isn't approved yet (clinic onboarding).
    if (req.user!.role === 'PATIENT') await clinicVerification.assertClinicLive(clinicId)
    const {
      patientId,
      slotHoldId,
      patientPackageId,
      bookingSource: requestedSource,
      collectAtDesk,
      allowPastStart,
      allowOutsideHours,
      visitType,
      ...rest
    } = body as CreateAppointmentBody
    const resolvedPatientId = resolveBookingPatientId(req, patientId)
    const staffBooking = req.user!.role !== 'PATIENT'
    // Staff may only book their own clinic's patients (CTO-24): a patient id
    // from another clinic is "not found", never silently enrolled here.
    if (staffBooking) await assertClinicPatient(clinicId, resolvedPatientId)
    const result = await appointmentService.createAppointment(
      {
        ...rest,
        patientId: resolvedPatientId,
        // F18: staff label the visit; a patient booking online does not get
        // to call their own appointment a procedure or a follow-up, so their
        // value is ignored rather than refused, as with the two overrides
        // below. An unlabelled booking is a consultation.
        ...(staffBooking && visitType ? { visitType } : {}),
      },
      clinicId,
      {
        performedById: req.user!.id,
        slotHoldId,
        patientPackageId,
        bookingSource: bookingSourceFor(req.user!.role, requestedSource),
        staffBooking,
        collectAtDesk: staffBooking && collectAtDesk === true,
        // Both overrides are gated on the role here, so a patient token asking
        // for them is simply ignored rather than refused.
        allowPastStart: staffBooking && allowPastStart === true,
        allowOutsideHours: staffBooking && allowOutsideHours === true,
      }
    )
    successResponse(res, 201, 'Appointment created', result)
  }
)

export const createRecurring = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const body = req.body as CreateRecurringBody | undefined
    const clinicId = req.clinicId ?? (body?.clinicId as string)
    if (!clinicId) {
      const err = new Error('Clinic ID is required') as ApiError
      err.statusCode = 400
      throw err
    }
    if (req.user!.role === 'PATIENT') await clinicVerification.assertClinicLive(clinicId)
    const recurringBody = body as CreateRecurringBody
    const resolvedPatientId = resolveBookingPatientId(req, recurringBody.patientId)
    const {
      locationId,
      providerId,
      serviceId,
      startTime,
      endTime,
      frequency,
      numberOfSessions,
      endDate,
    } = recurringBody
    if (!providerId || !serviceId || !startTime || !endTime || frequency !== 'WEEKLY') {
      const err = new Error(
        'providerId, serviceId, startTime, endTime, and frequency (WEEKLY) are required'
      ) as ApiError
      err.statusCode = 400
      throw err
    }
    const result = await appointmentService.createRecurringSeries(
      {
        clinicId,
        locationId: locationId ?? undefined,
        providerId,
        serviceId,
        patientId: resolvedPatientId,
        firstStartTime: startTime,
        firstEndTime: endTime,
        frequency: 'WEEKLY',
        numberOfSessions: numberOfSessions != null ? Number(numberOfSessions) : undefined,
        endDate: endDate ?? null,
      },
      req.user!.id
    )
    successResponse(res, 201, 'Recurring series created', {
      appointments: result.appointments,
      conflicts: result.conflicts,
    })
  }
)

export const getMy = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId
    const startDate = req.query.startDate as string | undefined
    const endDate = req.query.endDate as string | undefined
    const options =
      startDate && endDate
        ? { startDate: new Date(startDate), endDate: new Date(endDate) }
        : undefined
    const appointments = await appointmentService.getAppointmentsByPatient(
      req.user!.id,
      clinicId,
      options
    )
    successResponse(res, 200, 'Appointments retrieved', { appointments })
  }
)

export const getById = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const where: { patientId?: string; clinicId?: string } = {}
    if (req.user!.role === 'PATIENT') {
      where.patientId = req.user!.id
    } else if (req.clinicId) {
      where.clinicId = req.clinicId
    }
    const appointment = await appointmentService.getAppointmentById(id, where)
    if (!appointment) {
      const err = new Error('Appointment not found') as ApiError
      err.statusCode = 404
      throw err
    }
    // CTO-37: the Google Meet link override is gone with the Meet import.
    // Video runs on 8x8 JaaS from the consultation room, and the events we now
    // write to a doctor's calendar carry no join link, so this could only ever
    // have returned null. `Appointment.meetLink` stays on the row as it was.
    successResponse(res, 200, 'Appointment retrieved', { appointment })
  }
)

const getTimelineWhere = async (
  req: Request
): Promise<{ clinicId?: string; patientId?: string; providerId?: string }> => {
  if (req.user!.role === 'PATIENT') return { patientId: req.user!.id }
  if (req.user!.role === 'PROVIDER') {
    const provider = await appointmentService.getProviderByUserId(req.user!.id)
    if (provider) return { providerId: provider.id }
  }
  if (req.clinicId) return { clinicId: req.clinicId }
  return {}
}

export const getTimeline = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const where = await getTimelineWhere(req)
    const result = await appointmentService.getAppointmentTimeline(id, where)
    successResponse(res, 200, 'Appointment timeline retrieved', result)
  }
)

export const getByPatient = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const patientId = req.params.patientId as string
    const clinicId = req.clinicId!
    const startDate = req.query.startDate as string | undefined
    const endDate = req.query.endDate as string | undefined
    const options =
      startDate && endDate
        ? { startDate: new Date(startDate), endDate: new Date(endDate) }
        : undefined
    const appointments = await appointmentService.getAppointmentsByPatient(
      patientId,
      clinicId,
      options
    )
    successResponse(res, 200, 'Appointments retrieved', { appointments })
  }
)

/**
 * Roles that may look at any doctor's calendar, or all of them at once.
 * Mirrors `authorizeRolesOrPermission([FRONT_DESK], 'appointments.create')`:
 * whoever books for the clinic needs to see who is free.
 */
const canSeeEveryCalendar = (req: Request): boolean => {
  const role = req.user!.role
  if (role === 'SUPER_ADMIN' || role === 'PLATFORM_ADMIN' || role === 'FRONT_DESK') return true
  return role === 'STAFF' && hasPermission(req.user!.permissions ?? [], 'appointments.create')
}

/**
 * POST /appointments/slots/hold (F2)
 *
 * The only hold route until now was the public one, which is behind the
 * go-live gate and takes clinicId from the body. A doctor proposing a
 * follow-up from the scribe screen could not hold a slot at all. This one is
 * authenticated and clinic-scoped from the session.
 */
export const createHold = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId
    if (!clinicId) {
      const err = new Error('Clinic context is required') as ApiError
      err.statusCode = 400
      err.code = 'validation_error'
      throw err
    }
    const body = req.body as {
      providerId: string
      serviceId: string
      locationId?: string | null
      timezone: string
      startTime: string
      endTime: string
      patientId?: string
      holdUntil?: string
    }

    const hold = await appointmentService.createStaffSlotHold({
      clinicId,
      providerId: body.providerId,
      serviceId: body.serviceId,
      locationId: body.locationId ?? null,
      timezone: body.timezone,
      startTime: new Date(body.startTime),
      endTime: new Date(body.endTime),
      ...(body.patientId ? { patientId: body.patientId } : {}),
      performedById: req.user!.id,
      // Derived from the session role, never read from the body: a patient token
      // must not be able to file its hold as a front-desk or provider booking.
      bookingSource: bookingSourceFor(req.user!.role),
      ...(body.holdUntil ? { expiresAt: new Date(body.holdUntil) } : {}),
    })
    successResponse(res, 201, 'Slot hold created', { hold })
  }
)

/** DELETE /appointments/slots/hold/:holdId (F2) */
export const releaseHold = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId
    if (!clinicId) {
      const err = new Error('Clinic context is required') as ApiError
      err.statusCode = 400
      err.code = 'validation_error'
      throw err
    }
    const released = await appointmentService.releaseStaffSlotHold(
      req.params.holdId as string,
      clinicId,
      req.user!.id
    )
    successResponse(res, 200, released ? 'Slot hold released' : 'Slot hold not found', { released })
  }
)

/**
 * F2: one calendar endpoint for every role.
 *
 * A doctor is pinned to their own appointments whatever they ask for. Admins,
 * front desk and booking staff may name a doctor or omit one for all of them.
 *
 * This also serves the owner-doctor, who could not read their own calendar
 * before: `GET /appointments/provider` is `authorize(PROVIDER)` exactly, so a
 * SUPER_ADMIN holding a Provider row was refused their own appointments.
 */
export const getCalendar = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId
    if (!clinicId) {
      const err = new Error('Clinic ID is required') as ApiError
      err.statusCode = 400
      throw err
    }
    const { start, end, providerId: requested } = req.query as Record<string, string | undefined>
    if (!start || !end) {
      const err = new Error('start and end are required') as ApiError
      err.statusCode = 400
      err.code = 'validation_error'
      throw err
    }

    let providerId: string | null = null
    if (canSeeEveryCalendar(req)) {
      // An owner who is also a doctor still gets "my calendar" when they ask
      // for it; omitting providerId means the whole clinic.
      providerId = requested ?? null
    } else {
      const own = await appointmentService.getProviderByUserId(req.user!.id)
      if (!own) {
        const err = new Error('Provider profile not found') as ApiError
        err.statusCode = 404
        throw err
      }
      if (requested && requested !== own.id) {
        const err = new Error('You can only see your own calendar') as ApiError
        err.statusCode = 403
        err.code = 'forbidden'
        throw err
      }
      providerId = own.id
    }

    const appointments = await appointmentService.getAppointmentsForCalendar({
      clinicId,
      providerId,
      start: new Date(start),
      end: new Date(end),
    })
    successResponse(res, 200, 'Appointments retrieved', { appointments })
  }
)

export const getProvider = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const provider = await appointmentService.getProviderByUserId(req.user!.id)
    if (!provider) {
      const err = new Error('Provider profile not found') as ApiError
      err.statusCode = 404
      throw err
    }
    const clinicId = req.clinicId!
    const startDate = req.query.startDate as string | undefined
    const endDate = req.query.endDate as string | undefined
    const options =
      startDate && endDate
        ? { startDate: new Date(startDate), endDate: new Date(endDate) }
        : undefined
    const appointments = await appointmentService.getAppointmentsByProvider(
      provider.id,
      clinicId,
      options
    )
    successResponse(res, 200, 'Appointments retrieved', { appointments })
  }
)

export const getClinic = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId!
    const startDate = req.query.startDate as string | undefined
    const endDate = req.query.endDate as string | undefined
    const options =
      startDate && endDate
        ? { startDate: new Date(startDate), endDate: new Date(endDate) }
        : undefined
    const appointments = await appointmentService.getAppointmentsByClinic(clinicId, options)
    successResponse(res, 200, 'Appointments retrieved', { appointments })
  }
)

export const updateStatus = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const { status } = req.body as { status?: string }
    if (!status) {
      const err = new Error('Status is required') as ApiError
      err.statusCode = 400
      throw err
    }
    const validStatuses: string[] = [
      'DRAFT',
      'PENDING_PAYMENT',
      'CONFIRMED',
      'COMPLETED',
      'CANCELLED',
      'NO_SHOW',
      'RESCHEDULED',
    ]
    if (!validStatuses.includes(status)) {
      const err = new Error('Invalid status') as ApiError
      err.statusCode = 400
      throw err
    }
    const appointment = await appointmentService.updateAppointmentStatus(
      id,
      status as AppointmentStatus,
      req
    )
    successResponse(res, 200, 'Appointment status updated', { appointment })
  }
)

const getCancelRescheduleWhere = async (
  req: Request
): Promise<{ clinicId?: string; patientId?: string; providerId?: string }> => {
  if (req.user!.role === 'PATIENT') return { patientId: req.user!.id }
  if (req.user!.role === 'PROVIDER') {
    const provider = await appointmentService.getProviderByUserId(req.user!.id)
    if (provider) return { providerId: provider.id }
  }
  if ((req.user!.role === 'FRONT_DESK' || req.user!.role === 'SUPER_ADMIN') && req.clinicId)
    return { clinicId: req.clinicId }
  return {}
}

export const cancel = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const { reason } = req.body as { reason?: string }
    const reasonStr = (reason as string)?.trim() ?? ''
    const where = await getCancelRescheduleWhere(req)
    const result = await appointmentService.cancelAppointment(id, reasonStr, req.user!.id, where)
    successResponse(res, 200, 'Appointment cancelled', {
      appointment: result.appointment,
      lateCancellation: result.lateCancellation,
      cancellationFee: result.cancellationFee,
    })
  }
)

export const cancelSeries = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const clinicId = req.clinicId
    if (!clinicId) {
      const err = new Error('Clinic ID is required') as ApiError
      err.statusCode = 400
      throw err
    }
    const reason = (req.body as { reason?: string } | undefined)?.reason?.trim() ?? ''
    const result = await appointmentService.cancelRecurringSeries(
      req.params.seriesId as string,
      clinicId,
      reason,
      req.user!.id
    )
    successResponse(res, 200, 'Recurring series cancelled', result)
  }
)

export const reschedule = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const rescheduleBody = req.body as {
      newStartTime?: string
      newEndTime?: string
      locationId?: string
      slotHoldId?: string
    }
    const { newStartTime, newEndTime } = rescheduleBody
    if (!newStartTime || !newEndTime) {
      const err = new Error('newStartTime and newEndTime are required') as ApiError
      err.statusCode = 400
      throw err
    }
    const where = await getCancelRescheduleWhere(req)
    const result = await appointmentService.rescheduleAppointment(
      id,
      {
        newStartTime,
        newEndTime,
        locationId: rescheduleBody.locationId,
        slotHoldId: rescheduleBody.slotHoldId,
      },
      req.user!.id,
      where
    )
    successResponse(res, 200, 'Appointment rescheduled', {
      oldAppointment: result.oldAppointment,
      newAppointment: result.newAppointment,
    })
  }
)

/**
 * F11: Remind patient. The doctor or the front desk sends the payment link
 * for a visit that has not been paid for.
 *
 * Every refusal comes from the same predicate the payment itself uses, so the
 * button cannot be offered where it would only fail. The response carries the
 * channel it went by and, only when nothing could be sent, the link itself, so
 * a clinic with no SMS or e-mail configured can still hand it over.
 */
export const remindToPay = asyncHandler(
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    const id = req.params.id as string
    const clinicId = req.user!.clinicId!
    const outcome = await paymentLinkService.remindPatientToPay({
      appointmentId: id,
      clinicId,
      performedById: req.user!.id,
    })
    if (!outcome.ok) {
      const err = new Error(paymentLinkService.remindBlockMessage(outcome.code)) as ApiError
      // Another clinic's appointment reads exactly like one that does not
      // exist, as everywhere else.
      err.statusCode = outcome.code === 'not_found' ? 404 : 400
      err.code = outcome.code
      throw err
    }
    successResponse(res, 200, 'Payment link sent', outcome.result)
  }
)
