import api from './api'

export interface PackageCatalogRecord {
  id: string
  name: string
  description?: string | null
  price: string
  taxApplicable?: boolean
  totalSessions: number | null
  expiresInDays?: number | null
  isActive: boolean
}

export interface PackageOperationalSummary {
  activeCatalogPackages: number
  patientPackageCount: number
  activePatientPackageCount: number
  exhaustedCount: number
  expiringSoonCount: number
  remainingSessionsTotal: number
  recentPatientPackages: Array<{
    id: string
    status: string
    totalSessions: number
    usedSessions: number
    remainingSessions: number
    expiresAt?: string | null
    patient: { id: string; name: string; email: string }
    package: { id: string; name: string }
  }>
}

export const getPackages = async (includeInactive = false): Promise<PackageCatalogRecord[]> => {
  const { data } = await api.get<{
    success: boolean
    data: { packages: PackageCatalogRecord[] }
  }>('/packages', {
    params: includeInactive ? { includeInactive: 'true' } : undefined,
  })
  return data.data.packages
}

/**
 * F19: the owner can now add and edit packages from the Packages screen. The
 * routes were always there and always SUPER_ADMIN only; nothing in the UI
 * called them, so the screen said "managed by your account administrator" to
 * the account administrator.
 *
 * Both payloads send `null` rather than omitting a cleared field, so an
 * expiry or a session count can actually be removed.
 */
export interface CreatePackagePayload {
  name: string
  description?: string | null
  price: number | string
  taxApplicable?: boolean
  totalSessions?: number | null
  expiresInDays?: number | null
}

export type UpdatePackagePayload = Partial<CreatePackagePayload> & { isActive?: boolean }

export const createPackage = async (
  payload: CreatePackagePayload
): Promise<PackageCatalogRecord> => {
  const { data } = await api.post<{
    success: boolean
    data: { package: PackageCatalogRecord }
  }>('/packages', payload)
  return data.data.package
}

export const updatePackage = async (
  id: string,
  payload: UpdatePackagePayload
): Promise<PackageCatalogRecord> => {
  const { data } = await api.put<{
    success: boolean
    data: { package: PackageCatalogRecord }
  }>(`/packages/${id}`, payload)
  return data.data.package
}

/** Withdraws the catalogue entry. Patients keep packages they already hold. */
export const deactivatePackage = async (id: string): Promise<void> => {
  await api.delete(`/packages/${id}`)
}

export const getPackageOperationalSummary = async (): Promise<PackageOperationalSummary> => {
  const { data } = await api.get<{
    success: boolean
    data: { summary: PackageOperationalSummary }
  }>('/packages/summary')
  return data.data.summary
}
