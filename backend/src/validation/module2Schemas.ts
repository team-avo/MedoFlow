import { z } from 'zod'

const cuidSchema = z.string().min(1, 'ID is required')
const isoStringSchema = z
  .string()
  .refine((s) => !isNaN(Date.parse(s)), { message: 'Valid ISO datetime is required' })
const dateStringSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid date (YYYY-MM-DD) is required')

export const publicAvailabilitySchema = {
  query: z.object({
    clinicId: cuidSchema,
    serviceId: cuidSchema,
    providerId: cuidSchema.optional(),
    locationId: cuidSchema.optional(),
    date: dateStringSchema,
  }),
}

export const publicAvailabilityQuerySchema = publicAvailabilitySchema

export const publicSlotHoldSchema = {
  body: z.object({
    clinicId: cuidSchema,
    providerId: cuidSchema,
    serviceId: cuidSchema,
    locationId: cuidSchema.optional(),
    timezone: z.string().min(1, 'Timezone is required'),
    startTime: isoStringSchema,
    endTime: isoStringSchema,
    patientId: cuidSchema.optional(),
  }),
}

export const slotHoldCreateSchema = publicSlotHoldSchema

/**
 * F2: the staff-side hold. clinicId comes from the session, never the body,
 * and `holdUntil` lets a follow-up agreed mid-consultation keep its slot for
 * the rest of the clinic day instead of three minutes.
 */
export const staffSlotHoldSchema = {
  body: z.object({
    providerId: cuidSchema,
    serviceId: cuidSchema,
    locationId: cuidSchema.optional(),
    timezone: z.string().min(1, 'Timezone is required'),
    startTime: isoStringSchema,
    endTime: isoStringSchema,
    patientId: cuidSchema.optional(),
    holdUntil: isoStringSchema.optional(),
  }),
}

export const appointmentCreateSchema = {
  body: z.object({
    clinicId: cuidSchema.optional(),
    locationId: cuidSchema.optional(),
    providerId: cuidSchema,
    serviceId: cuidSchema,
    patientId: cuidSchema.optional(),
    startTime: isoStringSchema,
    endTime: isoStringSchema,
    slotHoldId: cuidSchema.optional(),
    /**
     * Patient opted in to AI Scribe while booking. When true, the session
     * created later will start with consent granted so the provider isn't
     * prompted to re-confirm mid-visit.
     */
    aiScribeConsent: z.boolean().optional(),
    /** CTO-31: in person or a video visit; defaults to the service's. */
    mode: z.enum(['IN_PERSON', 'VIRTUAL']).optional(),
    /**
     * F18: what kind of visit this is. Defaults to CONSULTATION in the
     * service. FOLLOW_UP is accepted here because staff do book a follow-up
     * straight from the calendar without a scribe proposal; the link to the
     * originating visit is not accepted from a request body (see
     * CreateAppointmentContext.followUpForId).
     */
    visitType: z.enum(['CONSULTATION', 'PROCEDURE', 'FOLLOW_UP']).optional(),
    /** Staff bookings (CTO-24): how the patient reached the clinic. */
    bookingSource: z.enum(['WALK_IN', 'PHONE']).optional(),
    /** Staff bookings: a prepay service is paid at the desk instead of online. */
    collectAtDesk: z.boolean().optional(),
    /**
     * Staff only, and audited: record a visit whose start time has passed.
     * Ignored for a PATIENT caller, so a patient token cannot grant it to
     * itself -- the controller gates both of these on the session role.
     */
    allowPastStart: z.boolean().optional(),
    /** Staff only, and audited: book outside the clinician's weekly hours. */
    allowOutsideHours: z.boolean().optional(),
  }),
}

export const recurringAppointmentCreateSchema = {
  body: z.object({
    clinicId: cuidSchema.optional(),
    locationId: cuidSchema.optional(),
    providerId: cuidSchema,
    serviceId: cuidSchema,
    patientId: cuidSchema.optional(),
    startTime: isoStringSchema,
    endTime: isoStringSchema,
    frequency: z.literal('WEEKLY'),
    numberOfSessions: z.coerce.number().int().min(2).max(52).optional(),
    endDate: dateStringSchema.optional().nullable(),
  }),
}

export const appointmentRecurringSchema = recurringAppointmentCreateSchema

export const appointmentRescheduleSchema = {
  params: z.object({
    id: cuidSchema,
  }),
  body: z.object({
    locationId: cuidSchema.optional(),
    slotHoldId: cuidSchema.optional(),
    newStartTime: isoStringSchema,
    newEndTime: isoStringSchema,
  }),
}

export const appointmentSeriesCancelSchema = {
  params: z.object({
    seriesId: cuidSchema,
  }),
  body: z
    .object({
      reason: z.string().max(500).optional(),
    })
    .optional(),
}

export const waitlistCreateSchema = {
  body: z.object({
    clinicId: cuidSchema,
    providerId: cuidSchema,
    serviceId: cuidSchema,
    locationId: cuidSchema.optional(),
    timezone: z.string().optional(),
    preferredDate: dateStringSchema,
    preferredStartTime: z.string().min(1, 'Preferred start time is required'),
    preferredEndTime: z.string().min(1, 'Preferred end time is required'),
    patientId: cuidSchema.optional(),
  }),
}

/** CTO-24: a patient added at the desk: a name plus an email or a phone number. */
export const clinicPatientCreateSchema = {
  body: z
    .object({
      name: z.string().trim().min(2, 'Enter the patient name').max(100),
      email: z
        .string()
        .trim()
        .toLowerCase()
        .email('Enter a valid email')
        .max(254)
        .optional()
        .or(z.literal('').transform(() => undefined)),
      phone: z
        .string()
        .trim()
        .regex(/^[+\d][\d\s().-]{6,24}$/, 'Enter a valid phone number')
        .optional()
        .or(z.literal('').transform(() => undefined)),
      sendInvite: z.boolean().optional(),
    })
    .refine((v) => !!v.email || !!v.phone, {
      message: 'Enter an email or a phone number',
      path: ['email'],
    }),
}
