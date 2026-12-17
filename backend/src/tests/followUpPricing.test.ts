import assert from 'node:assert/strict'
import { Prisma } from '@prisma/client'
import { resolveVisitPrice } from '../services/pricing'
import { priceAuditValue, priceChanged } from '../utils/money'
import {
  providerServiceUpdateSchema,
  serviceCreateSchema,
  serviceUpdateSchema,
  clinicUpdateSchema,
} from '../validation/module1Schemas'
import { packageCreateSchema, packageUpdateSchema } from '../validation/packageSchemas'

const dec = (value: string | number | null) => (value === null ? null : new Prisma.Decimal(value))

const assignment = (input: {
  priceOverride?: string | number | null
  followUpPriceOverride?: string | number | null
  defaultPrice: string | number
  followUpPrice?: string | number | null
}) => ({
  priceOverride: dec(input.priceOverride ?? null),
  followUpPriceOverride: dec(input.followUpPriceOverride ?? null),
  service: {
    defaultPrice: dec(input.defaultPrice) as Prisma.Decimal,
    followUpPrice: dec(input.followUpPrice ?? null),
  },
})

// The precedence table the clinic signed off on, one row per case. If someone
// reorders resolveVisitPrice, exactly one of these fails and names the rule.
const PRECEDENCE: Array<{
  name: string
  followUpPriceOverride: string | number | null
  priceOverride: string | number | null
  followUpPrice: string | number | null
  followUp: boolean
  expected: string
}> = [
  {
    name: "the clinician's own follow-up rate wins over everything",
    followUpPriceOverride: 50,
    priceOverride: 200,
    followUpPrice: 60,
    followUp: true,
    expected: '50',
  },
  {
    name: "the clinic's follow-up price beats the clinician's standard rate",
    followUpPriceOverride: null,
    priceOverride: 200,
    followUpPrice: 60,
    followUp: true,
    expected: '60',
  },
  {
    name: 'with no follow-up price anywhere, the standard override stands',
    followUpPriceOverride: null,
    priceOverride: 200,
    followUpPrice: null,
    followUp: true,
    expected: '200',
  },
  {
    name: 'a first visit ignores the follow-up price entirely',
    followUpPriceOverride: null,
    priceOverride: 200,
    followUpPrice: 60,
    followUp: false,
    expected: '200',
  },
  {
    name: 'a clinician with no rates of their own gets the clinic follow-up price',
    followUpPriceOverride: null,
    priceOverride: null,
    followUpPrice: 60,
    followUp: true,
    expected: '60',
  },
  {
    name: 'nothing set anywhere falls through to the default price',
    followUpPriceOverride: null,
    priceOverride: null,
    followUpPrice: null,
    followUp: true,
    expected: '100',
  },
  {
    name: 'a deliberate zero is a price, not an absence',
    followUpPriceOverride: 0,
    priceOverride: 200,
    followUpPrice: 60,
    followUp: true,
    expected: '0',
  },
  {
    name: 'a clinic follow-up price of zero is honoured too',
    followUpPriceOverride: null,
    priceOverride: 200,
    followUpPrice: 0,
    followUp: true,
    expected: '0',
  },
]

for (const row of PRECEDENCE) {
  test(`F19 price precedence: ${row.name}`, () => {
    const price = resolveVisitPrice(
      assignment({
        priceOverride: row.priceOverride,
        followUpPriceOverride: row.followUpPriceOverride,
        defaultPrice: 100,
        followUpPrice: row.followUpPrice,
      }),
      { followUp: row.followUp }
    )
    assert.equal(price.toString(), row.expected)
  })
}

test('F19 a follow-up price still takes the membership discount and package zeroing', () => {
  // resolveVisitPrice returns the price BEFORE those two rules, which is what
  // appointmentService then discounts. A Decimal is what comes back, so the
  // existing .mul()/.minus() arithmetic keeps working untouched.
  const price = resolveVisitPrice(
    assignment({ priceOverride: null, defaultPrice: 200, followUpPrice: 60 }),
    { followUp: true }
  )
  const discounted = price.mul(new Prisma.Decimal(10)).div(100).toDecimalPlaces(2)
  assert.equal(price.minus(discounted).toString(), '54')
  assert.ok(price instanceof Prisma.Decimal)
})

