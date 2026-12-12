export interface ApiError extends Error {
  statusCode?: number
  code?: string
  /** Affected appointments when provider deactivation is blocked (enables admin reassignment UI) */
  affectedAppointments?: unknown[]
  /**
   * F3.2: the clinician an appointment actually belongs to, so the UI can say
   * "This appointment is Dr. Patel's" and offer the visit details instead of
   * rendering a raw refusal.
   */
  providerName?: string
}
