/**
 * The visits section 9 of the F6/F7/F9 walkthrough asks you to open.
 *
 * `npx prisma db seed` builds the Demo Clinic, its logins, two providers, the
 * storefront catalogue and the onboarding form template, but NO appointments,
 * no patient entitlements, no notes and no form answers. So the manual guide,
 * which tells the tester to open "an appointment for a patient with a
 * membership and a wellness package" and to record an in-person visit, cannot
 * be walked as written. This fills exactly that gap and leaves
 * `prisma db seed` untouched.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:55432/mf_manual_f6f7f9 \
 *     npx ts-node --transpile-only scripts/seed-f6f7f9-visits.ts
 *
 * Flags:
 *   --refresh   delete what this script made and recreate it at today's date
 *               (what you want on day two, when "today" has moved on)
 *
 * The superuser URL is required for the same reason `prisma db seed` needs it:
 * these are clinic-scoped tables and there is no clinic context to satisfy RLS.
 *
 * TWO CLIENTS, ON PURPOSE. Unlike seed-f2f3-visits.ts, this script has to write
 * VisitRecord.assessment/plan and FormResponse.responses, and both are in
 * ENCRYPTED_FIELDS. A plain PrismaClient does NOT encrypt, so writing them with
 * one would store plaintext where the app expects an `fle:v1:` envelope and the
 * read path would throw. Writes therefore go through the app's extended client
 * (src/config/prisma), which seals on the way in. That same client refuses hard
 * deletes on Appointment, VisitRecord and FormResponse
 * (HARD_DELETE_PROTECTED_MODELS), which is correct for the API and useless for
 * a --refresh, so the deletes use a plain client. Nothing else does.
 *
 * WHAT IT DELIBERATELY DOES NOT DO. The onboarding answers below carry no
 * `recordingConsent__consentShown` key, because only formService.submitResponse
 * stamps one and this writes the row directly. That is the point: Anika and Maya
 * exercise F9's fallback to the template's current wording, the way every
 * pre-F9 response in a real database will, while Rohan is left with no
 * onboarding answers at all so the F9 walk has somebody to submit as through
 * the UI and get a real snapshot. Do not "fix" this by adding the key.
 */
import * as argon2 from 'argon2'
import { Prisma, PrismaClient } from '@prisma/client'
import { DateTime } from 'luxon'

import appDb from '../src/config/prisma'
import { withTenantBypass } from '../src/config/tenantContext'
import { RECORDING_CONSENT_FIELD_ID } from '../src/config/defaultPatientForms'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'host.docker.internal'])
const MARKER = '[f6f7f9]'
const PASSWORD = 'test1234'

/** Refuse anything that is not plainly a local development database. */
export function assertLocalTarget(databaseUrl: string | undefined): void {
  if (!databaseUrl) throw new Error('DATABASE_URL is not set')
  let host: string
  try {
    host = new URL(databaseUrl).hostname
  } catch {
    throw new Error('DATABASE_URL is not a URL')
  }
  if (LOCAL_HOSTS.has(host)) return
  if (process.env.ALLOW_REMOTE_SEED === '1') return
  throw new Error(
    `Refusing to seed ${host}: this script is for a local throwaway database. ` +
      'Set ALLOW_REMOTE_SEED=1 only if you are certain.'
  )
}

type PatientKey = 'anika' | 'maya'

export interface PlannedVisit {
  key: string
  patient: PatientKey
  mode: 'IN_PERSON' | 'VIRTUAL'
  start: Date
  end: Date
  purpose: string
}

/**
 * The four situations the F6/F7/F9 walk needs, as instants in the clinic's zone.
 *
 * All four are Dr. Chen's and must not overlap each other OR the five that
 * seed-f2f3-visits.ts puts at 10:00, 14:00 and 15:15, because the database's
 * Appointment_provider_no_overlap exclusion constraint forbids one clinician
 * overlapping themselves and both seeders are expected to have been run.
 * 11:00, 11:45, 13:00 and 16:00 (30 minutes each) are clear of those and of
 * one another.
 */
