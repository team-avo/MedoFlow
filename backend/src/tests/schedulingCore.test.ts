import assert from 'node:assert/strict'
import {
  PaymentRequirementType,
  AppointmentStatus,
  ApprovalStatus,
  PaymentStatus,
} from '@prisma/client'
import {
  buildCandidateSlots,
  dropPastSlots,
  isSlotWithinSchedules,
  rangeOverlaps,
  resolveAppointmentLifecycle,
} from '../services/schedulingCore'

test('Any Available slots retain surfaced provider identity', () => {
  const slots = buildCandidateSlots({
    date: '2026-03-12',
    timezone: 'America/New_York',
    locationId: 'loc-1',
    providerId: 'provider-a',
    serviceId: 'service-1',
    durationMinutes: 60,
    schedules: [{ startTime: '09:00', endTime: '10:00' }],
    blocked: [],
    stepMinutes: 60,
  })

  assert.equal(slots.length, 1)
  assert.equal(slots[0]?.providerId, 'provider-a')
  assert.equal(slots[0]?.locationId, 'loc-1')
})

test('active hold blocks duplicate booking exposure', () => {
  // Use UTC to avoid DST variance. Schedule 14:00-15:00 UTC -> slots at 14:00 and 14:30.
  // Block 14:00-14:30 excludes first slot -> only 14:30-15:00 remains.
  const slots = buildCandidateSlots({
    date: '2026-03-12',
    timezone: 'UTC',
    locationId: 'loc-1',
    providerId: 'provider-a',
    serviceId: 'service-1',
    durationMinutes: 30,
    schedules: [{ startTime: '14:00', endTime: '15:00' }],
    blocked: [
      {
        start: new Date('2026-03-12T14:00:00.000Z'),
        end: new Date('2026-03-12T14:30:00.000Z'),
      },
    ],
    stepMinutes: 30,
  })

  assert.equal(slots.length, 1)
  assert.equal(slots[0]?.start, '2026-03-12T14:30:00.000Z')
})

test('expired hold no longer blocks availability once removed from blocked intervals', () => {
  const slots = buildCandidateSlots({
    date: '2026-03-12',
    timezone: 'America/New_York',
    locationId: 'loc-1',
    providerId: 'provider-a',
    serviceId: 'service-1',
    durationMinutes: 30,
    schedules: [{ startTime: '09:00', endTime: '10:00' }],
    blocked: [],
    stepMinutes: 30,
  })

  assert.equal(slots.length, 2)
})

test('default slot stepping uses 30-minute booking windows', () => {
  const slots = buildCandidateSlots({
    date: '2026-03-12',
    timezone: 'UTC',
    locationId: 'loc-1',
    providerId: 'provider-a',
    serviceId: 'service-1',
    durationMinutes: 30,
    schedules: [{ startTime: '09:00', endTime: '10:00' }],
    blocked: [],
  })

  assert.equal(slots.length, 2)
  assert.equal(slots[0]?.start, '2026-03-12T09:00:00.000Z')
  assert.equal(slots[1]?.start, '2026-03-12T09:30:00.000Z')
})

test('overlapping provider or patient booking ranges are rejected by overlap logic', () => {
  assert.equal(
    rangeOverlaps(
      {
        start: new Date('2026-03-12T14:00:00.000Z'),
        end: new Date('2026-03-12T14:30:00.000Z'),
      },
      {
        start: new Date('2026-03-12T14:15:00.000Z'),
        end: new Date('2026-03-12T14:45:00.000Z'),
      }
    ),
    true
  )
})

test('reschedule must use a slot that fits surfaced availability', () => {
  // Use UTC for deterministic behavior. Schedule 14:00-15:00 UTC.
  const valid = isSlotWithinSchedules({
    date: '2026-03-12',
    timezone: 'UTC',
    start: new Date('2026-03-12T14:00:00.000Z'),
    end: new Date('2026-03-12T14:30:00.000Z'),
    schedules: [{ startTime: '14:00', endTime: '15:00' }],
  })

  const invalid = isSlotWithinSchedules({
    date: '2026-03-12',
    timezone: 'UTC',
    start: new Date('2026-03-12T18:00:00.000Z'),
    end: new Date('2026-03-12T18:30:00.000Z'),
    schedules: [{ startTime: '14:00', endTime: '15:00' }],
  })

  assert.equal(valid, true)
  assert.equal(invalid, false)
})

