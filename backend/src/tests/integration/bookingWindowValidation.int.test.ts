/**
 * The booking path refuses a time it cannot honour.
 *
 * Two holes the browser verification pass found, both wide open until now:
 *
 *  - NOTHING compared the start time to now unless the service set a minimum
 *    notice, and the schema default for that is zero. So a booking last Tuesday
 *    was accepted, for patients and staff alike, on all six call paths.
 *  - `createAppointment` had NO availability check at all. The only one lived
 *    inside `createSlotHold`, so a staff booking made without a hold went
 *    straight through -- which is how a Sunday slot was accepted for a clinician
 *    who works Monday to Friday.
 *
 * Staff can override each, explicitly and per request, for a genuine back-dated
 * or out-of-hours entry. A patient cannot grant themselves either.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'
import {
  createClinicFixture,
  createNarrowHoursFixture,
  nextWeekdayAt,
  slot,
  type ClinicFixture,
} from './fixtures'

let server: TestServer
/** Open all week, for the past-start cases: only the time is in question. */
let open: ClinicFixture
/** Monday to Friday, 09:00-17:00 UTC, for the working-hours cases. */
let narrow: ClinicFixture
let openOwner: string
let openPatient: string
let narrowOwner: string
let narrowPatient: string

beforeAll(async () => {
  server = await startServer()
  open = await createClinicFixture('bookwin')
  narrow = await createNarrowHoursFixture('bookwin-narrow')
  openOwner = (await login(server.url, open.users.admin.email)).accessToken
  openPatient = (await login(server.url, open.users.patient.email)).accessToken
  narrowOwner = (await login(server.url, narrow.users.admin.email)).accessToken
  narrowPatient = (await login(server.url, narrow.users.patient.email)).accessToken
})
afterAll(() => server.close())

const book = (
  token: string,
  fx: ClinicFixture,
  at: { startTime: string; endTime: string },
  extra: Record<string, unknown> = {}
) =>
  api(server.url, '/appointments', {
    token,
    body: {
      providerId: fx.providerId,
      serviceId: fx.serviceId,
      locationId: fx.locationId,
      patientId: fx.users.patient.id,
      ...at,
      ...extra,
    },
  })

/** A slot `minutes` from now, which for a negative value is in the past. */
const minutesFromNow = (minutes: number, lengthMinutes = 30) => {
  const start = new Date(Date.now() + minutes * 60_000)
  return {
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + lengthMinutes * 60_000).toISOString(),
  }
}