export function planVisits(now: Date, timezone: string): PlannedVisit[] {
  const today = DateTime.fromJSDate(now, { zone: timezone }).startOf('day')
  const visit = (
    key: string,
    patient: PatientKey,
    mode: 'IN_PERSON' | 'VIRTUAL',
    hour: number,
    minute: number,
    purpose: string
  ): PlannedVisit => {
    const when = today.set({ hour, minute })
    return {
      key,
      patient,
      mode,
      start: when.toJSDate(),
      end: when.plus({ minutes: 30 }).toJSDate(),
      purpose,
    }
  }

  return [
    visit(
      'f6-rich',
      'anika',
      'IN_PERSON',
      11,
      0,
      'F6: the full rail. Entitlements badge, visit summary, intake answers, invoice at the foot'
    ),
    visit(
      'f7-silent',
      'anika',
      'IN_PERSON',
      11,
      45,
      'F7: start recording here and say nothing. Prompt at ~1 min, auto-end 20 s later'
    ),
    visit(
      'f6-declined',
      'maya',
      'IN_PERSON',
      13,
      0,
      'F6: recording declined AND in person, so the room link goes and the manual note leads'
    ),
    visit(
      'f6-declined-virtual',
      'maya',
      'VIRTUAL',
      16,
      0,
      'F6: recording declined but VIRTUAL, so the room link stays. The deliberate deviation'
    ),
  ]
}

/** The onboarding answers a seeded patient is given. No snapshot key: see the header. */
function onboardingAnswers(consent: 'yes' | 'no'): Record<string, unknown> {
  return {
    existingConditions: 'yes',
    existingConditions__followUp: ['hypertension'],
    medications: 'Lisinopril 10mg daily.',
    allergies: 'Penicillin (rash).',
    [RECORDING_CONSENT_FIELD_ID]: consent,
  }
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo visits in production')
  }
  assertLocalTarget(process.env.DATABASE_URL)

  // Deletes only. Every write goes through appDb so sealed columns are sealed.
  const plainDb = new PrismaClient()
  try {
    await withTenantBypass('seed:f6f7f9-manual-testing', () => seed(plainDb))
  } finally {
    await plainDb.$disconnect()
    await appDb.$disconnect()
  }
}

/**
 * The whole body runs inside withTenantBypass because a seeding script has no
 * authenticated request and therefore no tenant context, and the guard treats a
 * missing context as a violation even when the query names the right clinic
 * (assertTenantScope: `if (!ctx || ...)`). This is NOT the misuse the helper's
 * doc warns about: every query below still carries an explicit clinicId, so the
 * guard would pass the moment a context existed. The bypass supplies the
 * context, it does not excuse an unscoped query.
 */
