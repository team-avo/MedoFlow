/**
 * F2: SMS through Twilio's REST API.
 *
 * No SDK: one form POST is the whole integration, and a dependency that pulls
 * its own HTTP stack is not worth it. The transport is injectable so tests
 * assert on the serialized body — which is where the PHI assertion lives.
 */
import type { MessageChannel, OutboundMessage, Recipient, SendResult } from './types'
import { smsConfigured } from './config'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

let fetchImpl: FetchLike = (url, init) => fetch(url, init)

/** Tests: replace the network (null restores it). */
export function setSmsFetchForTests(f: FetchLike | null) {
  fetchImpl = f ?? ((url, init) => fetch(url, init))
}

const TIMEOUT_MS = 10_000

/** E.164-ish: a leading + and 8-15 digits. Anything else we will not dial. */
const DIALLABLE = /^\+[1-9]\d{7,14}$/

export const normalisePhone = (raw: string | null | undefined): string | null => {
  if (!raw) return null
  const trimmed = raw.replace(/[\s()-]/g, '')
  return DIALLABLE.test(trimmed) ? trimmed : null
}

export const smsChannel: MessageChannel = {
  id: 'sms',
  isConfigured: () => smsConfigured(),
  canReach: (recipient: Recipient) => normalisePhone(recipient.phone) !== null,
  async send(recipient: Recipient, message: OutboundMessage): Promise<SendResult> {
    const to = normalisePhone(recipient.phone)
    if (!to) throw new Error('No diallable number for this recipient')
    const sid = process.env.TWILIO_ACCOUNT_SID!.trim()
    const token = process.env.TWILIO_AUTH_TOKEN!.trim()
    const from = process.env.TWILIO_FROM!.trim()

    const form = new URLSearchParams({ To: to, From: from, Body: message.body })
    const res = await fetchImpl(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }
    )
    if (!res.ok) {
      // Never the response body: Twilio echoes the message text back, and the
      // recipient's number with it.
      throw new Error(`SMS was refused (${res.status})`)
    }
    const data = (await res.json().catch(() => ({}))) as { sid?: string }
    return { channel: 'sms', reference: data.sid ?? null }
  },
}
