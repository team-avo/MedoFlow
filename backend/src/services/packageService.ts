import prisma from '../config/prisma'
import { clinicScope } from '../config/tenantContext'
import type { ApiError } from '../types/errors'
import * as auditService from './auditService'
import { priceAuditValue, priceChanged } from '../utils/money'

/**
 * The caller's clinic, then their actual scope on top. Spreading clinicScope()
 * last means a caller that passed a clinic it has no business reading finds
 * nothing, and a deliberate tenant bypass (the cron) still gets the clinic it
 * named, because clinicScope() returns {} there.
 */
const scopedWhere = (clinicId: string) => ({ clinicId, ...clinicScope() })

export const getPackages = async (clinicId: string, includeInactive = false) => {
  return prisma.package.findMany({
    where: { ...scopedWhere(clinicId), ...(includeInactive ? {} : { isActive: true }) },
    orderBy: { createdAt: 'desc' },
  })
}

export const getPackageById = async (id: string, clinicId: string) => {
  const pkg = await prisma.package.findFirst({
    where: { id, ...scopedWhere(clinicId) },
  })

  if (!pkg) {
    const err = new Error('Package not found') as ApiError
    err.statusCode = 404
    throw err
  }

  return pkg
}

export interface CreatePackageInput {
  name: string
  description?: string | null
  price: number
  taxApplicable?: boolean
  totalSessions?: number | null
  expiresInDays?: number | null
  isActive?: boolean
}

export const createPackage = async (
  clinicId: string,
  input: CreatePackageInput,
  performedById: string
) => {
  const created = await prisma.package.create({
    data: {
      clinicId,
      name: input.name,
      description: input.description ?? null,
      price: input.price,
      taxApplicable: input.taxApplicable ?? false,
      totalSessions: input.totalSessions ?? null,
      expiresInDays: input.expiresInDays ?? null,
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    },
  })

  await auditService.logAudit({
    clinicId,
    entityType: 'Package',
    entityId: created.id,
    action: 'PACKAGE_CREATED',
    newValue: {
      name: created.name,
      price: created.price.toString(),
      totalSessions: created.totalSessions,
      expiresInDays: created.expiresInDays,
    },
    performedById,
  })

  return created
}

export interface UpdatePackageInput {
  name?: string
  description?: string | null
  price?: number
  taxApplicable?: boolean
  totalSessions?: number | null
  expiresInDays?: number | null
  isActive?: boolean
}

export const updatePackage = async (
  id: string,
  clinicId: string,
  input: UpdatePackageInput,
  performedById: string
) => {
  const existing = await prisma.package.findFirst({
    where: { id, ...scopedWhere(clinicId) },
  })

  if (!existing) {
    const err = new Error('Package not found') as ApiError
    err.statusCode = 404
    throw err
  }

  // One guard per field, the same shape updateService uses. The body is never
  // handed to Prisma whole: a key this list does not name cannot reach the
  // database, whatever a caller sends.
  const updated = await prisma.package.update({
    where: { id, ...scopedWhere(clinicId) },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.price !== undefined && { price: input.price }),
      ...(input.taxApplicable !== undefined && { taxApplicable: input.taxApplicable }),
      ...(input.totalSessions !== undefined && { totalSessions: input.totalSessions }),
      ...(input.expiresInDays !== undefined && { expiresInDays: input.expiresInDays }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    },
  })

  if (input.price !== undefined && priceChanged(existing.price, input.price)) {
    await auditService.logAudit({
      clinicId,
      entityType: 'Package',
      entityId: id,
      action: 'PACKAGE_PRICE_UPDATED',
      fieldChanged: 'price',
      oldValue: priceAuditValue(existing.price),
      newValue: priceAuditValue(updated.price),
      performedById,
    })
  }

  const auditFields: Array<'name' | 'totalSessions' | 'expiresInDays' | 'taxApplicable'> = [
    'name',
    'totalSessions',
    'expiresInDays',
    'taxApplicable',
  ]
  for (const field of auditFields) {
    if (input[field] === undefined) continue
    if (existing[field] === updated[field]) continue
    await auditService.logAudit({
      clinicId,
      entityType: 'Package',
      entityId: id,
      action: 'PACKAGE_UPDATED',
      fieldChanged: field,
      oldValue: existing[field],
      newValue: updated[field],
      performedById,
    })
  }

  return updated
}

/**
 * Named for what it does: the row stays, so patients who already hold the
 * package keep their sessions. Only the catalogue entry is withdrawn.
 */
export const deletePackage = async (id: string, clinicId: string, performedById: string) => {
  const existing = await prisma.package.findFirst({
    where: { id, ...scopedWhere(clinicId) },
  })

  if (!existing) {
    const err = new Error('Package not found') as ApiError
    err.statusCode = 404
    throw err
  }

  const updated = await prisma.package.update({
    where: { id, ...scopedWhere(clinicId) },
    data: { isActive: false },
  })

  if (existing.isActive) {
    await auditService.logAudit({
      clinicId,
      entityType: 'Package',
      entityId: id,
      action: 'PACKAGE_DEACTIVATED',
      fieldChanged: 'isActive',
      oldValue: true,
      newValue: false,
      performedById,
    })
  }

  return updated
}

export const getPackageOperationalSummary = async (clinicId: string) => {
  const [patientPackages, recentPatientPackages, activeCatalogPackages] = await Promise.all([
    prisma.patientPackage.findMany({
      where: { clinicId },
      include: {
        package: true,
        patient: { select: { id: true, name: true, email: true } },
      },
    }),
    prisma.patientPackage.findMany({
      where: { clinicId },
      include: {
        package: true,
        patient: { select: { id: true, name: true, email: true } },
      },
      orderBy: { updatedAt: 'desc' },
      take: 12,
    }),
    prisma.package.count({
      where: { clinicId, isActive: true },
    }),
  ])

  const now = new Date()
  const exhaustedCount = patientPackages.filter(
    (pkg) => pkg.usedSessions >= pkg.totalSessions || pkg.status === 'EXHAUSTED'
  ).length
  const expiringSoonCount = patientPackages.filter((pkg) => {
    if (!pkg.expiresAt) return false
    const msUntilExpiry = pkg.expiresAt.getTime() - now.getTime()
    return msUntilExpiry >= 0 && msUntilExpiry <= 1000 * 60 * 60 * 24 * 14
  }).length

  return {
    activeCatalogPackages,
    patientPackageCount: patientPackages.length,
    activePatientPackageCount: patientPackages.filter((pkg) => pkg.status === 'ACTIVE').length,
    exhaustedCount,
    expiringSoonCount,
    remainingSessionsTotal: patientPackages.reduce(
      (sum, pkg) => sum + Math.max(pkg.totalSessions - pkg.usedSessions, 0),
      0
    ),
    recentPatientPackages: recentPatientPackages.map((pkg) => ({
      ...pkg,
      remainingSessions: Math.max(pkg.totalSessions - pkg.usedSessions, 0),
    })),
  }
}
