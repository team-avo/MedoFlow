/**
 * The visits §11 of the F2/F3 walkthrough asks you to open.
 *
 * `npx prisma db seed` builds the Demo Clinic, its five @medoflow.test logins,
 * two providers, a location, a discipline and four services -- but NO
 * appointments at all. So the manual guide, which tells the tester to open
 * "Dr. Chen's seeded visits", a today visit and yesterday's, could not be walked
 * as written. This fills exactly that gap and leaves `prisma db seed` untouched.
 *
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:55432/mf_manual_f2f3 \
 *     npx ts-node --transpile-only scripts/seed-f2f3-visits.ts
 *
 * Flags:
 *   --refresh         delete the visits this script made and recreate them at
 *                     today/yesterday (what you want on day two)
 *   --open-weekends   also open Sat/Sun availability for both providers, so the
 *                     follow-up booking leg can be walked at a weekend
 *
 * The superuser URL is required for the same reason `prisma db seed` needs it:
 * these are clinic-scoped tables and there is no clinic context to satisfy RLS.
 *
 * HARD RULE: this runs on a plain PrismaClient, which does NOT encrypt. It may
 * therefore write only tables with no sealed columns. Appointment is not in
 * ENCRYPTED_FIELDS, so appointments are fine -- but VisitRecord,
 * ConsultationSession and FollowUpProposal are, and writing them here would
 * store plaintext where the app expects an `fle:v1:` envelope. If a future
 * version needs a pre-filled note it must import ../src/config/prisma instead of
 * constructing its own client. User.phone is sealed too, hence no phone below.
 */
import * as argon2 from 'argon2'
import { Prisma, PrismaClient } from '@prisma/client'
import { DateTime } from 'luxon'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'host.docker.internal'])
const MARKER = '[f2f3]'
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

export interface PlannedVisit {
  key: string
  /** 'chen' or 'patel'; resolved to a real Provider at run time. */
  provider: 'chen' | 'patel'
  /** 'anika' or 'rohan'; the collision pair must not share a patient. */
  patient: 'anika' | 'rohan'
  start: Date
  end: Date
  purpose: string
}

/**
 * The four situations §11 needs, as instants in the clinic's own zone.
 *
 * Dr. Chen's three visits today are 10:00, 14:00 and 15:15 and must not overlap:
 * the database's Appointment_provider_no_overlap exclusion constraint forbids
 * one clinician overlapping themselves, so a careless edit here fails at insert
 * rather than silently. 10:00+30m, 14:00+30m and 15:15+30m are clear of each
 * other with hours to spare.
 */
export function planVisits(now: Date, timezone: string): PlannedVisit[] {
  const today = DateTime.fromJSDate(now, { zone: timezone }).startOf('day')
  const at = (day: DateTime, hour: number, minute = 0) => day.set({ hour, minute })
  const visit = (
    key: string,
    provider: 'chen' | 'patel',
    patient: 'anika' | 'rohan',
    when: DateTime,
    purpose: string
  ): PlannedVisit => ({
    key,
    provider,
    patient,
    start: when.toJSDate(),
    end: when.plus({ minutes: 30 }).toJSDate(),
    purpose,
  })

  return [
    visit(
      'today-room',
      'chen',
      'anika',
      at(today, 10),
      'the consultation room opens, and the scribe demo runs here'
    ),
    visit(
      'yesterday-locked',
      'chen',
      'anika',
      at(today.minus({ days: 1 }), 10),
      'the past-visit lock: Consultation closed, and the API refuses to start a session'
    ),
    visit(
      'collision-chen',
      'chen',
      'anika',
      at(today, 14),
      'half of the same-slot pair: both must draw, side by side'
    ),
    visit(
      'collision-patel',
      'patel',
      'rohan',
      at(today, 14),
      'the other half: a different clinician AND a different patient, or the DB refuses it'
    ),
    visit(
      'off-boundary',
      'chen',
      'anika',
      at(today, 15, 15),
      'a visit off the half-hour boundary still draws in the right place'
    ),
  ]
}

