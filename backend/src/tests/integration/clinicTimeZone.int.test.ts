/**
 * F20: the clinic's own time zone.
 *
 * Before this, the only zone in the schema was Location.timezone, and the
 * frontend printed every staff time in NEXT_PUBLIC_DISPLAY_TIMEZONE or, unset
 * (which it is), the zone of the laptop reading the page, with nothing saying
 * so. That is what Khush reported.
 *
 * What has to hold:
 *  - the practice details form, which is where an owner actually sets a zone,
 *    moves the clinic's zone with it;
 *  - a clinic that has deliberately chosen another zone is not dragged back
 *    by a later edit to the location;
 *  - the session carries the zone, so the first dashboard render knows it;
 *  - an invalid zone is refused rather than silently falling back.
 */
import crypto from 'crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, api, login, startServer, type TestServer } from './helpers'

const PASSWORD = 'SyntheticPass!234'

let server: TestServer

interface Owner {
  clinicId: string
  token: string
  email: string
}

async function signUpClinic(): Promise<Owner> {
  const sub = `tz${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`
  const email = `owner.${sub}@example.test`
  const res = await api(server.url, '/tenants/signup', {
    body: {
      clinicName: `Synthetic Zone Clinic ${sub}`,
      clinicEmail: `clinic.${sub}@example.test`,
      subdomain: sub,
      ownerName: 'Olivia Owner',
      ownerEmail: email,
      password: PASSWORD,
      plan: 'GROWTH',
    },
  })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  const { accessToken } = await login(server.url, email, PASSWORD)
  return { clinicId: res.body.data.clinicId as string, token: accessToken, email }
}

const savePracticeTimezone = (owner: Owner, timezone: string) =>
  api(server.url, '/onboarding/application/practice', {
    method: 'PUT',
    token: owner.token,
    body: {
      legalName: 'Synthetic Wellness LLC',
      dba: 'Synthetic Wellness',
      practiceType: 'MED_SPA',
      providerCount: 2,
      locationCount: 1,
      addressLine1: '100 Test Street',
      city: 'Testville',
      state: 'tx',
      postalCode: '75001',
      timezone,
      primaryContactName: 'Olivia Owner',
      primaryContactEmail: 'olivia@example.test',
      primaryContactPhone: '555-0101',
      accountsPayableName: 'Paula Payable',
      accountsPayableEmail: 'ap@example.test',
      mailingSameAsPrimary: true,
      noNpi: true,
      federalTaxId: '12-3456789',
      licenseNumber: 'TX-12345',
      licenseState: 'TX',
      estimatedSeats: 5,
    },
  })

const clinicRow = (clinicId: string) =>
  adminDb.clinic.findUniqueOrThrow({ where: { id: clinicId } })

beforeAll(async () => {
  server = await startServer()
})
afterAll(async () => {
  await server?.close()
})

describe("the clinic's time zone", () => {
  it('follows the zone the owner gives in the practice details', async () => {
    const owner = await signUpClinic()
    const res = await savePracticeTimezone(owner, 'America/Chicago')
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    expect((await clinicRow(owner.clinicId)).timezone).toBe('America/Chicago')

    // And it keeps following a later correction, because an owner setting one
    // zone means "this is our time", not "our hours are Central but the
    // screens are something else".
    const again = await savePracticeTimezone(owner, 'America/Denver')
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    expect((await clinicRow(owner.clinicId)).timezone).toBe('America/Denver')
  })

  it('stops following once the clinic has deliberately chosen another zone', async () => {
    const owner = await signUpClinic()
    expect((await savePracticeTimezone(owner, 'America/Chicago')).status).toBe(200)

    const chosen = await api(server.url, '/clinics/current', {
      method: 'PUT',
      token: owner.token,
      body: { timezone: 'Asia/Kolkata' },
    })
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200)
    expect((await clinicRow(owner.clinicId)).timezone).toBe('Asia/Kolkata')

    // The location's own hours still move; the staff screens do not.
    expect((await savePracticeTimezone(owner, 'America/Los_Angeles')).status).toBe(200)
    const after = await clinicRow(owner.clinicId)
    expect(after.timezone).toBe('Asia/Kolkata')
    const location = await adminDb.location.findFirstOrThrow({
      where: { clinicId: owner.clinicId },
    })
    expect(location.timezone).toBe('America/Los_Angeles')
  })

  it('refuses a zone that is not a zone', async () => {
    const owner = await signUpClinic()
    const res = await api(server.url, '/clinics/current', {
      method: 'PUT',
      token: owner.token,
      body: { timezone: 'Mars/Olympus_Mons' },
    })
    expect(res.status).toBe(400)
  })

  it('travels with the session, so the first dashboard render knows it', async () => {
    const owner = await signUpClinic()
    expect((await savePracticeTimezone(owner, 'America/Chicago')).status).toBe(200)

    const me = await api(server.url, '/auth/me', { token: owner.token })
    expect(me.status, JSON.stringify(me.body)).toBe(200)
    expect(me.body.data.user.clinic.timezone).toBe('America/Chicago')
    // The launch location travels too, as the fallback for a clinic with no
    // zone of its own.
    expect(me.body.data.user.clinic.locations?.[0]?.timezone).toBe('America/Chicago')

    // And on a fresh sign-in, which builds the same payload separately.
    const signedIn = await api(server.url, '/auth/login', {
      body: { email: owner.email, password: PASSWORD },
    })
    expect(signedIn.status, JSON.stringify(signedIn.body)).toBe(200)
    expect(signedIn.body.data.user.clinic.timezone).toBe('America/Chicago')
  })
})