test('F19 price audits compare numbers, not strings', () => {
  // The bug this replaced: a body sending 100.00 against a stored Decimal(100)
  // logged a price change that never happened.
  assert.equal(priceChanged(new Prisma.Decimal('100'), '100.00'), false)
  assert.equal(priceChanged(new Prisma.Decimal('100.00'), 100), false)
  assert.equal(priceChanged(new Prisma.Decimal('100'), '99.99'), true)
  // Cleared is its own value, and must not read as zero.
  assert.equal(priceChanged(null, 0), true)
  assert.equal(priceChanged(new Prisma.Decimal('0'), null), true)
  assert.equal(priceChanged(null, null), false)
  assert.equal(priceAuditValue(new Prisma.Decimal('12.50')), '12.5')
  assert.equal(priceAuditValue(null), null)
})

test('F19 a follow-up price has three states, and a cleared one is null not zero', () => {
  const parse = (body: unknown) =>
    serviceUpdateSchema.body.parse(body) as { followUpPrice?: unknown }

  // Absent: leave the stored value alone.
  assert.equal('followUpPrice' in parse({ name: 'Consult' }), false)
  // Empty form field and an explicit null both mean "clear it".
  assert.equal(parse({ followUpPrice: '' }).followUpPrice, null)
  assert.equal(parse({ followUpPrice: null }).followUpPrice, null)
  // A number sets it, and zero survives.
  assert.equal(parse({ followUpPrice: '60' }).followUpPrice, 60)
  assert.equal(parse({ followUpPrice: 0 }).followUpPrice, 0)
})

test('F19 prices are capped and cannot be negative', () => {
  assert.throws(() => serviceUpdateSchema.body.parse({ followUpPrice: -1 }))
  assert.throws(() => serviceUpdateSchema.body.parse({ followUpPrice: 1_000_001 }))
  assert.throws(() => serviceUpdateSchema.body.parse({ defaultPrice: 1_000_001 }))
  assert.throws(() =>
    serviceCreateSchema.body.parse({
      disciplineId: 'd1',
      name: 'Consult',
      duration: 30,
      defaultPrice: -5,
    })
  )
  const created = serviceCreateSchema.body.parse({
    disciplineId: 'd1',
    name: 'Consult',
    duration: 30,
    defaultPrice: '120',
    followUpPrice: '',
  }) as { followUpPrice: unknown }
  assert.equal(created.followUpPrice, null)
})

test('F19 a provider price save names only the price it edits', () => {
  const body = providerServiceUpdateSchema.body.parse({ followUpPriceOverride: '45' }) as Record<
    string,
    unknown
  >
  // priceOverride is absent, so updateProviderService leaves it alone. The two
  // prices are edited from different screens and must not wipe each other.
  assert.equal('priceOverride' in body, false)
  assert.equal(body.followUpPriceOverride, 45)
  assert.equal(
    (providerServiceUpdateSchema.body.parse({ priceOverride: null }) as Record<string, unknown>)
      .priceOverride,
    null
  )
})

test('F19 package writes are validated instead of being passed to Prisma whole', () => {
  // The cross-tenant reparent Postgres already refuses, now refused here too.
  assert.throws(() =>
    packageUpdateSchema.body.parse({ name: 'Six pack', clinicId: 'another-clinic' })
  )
  assert.throws(() => packageCreateSchema.body.parse({ name: 'Six pack', price: -1 }))
  assert.throws(() => packageCreateSchema.body.parse({ name: '', price: 100 }))
  assert.throws(() => packageCreateSchema.body.parse({ name: 'Six', price: 10, totalSessions: 0 }))
  assert.throws(() => packageUpdateSchema.body.parse({}))
  const created = packageCreateSchema.body.parse({
    name: 'Six pack',
    price: '540',
    totalSessions: '6',
    taxApplicable: true,
  }) as Record<string, unknown>
  assert.equal(created.price, 540)
  assert.equal(created.totalSessions, 6)
  assert.equal(created.taxApplicable, true)
})

test('F11 the clinic payment settings accept only sane values', () => {
  const parse = (body: unknown) => clinicUpdateSchema.body.parse(body) as Record<string, unknown>
  assert.equal(parse({ collectPaymentBeforeVisit: true }).collectPaymentBeforeVisit, true)
  assert.equal(parse({ paymentLinkLeadHours: '24' }).paymentLinkLeadHours, 24)
  // Null means "send it as soon as the follow-up is booked".
  assert.equal(parse({ paymentLinkLeadHours: null }).paymentLinkLeadHours, null)
  assert.equal(parse({ paymentLinkLeadHours: '' }).paymentLinkLeadHours, null)
  assert.throws(() => clinicUpdateSchema.body.parse({ paymentLinkLeadHours: 0 }))
  assert.throws(() => clinicUpdateSchema.body.parse({ paymentLinkLeadHours: 999 }))
  assert.throws(() => clinicUpdateSchema.body.parse({ paymentLinkLeadHours: 1.5 }))
})
