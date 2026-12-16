import { z } from 'zod'
import { MAX_PRICE } from './module1Schemas'

/**
 * F19: packages are the third place a clinic sets a price, and until now the
 * routes took the request body unvalidated and handed it straight to Prisma.
 * The `where` clause guards which row is read; `data` was the raw body, and
 * the TypeScript cast in the controller is compile-time only.
 *
 * Postgres refuses the worst of it on its own: Package carries
 * `WITH CHECK (medoflow_rls_clinic_allowed("clinicId"))`, so a body trying to
 * reparent a package to another tenant is rejected at the database. That makes
 * this defence in depth rather than a live hole, but RLS should not be the
 * only thing standing in the way, and F19 is the change that first gives the
 * UI a write path to these routes.
 *
 * Every object is `.strict()`, so an unexpected key is a 400 rather than
 * something Prisma decides about.
 */
const packageFields = {
  name: z.string().trim().min(1, 'Name is required').max(120, 'Name is too long'),
  description: z.string().trim().max(2000, 'Description is too long').nullish(),
  price: z.coerce
    .number()
    .min(0, 'Price must be 0 or greater')
    .max(MAX_PRICE, 'Price is too large'),
  taxApplicable: z.boolean(),
  totalSessions: z.coerce
    .number()
    .int('Sessions must be a whole number')
    .min(1, 'A package needs at least one session')
    .max(1000, 'That is too many sessions')
    .nullish(),
  expiresInDays: z.coerce
    .number()
    .int('Expiry must be a whole number of days')
    .min(1, 'Expiry must be at least one day')
    .max(3650, 'Expiry is too far out')
    .nullish(),
  isActive: z.boolean(),
}

export const packageCreateSchema = {
  body: z
    .object({
      name: packageFields.name,
      description: packageFields.description,
      price: packageFields.price,
      taxApplicable: packageFields.taxApplicable.optional(),
      totalSessions: packageFields.totalSessions,
      expiresInDays: packageFields.expiresInDays,
      isActive: packageFields.isActive.optional(),
    })
    .strict(),
}

export const packageUpdateSchema = {
  params: z.object({ id: z.string().min(1, 'ID is required') }),
  body: z
    .object({
      name: packageFields.name.optional(),
      description: packageFields.description,
      price: packageFields.price.optional(),
      taxApplicable: packageFields.taxApplicable.optional(),
      totalSessions: packageFields.totalSessions,
      expiresInDays: packageFields.expiresInDays,
      isActive: packageFields.isActive.optional(),
    })
    .strict()
    .refine((value) => Object.keys(value).length > 0, {
      message: 'At least one field must be provided',
    }),
}

export const packageIdSchema = {
  params: z.object({ id: z.string().min(1, 'ID is required') }),
}
