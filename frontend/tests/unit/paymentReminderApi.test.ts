/**
 * F11: the remind endpoint, and the rule that decides whether staff are offered
 * it at all. The rule matters more than it looks: a follow-up booked at a
 * consultation carries paymentStatus 'NONE', so anything written as
 * `=== 'PENDING'` would hide the button on precisely the visits it is for.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios'
import api, { clearAccessToken, setAccessToken } from '@/lib/api'
import { canRemindToPay, remindToPay } from '@/lib/paymentApi'

const calls: InternalAxiosRequestConfig[] = []
let reply: unknown = {}

const adapter: AxiosAdapter = async (config) => {
  calls.push(config)
  return {
    status: 200,
    statusText: '200',
    headers: {},
    config,
    data: { success: true, data: reply },
  }
}

beforeEach(() => {
  calls.length = 0
  api.defaults.adapter = adapter
  setAccessToken('staff-token')
})

afterEach(() => {
  delete api.defaults.adapter
  clearAccessToken()
})

describe('remindToPay', () => {
  it('posts to the appointment, with no body of its own', async () => {
    reply = { channel: 'sms', sent: true, expiresAt: '2026-12-18T12:00:00.000Z' }
    const result = await remindToPay('appt-1')
    expect(calls[0]!.method).toBe('post')
    expect(calls[0]!.url).toBe('/appointments/appt-1/remind')
    expect(result).toEqual(reply)
  })

  it('carries the link back when nothing could be sent', async () => {
    reply = {
      channel: 'log',
      sent: false,
      expiresAt: '2026-12-18T12:00:00.000Z',
      link: 'https://example.test/appointments/pay?t=abc',
    }
    const result = await remindToPay('appt-2')
    expect(result.sent).toBe(false)
    expect(result.link).toBe('https://example.test/appointments/pay?t=abc')
  })
})

describe('canRemindToPay', () => {
  const base = {
    status: 'CONFIRMED',
    paymentStatus: 'NONE',
    priceAtBooking: '60.00',
    clinic: { collectPaymentBeforeVisit: true },
  }

  it('offers the nudge on a confirmed, unpaid follow-up', () => {
    // paymentStatus 'NONE', not 'PENDING': this is the case the feature exists
    // for, and the one a naive check would miss.
    expect(canRemindToPay(base)).toBe(true)
  })

  it('offers it while a payment is still pending', () => {
    expect(canRemindToPay({ ...base, paymentStatus: 'PENDING' })).toBe(true)
  })

  it('offers it after a failed attempt', () => {
    expect(canRemindToPay({ ...base, paymentStatus: 'FAILED' })).toBe(true)
  })

  it('hides it when the clinic takes payment at the desk', () => {
    expect(canRemindToPay({ ...base, clinic: { collectPaymentBeforeVisit: false } })).toBe(false)
    expect(canRemindToPay({ ...base, clinic: {} })).toBe(false)
    expect(canRemindToPay({ status: 'CONFIRMED', priceAtBooking: '60.00' })).toBe(false)
  })

  it('hides it once the visit is paid for', () => {
    expect(canRemindToPay({ ...base, paymentStatus: 'PAID' })).toBe(false)
  })

  it('hides it when there is nothing to pay', () => {
    // A package-covered follow-up is booked at zero, and the server refuses it
    // as nothing_to_pay.
    expect(canRemindToPay({ ...base, priceAtBooking: '0' })).toBe(false)
    expect(canRemindToPay({ ...base, priceAtBooking: '0.00' })).toBe(false)
  })

  it('hides it on a visit that is no longer happening', () => {
    expect(canRemindToPay({ ...base, status: 'CANCELLED' })).toBe(false)
    expect(canRemindToPay({ ...base, status: 'NO_SHOW' })).toBe(false)
  })
})
