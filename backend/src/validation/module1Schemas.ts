import { z } from 'zod'
import { IANAZone } from 'luxon'
import { isValidNpi, normalizeNpi, US_STATE_CODES, US_ZIP } from '../utils/practiceIds'

const cuidSchema = z.string().min(1, 'ID is required')

const emailSchema = z
  .string()
  .trim()
  .email('Valid email is required')
  .transform((value) => value.toLowerCase())

/**
 * A patient's phone number as typed: digits with the usual separators and an
 * optional leading +. 7–15 digits (E.164 allows at most 15).
 */
export const phoneSchema = z
  .string()
  .trim()
  .max(32, 'Phone number is too long')
  .regex(/^\+?[0-9 ().-]+$/, 'Enter a valid phone number')
  .refine((v) => {
    const digits = v.replace(/\D/g, '').length
    return digits >= 7 && digits <= 15
  }, 'Enter a valid phone number')

/**
 * The most a single price may be. Decimal(10,2) holds far more, but a price in
 * the millions is a typo, and the inline price editors mirror this rule in the
 * browser so the two agree on what they reject.
 */
export const MAX_PRICE = 1_000_000

const priceAmount = (label: string) =>
  z.coerce.number().min(0, `${label} must be 0 or greater`).max(MAX_PRICE, `${label} is too large`)

const optionalPriceOverride = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? undefined : value),
  priceAmount('Price override').optional()
)

/**
 * F19: a price with three states, which optionalPriceOverride cannot express
 * because it collapses '' and null to undefined.
 *
 *   absent  -> leave the stored value alone
 *   null    -> clear it back to the default it inherits
 *   number  -> set it, and 0 is a real price, not "unset"
 *
 * z.null() comes first in the union on purpose: z.coerce.number() turns null
 * into 0, so a number-first union would silently store 0 for a cleared field.
 */
const clearablePrice = (label: string) =>
  z.preprocess(
    (value) => (value === '' || value === null ? null : value),
    z.union([z.null(), priceAmount(label)]).optional()
  )

export const patientRegistrationSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'Name is required'),
    email: emailSchema,
    password: z.string().min(6, 'Password must be at least 6 characters'),
    // Optional: auto-filled into bookings so the patient never re-types it.
    phone: z.preprocess((v) => (v === '' ? undefined : v), phoneSchema.optional()),
    // Optional. Carried through from the clinic page (`/clinic/[idOrSlug]`)
    // so a new patient is auto-linked to that clinic. Backend resolves
    // slug → cuid and falls back to null if unknown.
    clinicId: z.string().optional().nullable(),
  }),
}

export const clinicSetupSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'Clinic name is required'),
    email: emailSchema,
    location: z.object({
      id: cuidSchema.optional(),
      name: z.string().trim().min(1, 'Location name is required'),
      address: z.string().trim().optional(),
      timezone: z.string().trim().min(1, 'Timezone is required'),
    }),
  }),
}

export const clinicUpdateSchema = {
  body: z
    .object({
      name: z.string().trim().min(1, 'Clinic name is required').optional(),
      email: emailSchema.optional(),
      /** F1: lock the consultation room until the patient's onboarding form is done. */
      requireOnboardingForm: z.boolean().optional(),
      /**
       * F20: the zone staff screens read the clinic's day in. Validated the
       * same way locationPatchSchema validates its own, so a typo cannot make
       * every printed time fall back silently.
       */
      timezone: z
        .string()
        .trim()
        .min(1, 'Timezone is required')
        .refine((tz) => IANAZone.isValidZone(tz), 'Choose a timezone')
        .optional(),
      /** F11: ask the patient to pay before the visit. Never blocks the visit. */
      collectPaymentBeforeVisit: z.boolean().optional(),
      /**
       * F11: how many hours before the visit the payment link goes out. Null
       * sends it as soon as the follow-up is booked. Capped at 14 days, past
       * which a link that expires 12 hours after the visit is a nonsense.
       */
      paymentLinkLeadHours: z.preprocess(
        (value) => (value === '' || value === null ? null : value),
        z.union([z.null(), z.coerce.number().int().min(1).max(336)]).optional()
      ),
    })
    .refine((value) => Object.keys(value).length > 0, {
      message: 'At least one field must be provided',
    }),
}

export const generateWebsiteSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'Clinic name is required'),
    // Logo can be a hosted https URL OR an inline data: URL (for the
    // demo's drag-drop upload path which doesn't need an S3 bucket).
    logoUrl: z
      .string()
      .trim()
      .refine((v) => v === '' || v.startsWith('data:image/') || /^https?:\/\//i.test(v), {
        message: 'Logo must be a valid image URL or upload',
      })
      .optional(),
    themeColor: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Theme color must be a hex code like #14B8A6')
      .optional()
      .or(z.literal('')),
  }),
}