test('pending approval and pending payment transitions behave correctly', () => {
  const approvalLifecycle = resolveAppointmentLifecycle({
    requiresProviderApproval: true,
    paymentRequirementType: PaymentRequirementType.FULL,
  })

  assert.deepEqual(approvalLifecycle, {
    status: AppointmentStatus.PENDING_PAYMENT,
    approvalStatus: ApprovalStatus.PENDING,
    paymentStatus: PaymentStatus.PENDING,
  })

  const paymentLifecycle = resolveAppointmentLifecycle({
    requiresProviderApproval: false,
    paymentRequirementType: PaymentRequirementType.DEPOSIT,
  })

  assert.deepEqual(paymentLifecycle, {
    status: AppointmentStatus.PENDING_PAYMENT,
    approvalStatus: ApprovalStatus.NOT_REQUIRED,
    paymentStatus: PaymentStatus.PENDING,
  })
})

test('provider approval is the next appointment status only after payment clears', () => {
  const lifecycle = resolveAppointmentLifecycle({
    requiresProviderApproval: true,
    paymentRequirementType: PaymentRequirementType.NONE,
  })

  assert.deepEqual(lifecycle, {
    status: AppointmentStatus.PENDING_PROVIDER_APPROVAL,
    approvalStatus: ApprovalStatus.PENDING,
    paymentStatus: PaymentStatus.NONE,
  })
})

/**
 * The booking path now depends on isSlotWithinSchedules (via
 * availabilityService.findProviderHoursConflict), so its edges are worth pinning
 * rather than leaving to the slot-grid tests above.
 */
describe('isSlotWithinSchedules, as the booking path uses it', () => {
  const day = '2026-12-16'
  const tz = 'UTC'
  const at = (time: string) => new Date(`${day}T${time}:00.000Z`)
  const within = (
    start: string,
    end: string,
    schedules: Array<{ startTime: string; endTime: string }>
  ) => isSlotWithinSchedules({ date: day, timezone: tz, start: at(start), end: at(end), schedules })

  const nineToFive = [{ startTime: '09:00', endTime: '17:00' }]

  it('accepts a slot inside a shift', () => {
    expect(within('10:00', '10:30', nineToFive)).toBe(true)
  })

  it('accepts a slot that exactly fills the shift', () => {
    expect(within('09:00', '17:00', nineToFive)).toBe(true)
  })

  it('refuses a slot that runs one minute past the shift', () => {
    expect(within('16:30', '17:01', nineToFive)).toBe(false)
  })

  it('refuses a slot that starts before the shift opens', () => {
    expect(within('08:30', '09:30', nineToFive)).toBe(false)
  })

  it('refuses everything when the clinician has no shift that day', () => {
    // This is the Sunday case: an empty schedule list, which the old code path
    // turned into an empty slot list that nothing downstream noticed.
    expect(within('10:00', '10:30', [])).toBe(false)
  })

  it('refuses a slot spanning the gap between two shifts, which is correct', () => {
    // A clinician working 09:00-12:00 and 13:00-17:00 is at lunch at 12:30, so a
    // visit from 11:30 to 13:30 is engulfed by neither shift. Pinned so nobody
    // "fixes" engulfment into a mere overlap check.
    const split = [
      { startTime: '09:00', endTime: '12:00' },
      { startTime: '13:00', endTime: '17:00' },
    ]
    expect(within('11:30', '13:30', split)).toBe(false)
    expect(within('11:00', '11:45', split)).toBe(true)
    expect(within('13:15', '14:00', split)).toBe(true)
  })
})