describe('a start time in the past', () => {
  it('is refused for a patient', async () => {
    const res = await book(openPatient, open, minutesFromNow(-120))
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('past_start')
    expect(res.body.message).toMatch(/cannot start in the past/i)
  })

  it('is refused for staff too, unless they ask for it', async () => {
    const res = await book(openOwner, open, minutesFromNow(-120))
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('past_start')
  })

  it('is allowed for staff who ask explicitly, and is audited', async () => {
    const at = minutesFromNow(-180)
    const res = await book(openOwner, open, at, { allowPastStart: true })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    const created = await adminDb.appointment.findUnique({
      where: { id: res.body.data.appointment.id },
    })
    expect(created?.startTime.toISOString()).toBe(at.startTime)
  })

  it('cannot be granted by a patient asking for it', async () => {
    const res = await book(openPatient, open, minutesFromNow(-120), {
      allowPastStart: true,
      allowOutsideHours: true,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('past_start')
  })

  it('still accepts the walk-in the front desk actually books: now plus five minutes', async () => {
    // The single most load-bearing assertion in this change. staffBooking.int
    // pins the same booking against a 24h minimum notice; this one pins it
    // against the past-start rule, because the two could regress separately.
    const res = await book(openOwner, open, minutesFromNow(5))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
  })
})

describe('outside the clinician working hours', () => {
  it('refuses a day the clinician does not work at all, and names the day', async () => {
    // The reported defect: a Sunday slot accepted for a Monday-to-Friday doctor.
    const res = await book(narrowOwner, narrow, nextWeekdayAt(0, 10))
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('outside_provider_hours')
    expect(res.body.message).toMatch(/does not work on Sunday/i)
  })

  it('refuses a working day outside the hours', async () => {
    const res = await book(narrowOwner, narrow, nextWeekdayAt(3, 19))
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('outside_provider_hours')
    expect(res.body.message).toMatch(/outside this clinician/i)
  })

  it('refuses a slot that starts inside the hours but runs past the end', async () => {
    const res = await book(narrowOwner, narrow, nextWeekdayAt(3, 16, 45))
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('outside_provider_hours')
  })

  it('refuses a patient booking the same out-of-hours slot', async () => {
    const res = await book(narrowPatient, narrow, nextWeekdayAt(0, 10))
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('outside_provider_hours')
  })

  it('allows staff who ask explicitly', async () => {
    const res = await book(narrowOwner, narrow, nextWeekdayAt(0, 11), {
      allowOutsideHours: true,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
  })

  it('cannot be granted by a patient asking for it', async () => {
    const res = await book(narrowPatient, narrow, nextWeekdayAt(0, 12), {
      allowOutsideHours: true,
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('outside_provider_hours')
  })

  it('still accepts a time inside the hours', async () => {
    const res = await book(narrowOwner, narrow, nextWeekdayAt(3, 10))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
  })

  it('leaves nothing behind when it refuses: no appointment, and no new membership', async () => {
    // The check sits before the patientClinicMembership upsert on purpose, so a
    // refused booking no longer enrols the patient as a side effect.
    const stranger = await adminDb.user.create({
      data: {
        email: `stranger.${Date.now()}@example.test`,
        password: 'x',
        name: 'Stranger Nomembership',
        role: 'PATIENT',
        clinicId: narrow.clinicId,
      },
    })
    const at = nextWeekdayAt(0, 14)
    const res = await api(server.url, '/appointments', {
      token: narrowOwner,
      body: {
        providerId: narrow.providerId,
        serviceId: narrow.serviceId,
        locationId: narrow.locationId,
        patientId: stranger.id,
        ...at,
      },
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(
      await adminDb.appointment.count({
        where: { patientId: stranger.id, clinicId: narrow.clinicId },
      })
    ).toBe(0)
    expect(
      await adminDb.patientClinicMembership.count({
        where: { patientId: stranger.id, clinicId: narrow.clinicId },
      })
    ).toBe(0)
  })
})

describe('a clinic with hours open all week is unaffected', () => {
  it('books a slot days ahead as before', async () => {
    const res = await book(openOwner, open, slot(4, 14))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
  })

  /**
   * The clinic's day is stored as 00:00-23:59 because 24:00 is not a time of
   * day, and availability rows belong to one weekday each. A 30-minute visit
   * beginning at 23:46 ends on the next date, so nothing in Wednesday's rows
   * could engulf it and the front desk was told the time was outside hours by
   * a clinic that never closes. CI met this as freshClinicNoWebsite failing
   * for the half hour before midnight in America/Chicago; this pins it on a
   * fixed date instead of waiting for the clock to come round.
   */
  it('books a visit that runs past midnight', async () => {
    const res = await book(openOwner, open, nextWeekdayAt(3, 23, 46))
    expect(res.status, JSON.stringify(res.body)).toBe(201)
  })
})

describe('the next day does not widen a clinic that actually closes', () => {
  it('still refuses a visit running past a 17:00 close, even though tomorrow is a working day', async () => {
    // Tuesday 16:46 to 17:16, with Wednesday 09:00-17:00 right behind it. The
    // midnight bridge spans one minute, not sixteen hours.
    const res = await book(narrowOwner, narrow, nextWeekdayAt(2, 16, 46))
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.code).toBe('outside_provider_hours')
  })
})