export const locationUpsertSchema = {
  body: z.object({
    id: cuidSchema.optional(),
    name: z.string().trim().min(1, 'Location name is required'),
    address: z.string().trim().optional(),
    addressLine1: z.string().trim().optional(),
    addressLine2: z.string().trim().optional(),
    city: z.string().trim().optional(),
    // CTO-22: US addresses. Blank is fine; a value must be a US state or
    // territory, and a ZIP or ZIP+4 (same rules as the clinic application).
    state: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || US_STATE_CODES.includes(v.toUpperCase()), 'Choose a US state')
      .transform((v) => (v ? v.toUpperCase() : v)),
    postalCode: z
      .string()
      .trim()
      .optional()
      .refine((v) => !v || US_ZIP.test(v), 'Enter a 5-digit ZIP or ZIP+4'),
    country: z.string().trim().optional(),
    phone: z.string().trim().optional(),
    timezone: z
      .string()
      .trim()
      .min(1, 'Timezone is required')
      .refine((tz) => IANAZone.isValidZone(tz), 'Choose a timezone'),
  }),
}

/** PATCH /locations/:id: every field optional; whatever is sent is updated. */
export const locationPatchSchema = {
  params: z.object({ id: cuidSchema }),
  body: locationUpsertSchema.body.omit({ id: true }).extend({
    name: z.string().trim().min(1, 'Location name is required').optional(),
    timezone: z
      .string()
      .trim()
      .min(1, 'Timezone is required')
      .refine((tz) => IANAZone.isValidZone(tz), 'Choose a timezone')
      .optional(),
  }),
}

export const disciplineCreateSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'Name is required'),
    description: z.string().trim().optional(),
  }),
}

export const disciplineUpdateSchema = {
  params: z.object({
    id: cuidSchema,
  }),
  body: z
    .object({
      name: z.string().trim().min(1, 'Name is required').optional(),
      description: z.string().trim().optional(),
    })
    .refine((value) => Object.keys(value).length > 0, {
      message: 'At least one field must be provided',
    }),
}

export const serviceCreateSchema = {
  body: z.object({
    disciplineId: cuidSchema,
    name: z.string().trim().min(1, 'Name is required'),
    duration: z.coerce.number().int().min(1, 'Duration must be at least 1 minute'),
    defaultPrice: z.coerce
      .number()
      .min(0, 'Default price must be 0 or greater')
      .max(MAX_PRICE, 'Default price is too large'),
    /** F19: null or absent means a follow-up costs the same as a first visit. */
    followUpPrice: clearablePrice('Follow-up price'),
    taxApplicable: z.boolean().optional(),
    /** CTO-31: the visit type a new booking starts with. */
    defaultMode: z.enum(['IN_PERSON', 'VIRTUAL']).optional(),
  }),
}

export const serviceUpdateSchema = {
  params: z.object({
    id: cuidSchema,
  }),
  body: z
    .object({
      disciplineId: cuidSchema.optional(),
      name: z.string().trim().min(1, 'Name is required').optional(),
      duration: z.coerce.number().int().min(1, 'Duration must be at least 1 minute').optional(),
      defaultPrice: z.coerce
        .number()
        .min(0, 'Default price must be 0 or greater')
        .max(MAX_PRICE, 'Default price is too large')
        .optional(),
      /** F19: send null to clear it, so follow-ups go back to the main price. */
      followUpPrice: clearablePrice('Follow-up price'),
      taxApplicable: z.boolean().optional(),
      defaultMode: z.enum(['IN_PERSON', 'VIRTUAL']).optional(),
    })
    .refine((value) => Object.keys(value).length > 0, {
      message: 'At least one field must be provided',
    }),
}

export const providerCreateSchema = {
  body: z.object({
    firstName: z.string().trim().min(1, 'First name is required'),
    lastName: z.string().trim().min(1, 'Last name is required'),
    email: emailSchema,
    phone: z.string().trim().optional(),
    disciplineIds: z.array(cuidSchema).min(1, 'At least one discipline is required'),
    locationIds: z.array(cuidSchema).optional(),
    services: z
      .array(
        z.object({
          serviceId: cuidSchema,
          priceOverride: optionalPriceOverride,
        })
      )
      .min(1, 'At least one service is required'),
    // Optional credentials (prefilled from the clinic application).
    npi: z
      .preprocess((v) => (v === null ? '' : v), z.string().trim().optional())
      .refine((v) => !v || isValidNpi(v), 'Enter a valid 10-digit NPI')
      .transform((v) => (v === undefined ? undefined : v ? normalizeNpi(v) : null)),
    licenseNumber: z.string().trim().max(50).nullable().optional(),
    licenseState: z
      .preprocess((v) => (v === null ? '' : v), z.string().trim().optional())
      .refine((v) => !v || US_STATE_CODES.includes(v.toUpperCase()), 'Choose a US state')
      .transform((v) => (v === undefined ? undefined : v ? v.toUpperCase() : null)),
    credentials: z.string().trim().max(30).nullable().optional(),
  }),
}

