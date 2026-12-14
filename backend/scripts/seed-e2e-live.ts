/**
 * Seeds one synthetic clinic for the live front-end ↔ back-end checks of
 * Component 3 (frontend/e2e/live-records.spec.ts), Component 5
 * (frontend/e2e/live-rx-cart.spec.ts, and the manual guide in
 * development-log-docs/commerce-pres-cart-WALKTHROUGH-AND-VERIFICATION.md) and
 * Component 8 (frontend/e2e/live-site.spec.ts, and the manual guide in
 * development-log-docs/component-website-builder-WALKTHROUGH-AND-VERIFICATION.md).
 * Development databases only: never point this at a database holding real data.
 *
 *   E2E_LIVE_PASSWORD=<any synthetic password> \
 *   DATABASE_URL=<owner url of a dev database> \
 *   npx ts-node --transpile-only scripts/seed-e2e-live.ts
 *
 * F1: the clinic requires the onboarding form before a consultation (the
 * default), so the patient's onboarding answers (recording consent Yes) are
 * seeded, sealed with the app's field keys when FIELD_ENCRYPTION_KEYS is set.
 * The doctor has their own intake form, 30 minutes before visits.
 *
 * Prints the created ids and (example.test) emails as JSON.
 */
import crypto from 'crypto'
import * as argon2 from 'argon2'
import { Prisma, PrismaClient } from '@prisma/client'
import {
  DEFAULT_INTAKE_LEAD_MINUTES,
  DEFAULT_ONBOARDING_TEMPLATE,
  DEFAULT_PROVIDER_INTAKE,
} from '../src/config/defaultPatientForms'
import { initFieldEncryption } from '../src/config/fieldKeys'
import { sealField } from '../src/utils/fieldCrypto'

const PASSWORD = process.env.E2E_LIVE_PASSWORD ?? ''
if (!PASSWORD) {
  process.stderr.write('Set E2E_LIVE_PASSWORD (a synthetic password for the seeded users)\n')
  process.exit(1)
}
if (process.env.NODE_ENV === 'production') {
  process.stderr.write('Refusing to seed synthetic users in production\n')
  process.exit(1)
}

const db = new PrismaClient()