async function seed(plainDb: PrismaClient): Promise<void> {
  const refresh = process.argv.includes('--refresh')

  const tenant = await appDb.tenant.findUnique({ where: { slug: 'demo' } })
  if (!tenant) throw new Error('No "demo" tenant. Run `npx prisma db seed` first.')
  const clinic = await appDb.clinic.findFirst({ where: { tenantId: tenant.id } })
  if (!clinic) {
    // RLS FILTERS rather than raising, so connecting as the app role makes the
    // clinic simply invisible rather than producing a privilege error. That
    // reads as "no clinic", which sends the tester off to re-seed a database
    // that is already fine, so name the real cause here.
    throw new Error(
      'The demo tenant has no visible clinic. Either the seed has not run, or ' +
        'this is connected as the app role and row-level security is hiding it: ' +
        'this script needs the SUPERUSER DATABASE_URL.'
    )
  }

  const location = await appDb.location.findFirst({
    where: { clinicId: clinic.id, isActive: true },
  })
  if (!location) throw new Error('The demo clinic has no location. Re-run `npx prisma db seed`.')
  const service = await appDb.service.findFirst({
    where: { clinicId: clinic.id, isActive: true },
    orderBy: { name: 'asc' },
  })
  if (!service) throw new Error('The demo clinic has no service. Re-run `npx prisma db seed`.')

  const chen = await appDb.provider.findFirst({ where: { clinicId: clinic.id, lastName: 'Chen' } })
  if (!chen) throw new Error('No provider "Chen" in the demo clinic. Re-run the seed.')

  const template = await appDb.formTemplate.findFirst({
    where: { clinicId: clinic.id, kind: 'ONBOARDING', isActive: true },
    select: { id: true },
  })
  if (!template) {
    throw new Error(
      'The demo clinic has no active ONBOARDING form template. Re-run `npx prisma db seed`.'
    )
  }

  // Patients. Anika comes from the seed. Maya is this script's: she is the
  // one who declined recording, which is a property of the patient's
  // onboarding answer and not of any one appointment, so the F6 declined
  // branch cannot be shown with Anika without taking her consent away and
  // breaking F7's visit at the same time.
  const anika = await appDb.user.findFirst({
    where: { email: 'patient@medoflow.test', role: 'PATIENT' },
  })
  if (!anika) throw new Error('No patient@medoflow.test. Run `npx prisma db seed` first.')

  const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id })
  const maya = await appDb.user.upsert({
    where: { email: 'patient.three@medoflow.test' },
    update: { isActive: true },
    create: {
      email: 'patient.three@medoflow.test',
      password: hash,
      name: 'Maya Rao',
      role: 'PATIENT',
      clinicId: clinic.id,
      isActive: true,
    },
  })
  // Rohan is created with no onboarding answers on purpose: he is who the F9
  // walk submits the reworded form as, so the per-response snapshot is
  // written by submitResponse and not faked here.
  const rohan = await appDb.user.upsert({
    where: { email: 'patient.two@medoflow.test' },
    update: { isActive: true },
    create: {
      email: 'patient.two@medoflow.test',
      password: hash,
      name: 'Rohan Mehta',
      role: 'PATIENT',
      clinicId: clinic.id,
      isActive: true,
    },
  })

  const patients: Record<PatientKey, string> = { anika: anika.id, maya: maya.id }
  for (const patientId of [anika.id, maya.id, rohan.id]) {
    const existing = await appDb.patientClinicMembership.findFirst({
      where: { clinicId: clinic.id, patientId },
    })
    if (!existing) {
      await appDb.patientClinicMembership.create({ data: { clinicId: clinic.id, patientId } })
    }
  }

  if (refresh) {
    // Plain client: the app client refuses a hard delete on all three of
    // these (HARD_DELETE_PROTECTED_MODELS). Deleting the appointment cascades
    // to its VisitRecord, so the note goes with it.
    const visits = await plainDb.appointment.deleteMany({
      where: { clinicId: clinic.id, notes: { startsWith: MARKER } },
    })
    const answers = await plainDb.formResponse.deleteMany({
      where: {
        clinicId: clinic.id,
        templateId: template.id,
        patientId: { in: [anika.id, maya.id] },
      },
    })
    const packs = await plainDb.patientPackage.deleteMany({
      where: { clinicId: clinic.id, patientId: anika.id },
    })
    const subs = await plainDb.patientSubscription.deleteMany({
      where: { clinicId: clinic.id, patientId: anika.id },
    })
    process.stdout.write(
      `Removed ${visits.count} visit(s), ${answers.count} onboarding answer(s), ` +
        `${packs.count} package(s) and ${subs.count} subscription(s) from a previous run.\n`
    )
  }

  const rows: string[] = []
  const note = (what: string, state: string, detail = '') =>
    rows.push([what.padEnd(22), state.padEnd(8), detail].join('  '))

  // ---------------------------------------------------------------- answers
  // Anika consents, Maya declines. This is what the room's consent gate and
  // F6's declined branch both read, through getOnboardingStatus.
  for (const [key, patientId, consent] of [
    ['anika', anika.id, 'yes'],
    ['maya', maya.id, 'no'],
  ] as const) {
    const existing = await appDb.formResponse.findFirst({
      where: { clinicId: clinic.id, templateId: template.id, patientId },
      select: { id: true },
    })
    if (existing) {
      note(`onboarding: ${key}`, 'present', `consent ${consent}`)
      continue
    }
    await appDb.formResponse.create({
      data: {
        clinicId: clinic.id,
        templateId: template.id,
        patientId,
        responses: onboardingAnswers(consent) as Prisma.InputJsonValue,
      },
    })
    note(`onboarding: ${key}`, 'created', `consent ${consent}`)
  }

  // ----------------------------------------------------------- entitlements
  // F6 collapses these into the badge beside the patient's name, so the walk
  // needs a patient who has both a membership AND packages with sessions
  // left: a bare membership would not show that the packages survived the
  // move out of the rail.
  const membership = await appDb.membership.findFirst({
    where: { clinicId: clinic.id, isActive: true },
    orderBy: { monthlyPrice: 'desc' },
  })
  if (!membership) {
    throw new Error('The demo clinic has no membership. Re-run `npx prisma db seed`.')
  }
  const existingSub = await appDb.patientSubscription.findFirst({
    where: { clinicId: clinic.id, patientId: anika.id, membershipId: membership.id },
  })
  if (!existingSub) {
    await appDb.patientSubscription.create({
      data: {
        clinicId: clinic.id,
        patientId: anika.id,
        membershipId: membership.id,
        status: 'ACTIVE',
        currentPeriodStart: DateTime.now().minus({ days: 10 }).toJSDate(),
        currentPeriodEnd: DateTime.now().plus({ days: 20 }).toJSDate(),
        cancelAtPeriodEnd: false,
      },
    })
  }
  note('membership: anika', existingSub ? 'present' : 'created', membership.name)

  const catalogue = await appDb.package.findMany({
    where: { clinicId: clinic.id, isActive: true },
    orderBy: { name: 'asc' },
    take: 2,
  })
  if (catalogue.length === 0) {
    throw new Error('The demo clinic has no packages. Re-run `npx prisma db seed`.')
  }
  // Two packages with different amounts left, so the panel has to show a
  // count per package rather than one number for all of them. The second is
  // down to its last session, which is the number a clinician actually acts on.
  const used = [3, 4]
  for (const [i, pkg] of catalogue.entries()) {
    const total = pkg.totalSessions ?? 10
    const usedSessions = Math.min(used[i] ?? 0, Math.max(total - 1, 0))
    const existing = await appDb.patientPackage.findFirst({
      where: { clinicId: clinic.id, patientId: anika.id, packageId: pkg.id },
    })
    if (!existing) {
      await appDb.patientPackage.create({
        data: {
          clinicId: clinic.id,
          patientId: anika.id,
          packageId: pkg.id,
          status: 'ACTIVE',
          totalSessions: total,
          usedSessions,
          expiresAt: DateTime.now().plus({ days: 120 }).toJSDate(),
        },
      })
    }
    note(
      `package: ${pkg.name.slice(0, 12)}`,
      existing ? 'present' : 'created',
      `${total - usedSessions} of ${total} left`
    )
  }

  // ---------------------------------------------------------------- visits
  const planned = planVisits(new Date(), location.timezone)
  const created: Record<string, string> = {}

  for (const v of planned) {
    const notes = `${MARKER} ${v.key} - ${v.purpose}`
    // No natural unique key on Appointment, so find-or-create on the marker,
    // the same way seed-f2f3-visits.ts and demoStock tag their own rows.
    const existing = await appDb.appointment.findFirst({
      where: {
        clinicId: clinic.id,
        providerId: chen.id,
        notes: { startsWith: `${MARKER} ${v.key}` },
      },
    })
    let id = existing?.id
    if (!existing) {
      const row = await appDb.appointment.create({
        data: {
          clinicId: clinic.id,
          providerId: chen.id,
          serviceId: service.id,
          patientId: patients[v.patient],
          locationId: location.id,
          startTime: v.start,
          endTime: v.end,
          timezone: location.timezone,
          mode: v.mode,
          priceAtBooking: new Prisma.Decimal(service.defaultPrice),
          ...(service.disciplineId ? { disciplineId: service.disciplineId } : {}),
          bookingSource: 'FRONT_DESK',
          // CONFIRMED, not COMPLETED: a status outside CONSULTATION_OPEN_STATUSES
          // makes the room answer 400 invalid_state, and every visit here is
          // meant to be openable.
          status: 'CONFIRMED',
          notes,
          // Belt and braces beside Anika's onboarding Yes, so the room never
          // stops to ask for consent in the middle of the F7 walk. Maya's
          // visits get nothing: her No is the whole point of them.
          ...(v.patient === 'anika' ? { aiScribeConsentGrantedAt: new Date() } : {}),
        },
      })
      id = row.id
    }
    created[v.key] = id as string
    const local = DateTime.fromJSDate(v.start, { zone: location.timezone })
    note(
      v.key,
      existing ? 'present' : 'created',
      `${local.toFormat('ccc dd LLL HH:mm')}  ${v.mode.padEnd(9)} ${v.patient}`
    )
  }

  // ------------------------------------------------------------------ note
  // F6's new top-of-rail card reads this visit's assessment and plan, so
  // without a note the card can only ever show its empty state.
  const richId = created['f6-rich']
  const haveNote = await appDb.visitRecord.findFirst({
    where: { appointmentId: richId },
    select: { id: true },
  })
  if (!haveNote) {
    await appDb.visitRecord.create({
      data: {
        clinicId: clinic.id,
        appointmentId: richId,
        providerId: chen.id,
        patientId: anika.id,
        locationId: location.id,
        serviceId: service.id,
        ...(service.disciplineId ? { disciplineId: service.disciplineId } : {}),
        status: 'DRAFT',
        subjective: 'Reports two weeks of intermittent lower back pain after lifting at home.',
        objective:
          'BP 128/82. Lumbar flexion mildly limited. No midline tenderness, no neurological deficit.',
        assessment:
          'Mechanical lower back pain, no red flags. Hypertension stable on current dose.',
        plan: 'Physiotherapy referral, continue lisinopril 10mg, review in four weeks. Safety netted for new numbness or bladder change.',
      },
    })
  }
  note('note on f6-rich', haveNote ? 'present' : 'created', 'assessment and plan')

  process.stdout.write(
    `\nDemo Clinic ${clinic.id}, times in ${location.timezone}:\n\n${rows.join('\n')}\n\n` +
      `Sign in as doctor@medoflow.test / ${PASSWORD} (Dr. Evelyn Chen) and walk section 9 of\n` +
      'development-log-docs/f6-f7-f9-consult-ux-WALKTHROUGH-AND-VERIFICATION.md.\n\n' +
      `  F6  the rail, the badge and the invoice   -> f6-rich, 11:00\n` +
      `  F6  recording declined, room link gone    -> f6-declined, 13:00\n` +
      `  F6  declined but virtual, room link stays -> f6-declined-virtual, 16:00\n` +
      `  F7  record and say nothing                -> f7-silent, 11:45\n` +
      `  F9  submit the reworded form as a patient -> patient.two@medoflow.test (no answers yet)\n\n` +
      'Re-run with --refresh tomorrow to move "today" along.\n'
  )
}

if (require.main === module) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    // The one failure a tester will actually hit: the app role cannot see these
    // tables, so say which URL is wanted instead of printing a Prisma stack.
    if (/denied|P2010|42501/i.test(message)) {
      process.stderr.write(
        `${message}\n\nThis script needs the SUPERUSER DATABASE_URL, not the app role.\n`
      )
    } else {
      process.stderr.write(`${message}\n`)
    }
    process.exit(1)
  })
}
