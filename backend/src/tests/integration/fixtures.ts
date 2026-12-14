/**
 * Synthetic two-tenant fixture for the integration suites. Every value is
 * fake (example.test emails, 555-01xx phones). Each call creates a fresh,
 * uniquely-suffixed tenant so suites never depend on each other's data.
 */
import crypto from 'crypto'
import * as argon2 from 'argon2'
import { Prisma } from '@prisma/client'
import { adminDb, FIXTURE_PASSWORD } from './helpers'

let passwordHash: string | null = null
const hashPassword = async () =>
  (passwordHash ??= await argon2.hash(FIXTURE_PASSWORD, { type: argon2.argon2id }))

export interface ClinicFixture {
  label: string
  tenantId: string
  clinicId: string
  locationId: string
  serviceId: string
  providerId: string
  users: { admin: FixtureUser; provider: FixtureUser; frontDesk: FixtureUser; patient: FixtureUser }
  appointmentId: string
  invoiceId: string
  visitRecordId: string
  patientFileId: string
}

export interface FixtureUser {
  id: string
  email: string
}

const day = (offsetDays: number, hourUtc: number) => {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + offsetDays)
  d.setUTCHours(hourUtc, 0, 0, 0)
  return d
}

export interface ClinicFixtureOptions {
  /**
   * F1: lock the consultation room until the patient's onboarding form is
   * done. Off by default here so the suites written before F1 keep testing
   * what they test; the F1 suite switches it on. (A real clinic has it on.)
   */
  requireOnboarding?: boolean
}

export async function createClinicFixture(
  label: string,
  options: ClinicFixtureOptions = {}
): Promise<ClinicFixture> {
  const suffix = `${label}-${crypto.randomBytes(4).toString('hex')}`.toLowerCase()
  const email = (role: string) => `${role}.${suffix}@example.test`
  const password = await hashPassword()

  const tenant = await adminDb.tenant.create({
    // A live clinic: its application is approved (clinic onboarding go-live gate).
    data: { name: `Synthetic ${suffix}`, slug: `t-${suffix}`, verificationStatus: 'APPROVED' },
  })
  const clinic = await adminDb.clinic.create({
    data: {
      tenantId: tenant.id,
      name: `Clinic ${suffix}`,
      email: email('clinic'),
      slug: `c-${suffix}`,
      requireOnboardingForm: options.requireOnboarding ?? false,
    },
  })
  const location = await adminDb.location.create({
    data: { clinicId: clinic.id, name: 'Main', timezone: 'UTC', phone: '555-0100' },
  })
  const discipline = await adminDb.discipline.create({
    data: { clinicId: clinic.id, name: 'General' },
  })
  const service = await adminDb.service.create({
    data: {
      clinicId: clinic.id,
      disciplineId: discipline.id,
      name: 'Consult',
      duration: 30,
      defaultPrice: new Prisma.Decimal(100),
    },
  })

  const mkUser = async (
    role: 'SUPER_ADMIN' | 'PROVIDER' | 'FRONT_DESK' | 'PATIENT',
    key: string
  ) => {
    const u = await adminDb.user.create({
      data: { clinicId: clinic.id, name: `${key} ${suffix}`, email: email(key), password, role },
    })
    return { id: u.id, email: u.email }
  }
  const admin = await mkUser('SUPER_ADMIN', 'admin')
  const providerUser = await mkUser('PROVIDER', 'provider')
  const frontDesk = await mkUser('FRONT_DESK', 'frontdesk')
  const patient = await mkUser('PATIENT', 'patient')

  const provider = await adminDb.provider.create({
    data: {
      clinicId: clinic.id,
      userId: providerUser.id,
      firstName: 'Pat',
      lastName: `Provider ${suffix}`,
    },
  })
  await adminDb.providerService.create({ data: { providerId: provider.id, serviceId: service.id } })
  await adminDb.providerLocationAssignment.create({
    data: { providerId: provider.id, locationId: location.id },
  })
  for (let weekday = 0; weekday < 7; weekday++) {
    await adminDb.providerAvailability.create({
      data: {
        providerId: provider.id,
        locationId: location.id,
        weekday,
        startTime: '00:00',
        endTime: '23:59',
      },
    })
  }
  await adminDb.patientClinicMembership.create({
    data: { clinicId: clinic.id, patientId: patient.id },
  })

  const appointment = await adminDb.appointment.create({
    data: {
      clinicId: clinic.id,
      providerId: provider.id,
      serviceId: service.id,
      patientId: patient.id,
      locationId: location.id,
      startTime: day(3, 9),
      endTime: new Date(day(3, 9).getTime() + 30 * 60_000),
      priceAtBooking: new Prisma.Decimal(100),
      status: 'CONFIRMED',
    },
  })
  const visit = await adminDb.visitRecord.create({
    data: {
      clinicId: clinic.id,
      appointmentId: appointment.id,
      providerId: provider.id,
      patientId: patient.id,
      subjective: 'Synthetic note: no real patient data.',
    },
  })
  const invoice = await adminDb.invoice.create({
    data: {
      clinicId: clinic.id,
      patientId: patient.id,
      appointmentId: appointment.id,
      subtotal: new Prisma.Decimal(100),
      taxAmount: new Prisma.Decimal(0),
      totalAmount: new Prisma.Decimal(100),
    },
  })
  const file = await adminDb.patientFile.create({
    data: {
      clinicId: clinic.id,
      patientId: patient.id,
      uploadedById: admin.id,
      originalName: 'synthetic.pdf',
      storagePath: `synthetic/${suffix}.pdf`,
      mimeType: 'application/pdf',
      size: 10,
    },
  })

  return {
    label,
    tenantId: tenant.id,
    clinicId: clinic.id,
    locationId: location.id,
    serviceId: service.id,
    providerId: provider.id,
    users: { admin, provider: providerUser, frontDesk, patient },
    appointmentId: appointment.id,
    invoiceId: invoice.id,
    visitRecordId: visit.id,
    patientFileId: file.id,
  }
}

