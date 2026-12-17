/**
 * F11: when an appointment may be paid for online.
 *
 * One row per branch, because this predicate sits in the money path: it
 * decides whether a card form is shown, whether a pay link can be minted, and
 * whether the Remind button appears. Every old refusal is pinned here as well
 * as the one new allowance, so widening it again cannot happen by accident.
 */
import assert from 'node:assert/strict'
import { AppointmentStatus, PaymentStatus } from '@prisma/client'
import { canTakePaymentNow, type PaymentReadiness } from '../services/schedulingCore'

const NOW = new Date('2026-12-17T10:00:00.000Z')
const LIVE_HOLD = new Date('2026-12-17T10:05:00.000Z')
const DEAD_HOLD = new Date('2026-12-17T09:55:00.000Z')

const appointment = (over: Partial<PaymentReadiness>): PaymentReadiness => ({
  status: AppointmentStatus.CONFIRMED,
  paymentStatus: PaymentStatus.NONE,
  amountToCharge: 60,
  holdExpiresAt: null,
  ...over,
})

const CASES: Array<{
  name: string
  input: Partial<PaymentReadiness>
  expected: true | string
}> = [
  {
    name: 'a held booking inside its hold is payable, exactly as before',
    input: {
      status: AppointmentStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      holdExpiresAt: LIVE_HOLD,
    },
    expected: true,
  },
  {
    name: 'a held booking whose hold has lapsed is refused',
    input: {
      status: AppointmentStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      holdExpiresAt: DEAD_HOLD,
    },
    expected: 'expired_hold',
  },
  {
    name: 'a hold that lapses on this very millisecond is refused',
    input: {
      status: AppointmentStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      holdExpiresAt: NOW,
    },
    expected: 'expired_hold',
  },
  {
    name: 'a booking waiting to be paid with no hold at all is payable',
    input: {
      status: AppointmentStatus.PENDING_PAYMENT,
      paymentStatus: PaymentStatus.PENDING,
      holdExpiresAt: null,
    },
    expected: true,
  },
  {
    // The branch F11 exists for: a follow-up booked from the consultation.
    name: 'a confirmed visit with nothing owed at the door is payable',
    input: {
      status: AppointmentStatus.CONFIRMED,
      paymentStatus: PaymentStatus.NONE,
      holdExpiresAt: null,
    },
    expected: true,
  },
  {
    name: 'a confirmed visit that is already paid is refused',
    input: { status: AppointmentStatus.CONFIRMED, paymentStatus: PaymentStatus.PAID },
    expected: 'invalid_state',
  },
  {
    name: 'a confirmed visit still holding a slot is refused',
    input: { status: AppointmentStatus.CONFIRMED, holdExpiresAt: LIVE_HOLD },
    expected: 'invalid_state',
  },
  {
    name: 'a cancelled visit is refused',
    input: { status: AppointmentStatus.CANCELLED },
    expected: 'invalid_state',
  },
  {
    name: 'a completed visit is refused: it is settled from the invoice',
    input: { status: AppointmentStatus.COMPLETED },
    expected: 'invalid_state',
  },
  {
    name: 'a visit awaiting the clinician is refused',
    input: { status: AppointmentStatus.PENDING_PROVIDER_APPROVAL },
    expected: 'invalid_state',
  },
  {
    name: 'a package-covered follow-up has nothing to pay',
    input: { amountToCharge: 0 },
    expected: 'nothing_to_pay',
  },
  {
    name: 'a negative amount is nothing to pay, not a charge',
    input: { amountToCharge: -5 },
    expected: 'nothing_to_pay',
  },
  {
    name: 'a part paid invoice is refused rather than charged again',
    input: { invoicePartiallyPaid: true },
    expected: 'invoice_partially_paid',
  },
  {
    name: 'nothing to pay is reported before a part payment, so the figure wins',
    input: { amountToCharge: 0, invoicePartiallyPaid: true },
    expected: 'nothing_to_pay',
  },
  {
    name: 'paid is reported before a part payment: it is settled, not part settled',
    input: { paymentStatus: PaymentStatus.PAID, invoicePartiallyPaid: true },
    expected: 'invalid_state',
  },
]

for (const testCase of CASES) {
  test(`F11 canTakePaymentNow: ${testCase.name}`, () => {
    const result = canTakePaymentNow(appointment(testCase.input), NOW)
    if (testCase.expected === true) {
      assert.deepEqual(result, { ok: true })
    } else {
      assert.deepEqual(result, { ok: false, code: testCase.expected })
    }
  })
}
