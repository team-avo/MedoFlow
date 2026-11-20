/**
 * CTO-37: request shapes for the Google Calendar connection.
 *
 * `redirectUri` is deliberately absent: it is derived server-side from the
 * frontend origin, so the browser can no longer choose where Google sends a
 * consent back to.
 */
import { z } from 'zod'

/** Google's authorization codes are opaque; cap the length and reject blanks. */
export const googleConnectSchema = {
  body: z.object({
    code: z.string().trim().min(1, 'code is required').max(2048),
    state: z.string().trim().min(1, 'state is required').max(2000),
  }),
}