export const providerUpdateSchema = {
  params: z.object({
    id: cuidSchema,
  }),
  body: z
    .object({
      firstName: z.string().trim().min(1, 'First name is required').optional(),
      lastName: z.string().trim().min(1, 'Last name is required').optional(),
      email: emailSchema.optional(),
      phone: z.string().trim().optional(),
      disciplineIds: z.array(cuidSchema).min(1).optional(),
      locationIds: z.array(cuidSchema).optional(),
      isActive: z.boolean().optional(),
    })
    .refine((value) => Object.keys(value).length > 0, {
      message: 'At least one field must be provided',
    }),
}

export const providerServiceCreateSchema = {
  params: z.object({
    id: cuidSchema,
  }),
  body: z.object({
    serviceId: cuidSchema,
    priceOverride: optionalPriceOverride,
  }),
}

export const providerServiceUpdateSchema = {
  params: z.object({
    id: cuidSchema,
    serviceId: cuidSchema,
  }),
  // Both fields are clearable, so each one says for itself whether it is being
  // left alone or wiped. The screens that save a price send the key they edited
  // and nothing else, so one of the two prices can never clear the other.
  body: z.object({
    priceOverride: clearablePrice('Price override'),
    /** F19: this clinician's own follow-up rate for the service. */
    followUpPriceOverride: clearablePrice('Follow-up price'),
  }),
}

export const frontDeskProvisionSchema = {
  body: z.object({
    name: z.string().trim().min(1, 'Name is required'),
    email: emailSchema,
  }),
}

// ── F16: a doctor sets their own hours ──────────────────────────────────────
// These four routes carried NO validation at all until F16; the controllers
// hand-rolled a required-field check and then passed `Number(weekday)` and
// `String(startTime)` straight through, so a weekday of 11, a startTime of
// "25:99" or a date of "not-a-date" all reached the database. The service's
// `assertValidAvailabilityWindow` catches an inverted or too-short window, but
// only after the strings have already been accepted as times.

/** "HH:MM", 24-hour, which is how ProviderAvailability stores a time. */
const clockTimeSchema = z
  .string()
  .trim()
  .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Enter a time as HH:MM')

/** 0 = Sunday, matching `getDateWindow`'s `start.weekday % 7`. */
const weekdaySchema = z
  .number()
  .int('Choose a day of the week')
  .min(0, 'Choose a day of the week')
  .max(6, 'Choose a day of the week')

/** A calendar date with no time, as the time-off picker sends it. */
const dateOnlySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date as YYYY-MM-DD')

const availabilityBody = z.object({
  weekday: weekdaySchema,
  startTime: clockTimeSchema,
  endTime: clockTimeSchema,
  locationId: cuidSchema.nullable().optional(),
})

export const availabilityCreateSchema = {
  params: z.object({ id: cuidSchema }),
  body: availabilityBody,
}

export const availabilityPreviewSchema = {
  params: z.object({ id: cuidSchema }),
  body: availabilityBody.omit({ locationId: true }),
}

export const availabilityUpdateSchema = {
  params: z.object({ id: cuidSchema, availabilityId: cuidSchema }),
  body: availabilityBody.partial().extend({
    // The client sends this after the impact preview comes back non-empty.
    force: z.boolean().optional(),
  }),
}

export const availabilityDeleteSchema = {
  params: z.object({ id: cuidSchema, availabilityId: cuidSchema }),
  body: z.object({ force: z.boolean().optional() }).optional(),
}

export const unavailabilityCreateSchema = {
  params: z.object({ id: cuidSchema }),
  body: z
    .object({
      date: dateOnlySchema,
      startTime: clockTimeSchema.optional(),
      endTime: clockTimeSchema.optional(),
      reason: z.string().trim().max(200, 'Keep the reason short').optional(),
    })
    // Both or neither: one half of a window is a block this code cannot read.
    // `unavailabilityToInterval` treats a missing startTime as midnight and a
    // missing endTime as the end of the day, so "13:00 to <nothing>" silently
    // becomes "13:00 to 23:59" rather than the afternoon the doctor meant.
    .refine((v) => (v.startTime === undefined) === (v.endTime === undefined), {
      message: 'Give both a start and an end time, or neither for the whole day',
      path: ['endTime'],
    })
    .refine((v) => !v.startTime || !v.endTime || v.startTime < v.endTime, {
      message: 'The end time must be after the start time',
      path: ['endTime'],
    }),
}

export const unavailabilityDeleteSchema = {
  params: z.object({ id: cuidSchema, unavailabilityId: cuidSchema }),
}