/**
 * A clinic open around the clock stores its day as 00:00-23:59, because 24:00
 * is not a time of day, and availability rows belong to one weekday each. A
 * 30-minute walk-in booked at 23:46 therefore ended on a date whose shifts the
 * check never looked at, and the front desk got 'outside_provider_hours' from
 * a clinic that never closes. It surfaced as freshClinicNoWebsite failing in
 * CI for the half hour before midnight in America/Chicago -- the suite books a
 * walk-in two minutes from now, so it is the one test that reaches this edge.
 */
describe('isSlotWithinSchedules across midnight', () => {
  const tz = 'UTC'
  const allDay = [{ startTime: '00:00', endTime: '23:59' }]
  const crossing = (
    schedules: Array<{ startTime: string; endTime: string }>,
    next?: typeof allDay
  ) =>
    isSlotWithinSchedules({
      date: '2026-12-16',
      timezone: tz,
      start: new Date('2026-12-16T23:46:00.000Z'),
      end: new Date('2026-12-17T00:16:00.000Z'),
      schedules,
      nextDaySchedules: next,
    })

  it('accepts a visit running past midnight when both days are open all day', () => {
    expect(crossing(allDay, allDay)).toBe(true)
  })

  it('refuses it when the clinician does not work the next day', () => {
    expect(crossing(allDay, [])).toBe(false)
  })

  it('refuses it when the next day opens later than the visit ends', () => {
    expect(crossing(allDay, [{ startTime: '09:00', endTime: '17:00' }])).toBe(false)
  })

  it('refuses it when the caller passes no next day at all, as before', () => {
    expect(crossing(allDay)).toBe(false)
  })

  it('still refuses a visit that ends after a day closing before midnight', () => {
    // 22:00 is a real closing time, not the 23:59 end-of-day sentinel, so the
    // one-minute bridge must not reach the next day's 00:00 row.
    expect(crossing([{ startTime: '09:00', endTime: '22:00' }], allDay)).toBe(false)
  })
})

// ── P0c: a time that has already passed is not offered ──────────────────────
// The boundary has to match `validateAppointmentWindow` to the second, because
// the whole defect was a list advertising times the booking endpoint refused.

test('dropPastSlots keeps a slot inside the latency tolerance and drops one past it', () => {
  const now = new Date('2026-03-12T15:00:00.000Z')
  const at = (offsetSeconds: number) => ({
    start: new Date(now.getTime() + offsetSeconds * 1000).toISOString(),
  })

  // 119s ago is inside the 2-minute tolerance; 121s ago is outside it. These
  // are the exact seconds either side of the booking path's refusal.
  const kept = dropPastSlots([at(-119), at(-121)], now)
  assert.equal(kept.length, 1)
  assert.equal(kept[0]?.start, at(-119).start)
})

test('dropPastSlots keeps a slot starting exactly now, and every future slot', () => {
  const now = new Date('2026-03-12T15:00:00.000Z')
  const slots = [
    { start: '2026-03-12T15:00:00.000Z' },
    { start: '2026-03-12T15:30:00.000Z' },
    { start: '2026-03-12T23:30:00.000Z' },
  ]
  assert.deepEqual(dropPastSlots(slots, now), slots)
})

test('dropPastSlots leaves a future day untouched, and empties a past one', () => {
  const now = new Date('2026-03-12T15:00:00.000Z')
  const tomorrow = [{ start: '2026-03-13T09:00:00.000Z' }]
  assert.deepEqual(dropPastSlots(tomorrow, now), tomorrow)
  assert.deepEqual(dropPastSlots([{ start: '2026-03-11T09:00:00.000Z' }], now), [])
})

test('dropPastSlots measures the instant, not the clock face, across zones', () => {
  // 19:00 in New York is 00:30 the NEXT day in Kolkata, but both name one
  // instant: whether it has passed cannot depend on who is reading the clock.
  const slot = { start: '2026-03-12T23:00:00.000Z' } // 19:00 EDT / 04:30 IST (+1d)
  assert.deepEqual(dropPastSlots([slot], new Date('2026-03-12T22:00:00.000Z')), [slot])
  assert.deepEqual(dropPastSlots([slot], new Date('2026-03-13T00:00:00.000Z')), [])
})