/** A slot n days ahead at a given UTC hour, as ISO strings. */
export const slot = (offsetDays: number, hourUtc: number, minutes = 30) => {
  const start = day(offsetDays, hourUtc)
  return {
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + minutes * 60_000).toISOString(),
  }
}

/**
 * The same clinic, but with realistic opening hours.
 *
 * `createClinicFixture` opens 00:00-23:59 on all seven weekdays, which is what
 * every other suite depends on and must not change -- but it also means no
 * existing suite can prove that the booking path refuses a time the clinician
 * does not work. This narrows the hours afterwards instead, so the working-hours
 * cases have a clinic that is actually shut sometimes.
 *
 * The fixture location is UTC, so the weekday numbers here are UTC weekdays.
 */
export async function createNarrowHoursFixture(
  label: string,
  opts: { weekdays?: number[]; startTime?: string; endTime?: string } = {}
): Promise<ClinicFixture> {
  const fixture = await createClinicFixture(label)
  const { weekdays = [1, 2, 3, 4, 5], startTime = '09:00', endTime = '17:00' } = opts

  await adminDb.providerAvailability.deleteMany({
    where: { providerId: fixture.providerId },
  })
  for (const weekday of weekdays) {
    await adminDb.providerAvailability.create({
      data: {
        providerId: fixture.providerId,
        locationId: fixture.locationId,
        weekday,
        startTime,
        endTime,
      },
    })
  }
  return fixture
}

/**
 * The next occurrence of `weekday` (0 = Sunday) strictly in the future, at a
 * given UTC time, so a case can name "the next Sunday" without arithmetic.
 */
export const nextWeekdayAt = (weekday: number, hourUtc: number, minute = 0, minutes = 30) => {
  const d = new Date()
  d.setUTCHours(hourUtc, minute, 0, 0)
  // Strictly in the future, so a refusal is never really the past-start rule.
  do {
    d.setUTCDate(d.getUTCDate() + 1)
  } while (d.getUTCDay() !== weekday)
  return {
    startTime: d.toISOString(),
    endTime: new Date(d.getTime() + minutes * 60_000).toISOString(),
  }
}
