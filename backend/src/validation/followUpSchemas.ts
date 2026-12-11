import { z } from 'zod'

const id = z.string().trim().min(1).max(64)
const iso = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), { message: 'Valid ISO datetime is required' })

export const followUpSessionParamSchema = z.object({ sessionId: id }).strict()
export const followUpIdParamSchema = z.object({ id }).strict()

/**
 * PUT /follow-ups/proposals/:id/slot: the doctor picked a different time.
 *
 * `.strict()` so a stray field is a 400 rather than a silently ignored
 * instruction, and the end must come after the start — a zero-length slot
 * would pass availability and hold nothing.
 */
export const followUpSlotSchema = z
  .object({ startTime: iso, endTime: iso })
  .strict()
  .refine((v) => Date.parse(v.endTime) > Date.parse(v.startTime), {
    message: 'endTime must be after startTime',
    path: ['endTime'],
  })

/** GET /follow-ups/proposals/:id/slots: one calendar date at a time. */
export const followUpSlotsQuerySchema = z
  .object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Valid date (YYYY-MM-DD) is required') })
  .strict()
