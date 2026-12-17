/**
 * F11: when the payment link goes out, and how long it lasts.
 *
 * Both are pure, and both are read by a sweep that runs every minute, so the
 * boundaries matter more than the middle of the range.
 */
import assert from 'node:assert/strict'
import { payLinkExpiry, PAY_LINK_GRACE_MS } from '../services/followUpLinkService'
import { isPaymentLinkDue } from '../services/paymentLinkService'

const at = (iso: string) => new Date(iso)

test('F11 a link is due once the visit is within the clinic lead time', () => {
  const start = at('2026-12-20T09:00:00.000Z')
  const lead = 24

  // Exactly at the lead: due, so a sweep running on the minute does not skip it.
  assert.equal(isPaymentLinkDue(start, lead, at('2026-12-19T09:00:00.000Z')), true)
  // One minute before the lead: not yet.
  assert.equal(isPaymentLinkDue(start, lead, at('2026-12-19T08:59:00.000Z')), false)
  // One minute after: due.
  assert.equal(isPaymentLinkDue(start, lead, at('2026-12-19T09:01:00.000Z')), true)
  // An hour before the visit: still due, because it has not been sent yet.
  assert.equal(isPaymentLinkDue(start, lead, at('2026-12-20T08:00:00.000Z')), true)
})

test('F11 a visit that has already started is not due a link from the sweep', () => {
  const start = at('2026-12-20T09:00:00.000Z')
  // On the dot, and after. The link may still be sent by hand (the visit is
  // payable for another 12 hours), but the sweep is for visits yet to happen.
  assert.equal(isPaymentLinkDue(start, 24, start), false)
  assert.equal(isPaymentLinkDue(start, 24, at('2026-12-20T09:01:00.000Z')), false)
})

test('F11 a lead of one hour does not catch a visit three days out', () => {
  const start = at('2026-12-20T09:00:00.000Z')
  assert.equal(isPaymentLinkDue(start, 1, at('2026-12-17T09:00:00.000Z')), false)
  assert.equal(isPaymentLinkDue(start, 1, at('2026-12-20T08:00:00.000Z')), true)
})

test('F11 a payment link lasts until 12 hours after the visit starts', () => {
  const start = at('2026-12-20T09:00:00.000Z')
  assert.equal(payLinkExpiry(start).toISOString(), '2026-12-20T21:00:00.000Z')
  assert.equal(PAY_LINK_GRACE_MS, 12 * 60 * 60 * 1000)
})

test('F11 the 12 hours are absolute, so a clock change cannot move them', () => {
  // 2027-03-14 is the US spring-forward. Measured in milliseconds from the
  // absolute start time, with no zone arithmetic, the grace period is the same
  // length as on any other day.
  const dstStart = at('2027-03-14T06:30:00.000Z')
  assert.equal(payLinkExpiry(dstStart).getTime() - dstStart.getTime(), PAY_LINK_GRACE_MS)

  const ordinary = at('2027-03-21T06:30:00.000Z')
  assert.equal(payLinkExpiry(ordinary).getTime() - ordinary.getTime(), PAY_LINK_GRACE_MS)
})