async function main(): Promise<void> {
  const refresh = process.argv.includes('--refresh')
  const openWeekends = process.argv.includes('--open-weekends')

  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo visits in production')
  }
  assertLocalTarget(process.env.DATABASE_URL)

  const db = new PrismaClient()
  try {
    // The target is resolved from the seeded demo tenant and nowhere else: there
    // is deliberately no --clinic flag, so this cannot be aimed at real data.
    const tenant = await db.tenant.findUnique({ where: { slug: 'demo' } })
    if (!tenant) throw new Error('No "demo" tenant. Run `npx prisma db seed` first.')
    const clinic = await db.clinic.findFirst({ where: { tenantId: tenant.id } })
    if (!clinic) {
      // Row-level security FILTERS rather than raising, so connecting as the app
      // role makes the clinic simply invisible rather than producing a privilege
      // error. That reads as "no clinic", which sends the tester off to re-seed
      // a database that is already fine, so name the real cause here.
      throw new Error(
        'The demo tenant has no visible clinic. Either the seed has not run, or ' +
          'this is connected as the app role and row-level security is hiding it: ' +
          'this script needs the SUPERUSER DATABASE_URL (see §11.7 of the F2/F3 walkthrough).'
      )
    }

    const location = await db.location.findFirst({ where: { clinicId: clinic.id, isActive: true } })
    if (!location) throw new Error('The demo clinic has no location. Re-run `npx prisma db seed`.')
    const service = await db.service.findFirst({
      where: { clinicId: clinic.id, isActive: true },
      orderBy: { name: 'asc' },
    })
    if (!service) throw new Error('The demo clinic has no service. Re-run `npx prisma db seed`.')

    const findProvider = async (lastName: string) => {
      const p = await db.provider.findFirst({ where: { clinicId: clinic.id, lastName } })
      if (!p) throw new Error(`No provider "${lastName}" in the demo clinic. Re-run the seed.`)
      return p
    }
    const providers = {
      chen: await findProvider('Chen'),
      patel: await findProvider('Patel'),
    }

    // Patients. Anika comes from the seed; the collision needs a second one,
    // because an overlap for the SAME patient is refused by the booking rules
    // and the demo is meaningless with one patient anyway.
    const anika = await db.user.findFirst({
      where: { email: 'patient@medoflow.test', role: 'PATIENT' },
    })
    if (!anika) throw new Error('No patient@medoflow.test. Run `npx prisma db seed` first.')

    const hash = await argon2.hash(PASSWORD, { type: argon2.argon2id })
    const rohan = await db.user.upsert({
      where: { email: 'patient.two@medoflow.test' },
      update: { isActive: true },
      create: {
        email: 'patient.two@medoflow.test',
        password: hash,
        name: 'Rohan Mehta',
        role: 'PATIENT',
        clinicId: clinic.id,
        isActive: true,
        // No phone on purpose: User.phone is an encrypted column and this is a
        // plain client. See the header.
      },
    })
    for (const patientId of [anika.id, rohan.id]) {
      const existing = await db.patientClinicMembership.findFirst({
        where: { clinicId: clinic.id, patientId },
      })
      if (!existing) {
        await db.patientClinicMembership.create({ data: { clinicId: clinic.id, patientId } })
      }
    }

    if (refresh) {
      const gone = await db.appointment.deleteMany({
        where: { clinicId: clinic.id, notes: { startsWith: MARKER } },
      })
      process.stdout.write(`Removed ${gone.count} previously seeded [f2f3] visit(s).\n`)
    }

    const patients = { anika: anika.id, rohan: rohan.id }
    const planned = planVisits(new Date(), location.timezone)
    const rows: string[] = []

    for (const v of planned) {
      const provider = providers[v.provider]
      const notes = `${MARKER} ${v.key} - ${v.purpose}`
      // No natural unique key on Appointment, so find-or-create on the marker,
      // the same way demoStock tags its own rows.
      const existing = await db.appointment.findFirst({
        where: {
          clinicId: clinic.id,
          providerId: provider.id,
          notes: { startsWith: `${MARKER} ${v.key}` },
        },
      })
      let id = existing?.id
      if (!existing) {
        const created = await db.appointment.create({
          data: {
            clinicId: clinic.id,
            providerId: provider.id,
            serviceId: service.id,
            patientId: patients[v.patient],
            locationId: location.id,
            startTime: v.start,
            endTime: v.end,
            timezone: location.timezone,
            priceAtBooking: new Prisma.Decimal(service.defaultPrice),
            ...(service.disciplineId ? { disciplineId: service.disciplineId } : {}),
            bookingSource: 'FRONT_DESK',
            // CONFIRMED, not COMPLETED, even for yesterday's visit: a status
            // outside CONSULTATION_OPEN_STATUSES makes the room answer 400
            // invalid_state, whereas §11 is demonstrating the 403
            // consultation_window_closed refusal. Easy to get wrong.
            status: 'CONFIRMED',
            notes,
            // So the room does not stop to ask for consent mid-demo.
            ...(v.key === 'today-room' ? { aiScribeConsentGrantedAt: new Date() } : {}),
          },
        })
        id = created.id
      }
      const local = DateTime.fromJSDate(v.start, { zone: location.timezone })
      rows.push(
        [
          v.key.padEnd(18),
          `Dr. ${provider.lastName}`.padEnd(12),
          v.patient.padEnd(7),
          local.toFormat('ccc dd LLL HH:mm').padEnd(18),
          existing ? 'present' : 'created',
          id,
        ].join('  ')
      )
    }

    if (openWeekends) {
      for (const provider of Object.values(providers)) {
        const have = new Set(
          (
            await db.providerAvailability.findMany({
              where: { providerId: provider.id },
              select: { weekday: true },
            })
          ).map((a) => a.weekday)
        )
        for (const weekday of [0, 6]) {
          if (have.has(weekday)) continue
          await db.providerAvailability.create({
            data: {
              providerId: provider.id,
              locationId: location.id,
              weekday,
              startTime: '09:00',
              endTime: '17:00',
            },
          })
        }
      }
      process.stdout.write('Opened Saturday and Sunday availability for both providers.\n')
    }

    process.stdout.write(
      `\nDemo Clinic ${clinic.id}, times in ${location.timezone}:\n\n${rows.join('\n')}\n\n` +
        `Sign in as doctor@medoflow.test / ${PASSWORD} (Dr. Evelyn Chen) and walk §11 of\n` +
        'development-log-docs/f2-f3-calendar-and-appointments-WALKTHROUGH-AND-VERIFICATION.md.\n' +
        'Re-run with --refresh tomorrow to move "today" and "yesterday" along.\n'
    )
  } finally {
    await db.$disconnect()
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    // The one failure a tester will actually hit: the app role cannot see these
    // tables, so say which URL is wanted instead of printing a Prisma stack.
    if (/denied|P2010|42501/i.test(message)) {
      process.stderr.write(
        `${message}\n\nThis script needs the SUPERUSER DATABASE_URL, not the app role.\n` +
          'See §11.7 of the F2/F3 walkthrough.\n'
      )
    } else {
      process.stderr.write(`${message}\n`)
    }
    process.exit(1)
  })
}