async function main() {
  const suffix = crypto.randomBytes(3).toString('hex')
  const email = (role: string) => `${role}.live-${suffix}@example.test`
  const password = await argon2.hash(PASSWORD, { type: argon2.argon2id })
  const done = new Date('2026-01-01T00:00:00.000Z')

  const tenant = await db.tenant.create({
    data: {
      name: `Synthetic Live ${suffix}`,
      slug: `live-${suffix}`,
      onboardingStep: 9,
      onboardingCompletedAt: done,
      termsAcceptedAt: done,
      termsVersion: '1',
      verificationStatus: 'APPROVED',
    },
  })
  const clinic = await db.clinic.create({
    data: {
      tenantId: tenant.id,
      name: `Live Clinic ${suffix}`,
      email: email('clinic'),
      slug: `live-${suffix}`,
    },
  })
  const location = await db.location.create({
    data: { clinicId: clinic.id, name: 'Main', timezone: 'UTC', phone: '555-0100' },
  })
  const discipline = await db.discipline.create({
    data: { clinicId: clinic.id, name: 'Physiotherapy' },
  })
  const service = await db.service.create({
    data: {
      clinicId: clinic.id,
      disciplineId: discipline.id,
      name: 'Consult',
      duration: 30,
      defaultPrice: new Prisma.Decimal(100),
    },
  })
  const mkUser = (role: 'SUPER_ADMIN' | 'PROVIDER' | 'PATIENT', key: string, name: string) =>
    db.user.create({
      data: {
        clinicId: clinic.id,
        name,
        email: email(key),
        password,
        role,
        hasSeenTour: true,
        hasSeenPatientTour: true,
        tourCompletedAt: done,
      },
    })
  const admin = await mkUser('SUPER_ADMIN', 'admin', 'Synthetic Admin')
  const providerUser = await mkUser('PROVIDER', 'provider', 'Synthetic Provider')
  const patient = await mkUser('PATIENT', 'patient', 'Quinn Marlowe')
  const provider = await db.provider.create({
    data: {
      clinicId: clinic.id,
      userId: providerUser.id,
      firstName: 'Synthetic',
      lastName: 'Provider',
    },
  })
  await db.providerService.create({ data: { providerId: provider.id, serviceId: service.id } })
  await db.providerLocationAssignment.create({
    data: { providerId: provider.id, locationId: location.id },
  })
  await db.patientClinicMembership.create({ data: { clinicId: clinic.id, patientId: patient.id } })

  const start = new Date()
  start.setUTCDate(start.getUTCDate() - 1)
  start.setUTCHours(9, 0, 0, 0)
  const appointment = await db.appointment.create({
    data: {
      clinicId: clinic.id,
      providerId: provider.id,
      serviceId: service.id,
      patientId: patient.id,
      locationId: location.id,
      startTime: start,
      endTime: new Date(start.getTime() + 30 * 60_000),
      priceAtBooking: new Prisma.Decimal(100),
      status: 'COMPLETED',
    },
  })
  // Component 5: a classified catalog and a second visit with an open note
  // for the Rx→Cart flow (the AI Scribe console's "Demo: simulate
  // conversation" detects magnesium, arnica, tramadol and a turmeric complex).
  const catalog: [
    string,
    string,
    number,
    'SUPPLEMENT' | 'OTC' | 'AESTHETIC' | 'RX_SCHEDULED',
    string[],
  ][] = [
    ['Magnesium Glycinate', 'MAG-400', 24, 'SUPPLEMENT', ['mag glycinate']],
    ['Arnica Gel', 'ARN-75', 12.5, 'OTC', []],
    ['Retinol Night Serum', 'RET-30', 48, 'AESTHETIC', []],
    ['Tramadol', 'TRAM-50', 9, 'RX_SCHEDULED', []],
    ['Turmeric Curcumin', 'TUR-500', 18, 'SUPPLEMENT', []],
  ]
  const products: Record<string, string> = {}
  for (const [name, sku, price, fulfillmentClass, aliases] of catalog) {
    const p = await db.product.create({
      data: {
        clinicId: clinic.id,
        name,
        sku,
        price: new Prisma.Decimal(price),
        fulfillmentClass,
        aliases,
        inventoryItem: { create: { clinicId: clinic.id, quantityInStock: 25 } },
      },
    })
    products[sku] = p.id
  }
  const rxStart = new Date(start.getTime() - 24 * 3_600_000)
  const rxAppointment = await db.appointment.create({
    data: {
      clinicId: clinic.id,
      providerId: provider.id,
      serviceId: service.id,
      patientId: patient.id,
      locationId: location.id,
      startTime: rxStart,
      endTime: new Date(rxStart.getTime() + 30 * 60_000),
      priceAtBooking: new Prisma.Decimal(100),
      status: 'COMPLETED',
    },
  })
  const rxVisit = await db.visitRecord.create({
    data: {
      clinicId: clinic.id,
      appointmentId: rxAppointment.id,
      providerId: provider.id,
      patientId: patient.id,
    },
  })

  // Component 2: a visit for the full scribe pipeline, booked WITHOUT AI
  // consent, so the provider must record verbal consent before recording.
  const scribeStart = new Date(start.getTime() - 48 * 3_600_000)
  const scribeAppointment = await db.appointment.create({
    data: {
      clinicId: clinic.id,
      providerId: provider.id,
      serviceId: service.id,
      patientId: patient.id,
      locationId: location.id,
      startTime: scribeStart,
      endTime: new Date(scribeStart.getTime() + 30 * 60_000),
      priceAtBooking: new Prisma.Decimal(100),
      status: 'COMPLETED',
    },
  })
  const scribeVisit = await db.visitRecord.create({
    data: {
      clinicId: clinic.id,
      appointmentId: scribeAppointment.id,
      providerId: provider.id,
      patientId: patient.id,
    },
  })

  // Two bookings awaiting payment (manual guide §9.7): paying one with a
  // Stripe test card saves that card on file for one-click purchases.
  const payAppointmentIds: string[] = []
  for (const days of [3, 4]) {
    const at = new Date()
    at.setUTCDate(at.getUTCDate() + days)
    at.setUTCHours(10, 0, 0, 0)
    const pending = await db.appointment.create({
      data: {
        clinicId: clinic.id,
        providerId: provider.id,
        serviceId: service.id,
        patientId: patient.id,
        locationId: location.id,
        startTime: at,
        endTime: new Date(at.getTime() + 30 * 60_000),
        priceAtBooking: new Prisma.Decimal(100),
        status: 'PENDING_PAYMENT',
        paymentStatus: 'PENDING',
        paymentRequirementType: 'FULL',
        bookingHoldExpiresAt: new Date(Date.now() + 24 * 3_600_000),
      },
    })
    payAppointmentIds.push(pending.id)
  }

  const template = await db.formTemplate.create({
    data: {
      clinicId: clinic.id,
      name: 'Synthetic intake',
      scope: 'CLINIC',
      fields: [
        { id: 'reason', type: 'text', label: 'Reason for visit', required: true },
        { id: 'age', type: 'number', label: 'Age' },
        { id: 'consent', type: 'checkbox', label: 'I consent to treatment', required: true },
      ],
    },
  })

  // F1: onboarding form + the patient's answers; the doctor's intake form.
  await initFieldEncryption()
  const onboarding = await db.formTemplate.create({
    data: {
      clinicId: clinic.id,
      name: DEFAULT_ONBOARDING_TEMPLATE.name,
      description: DEFAULT_ONBOARDING_TEMPLATE.description,
      scope: 'CLINIC',
      kind: 'ONBOARDING',
      fields: DEFAULT_ONBOARDING_TEMPLATE.fields as object[],
    },
  })
  await db.formResponse.create({
    data: {
      clinicId: clinic.id,
      templateId: onboarding.id,
      patientId: patient.id,
      responses: sealField('FormResponse', 'responses', 'j', {
        existingConditions: 'no',
        recordingConsent: 'yes',
      }) as string,
    },
  })
  const intake = await db.formTemplate.create({
    data: {
      clinicId: clinic.id,
      name: DEFAULT_PROVIDER_INTAKE.name,
      description: DEFAULT_PROVIDER_INTAKE.description,
      scope: 'CLINIC',
      kind: 'INTAKE',
      providerId: provider.id,
      leadMinutes: DEFAULT_INTAKE_LEAD_MINUTES,
      fields: DEFAULT_PROVIDER_INTAKE.fields as object[],
    },
  })

  process.stdout.write(
    `${JSON.stringify({
      onboardingTemplateId: onboarding.id,
      intakeTemplateId: intake.id,
      clinicId: clinic.id,
      clinicSlug: clinic.slug,
      serviceId: service.id,
      appointmentId: appointment.id,
      templateId: template.id,
      disciplineId: discipline.id,
      patientId: patient.id,
      providerId: provider.id,
      rxAppointmentId: rxAppointment.id,
      rxVisitRecordId: rxVisit.id,
      scribeAppointmentId: scribeAppointment.id,
      scribeVisitRecordId: scribeVisit.id,
      payAppointmentIds,
      products,
      emails: { admin: admin.email, provider: providerUser.email, patient: patient.email },
    })}\n`
  )
}

main()
  .catch((err: unknown) => {
    process.stderr.write(`seed failed: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 1
  })
  .finally(() => void db.$disconnect())
