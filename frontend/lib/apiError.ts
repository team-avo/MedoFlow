/**
 * The API's error code and message from an axios error, for recoverable UI
 * states. The backend's messages are written for people (and, for the AI
 * scribe, are fixed PHI-free texts), so they are safe to show as-is.
 */
export interface ApiErrorInfo {
  status?: number
  code?: string
  message: string
  /**
   * F3.2: the clinician an appointment belongs to, when the API refused
   * because it is somebody else's, so the UI can name them.
   */
  providerName?: string
}

export function apiErrorOf(err: unknown): ApiErrorInfo {
  const res = (err as { response?: { status?: number; data?: Record<string, unknown> } })?.response
  const body = res?.data ?? {}
  const nested = (body.error ?? {}) as Record<string, unknown>
  const code = (body.code ?? nested.code) as string | undefined
  const message = (body.message ?? nested.message) as string | undefined
  const providerName = (body.providerName ?? nested.providerName) as string | undefined
  return {
    status: res?.status,
    code,
    message: message || 'Something went wrong. Please try again.',
    ...(providerName ? { providerName } : {}),
  }
}
