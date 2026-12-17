/**
 * F2: the messaging channel, its fallback, and the privacy rule.
 *
 * The assertion that matters most is the last one: the body of a patient
 * notification may name the clinic, a time and a link, and nothing else. SMS
 * is not BAA-covered by default and the text sits on a lock screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  channelsFor,
  clearRecordedMessages,
  notify,
  recordedMessages,
  setMessagingTransportForTests,
  type MessageChannel,
} from '../services/messaging'
import {
  configuredChannels,
  messagingConfigProblems,
  MINIMAL_NO_PHI,
} from '../services/messaging/config'
import {
  followUpBooked,
  paymentDue,
  paymentLinkNotificationTitle,
  preVisitForm,
  registrationForm,
} from '../services/messaging/templates'
import { normalisePhone, setSmsFetchForTests, smsChannel } from '../services/messaging/sms'

const TWILIO = {
  TWILIO_ACCOUNT_SID: 'AC123',
  TWILIO_AUTH_TOKEN: 'tok',
  TWILIO_FROM: '+15550000000',
  MESSAGING_PHI_POLICY: MINIMAL_NO_PHI,
}

beforeEach(() => {
  clearRecordedMessages()
})

afterEach(() => {
  setMessagingTransportForTests(null)
  setSmsFetchForTests(null)
  vi.unstubAllEnvs()
})

describe('channel configuration', () => {
  it('defaults to sms then email', () => {
    expect(configuredChannels({})).toEqual(['sms', 'email'])
  })

  it('honours an explicit order and drops names it does not know', () => {
    expect(configuredChannels({ MESSAGING_CHANNELS: 'email, sms' })).toEqual(['email', 'sms'])
    expect(configuredChannels({ MESSAGING_CHANNELS: 'pigeon,sms' })).toEqual(['sms'])
    // Nothing usable left: fall back rather than send nowhere.
    expect(configuredChannels({ MESSAGING_CHANNELS: 'pigeon' })).toEqual(['sms', 'email'])
  })
})

describe('boot checks', () => {
  it('warns when only half of Twilio is configured', () => {
    const problems = messagingConfigProblems({ TWILIO_ACCOUNT_SID: 'AC123' })
    expect(problems.some((p) => !p.fatal && /must be set together/.test(p.message))).toBe(true)
    expect(problems.some((p) => p.fatal)).toBe(false)
  })

  it('says nothing when nothing is configured: the log channel keeps working', () => {
    expect(messagingConfigProblems({})).toEqual([])
  })

  it('is fatal in production without the PHI policy, and only a warning in dev', () => {
    const prod = messagingConfigProblems({
      ...TWILIO,
      MESSAGING_PHI_POLICY: undefined,
      NODE_ENV: 'production',
    })
    expect(prod.some((p) => p.fatal && /MESSAGING_PHI_POLICY/.test(p.message))).toBe(true)

    const dev = messagingConfigProblems({ ...TWILIO, MESSAGING_PHI_POLICY: undefined })
    expect(dev.some((p) => p.fatal)).toBe(false)
    expect(dev.some((p) => /MESSAGING_PHI_POLICY/.test(p.message))).toBe(true)
  })

  it('accepts a fully configured, policy-asserting deploy', () => {
    expect(messagingConfigProblems({ ...TWILIO, NODE_ENV: 'production' })).toEqual([])
  })
})

describe('notify', () => {
  it('falls back to the log channel when nothing is configured, rather than throwing', async () => {
    const result = await notify(
      { phone: '+15551234567', email: 'p@example.test' },
      { subject: 'Your next appointment', body: 'body' }
    )
    expect(result.channel).toBe('log')
    expect(recordedMessages()).toHaveLength(1)
  })

  it('skips a channel that cannot reach the recipient', () => {
    vi.stubEnv('TWILIO_ACCOUNT_SID', TWILIO.TWILIO_ACCOUNT_SID)
    vi.stubEnv('TWILIO_AUTH_TOKEN', TWILIO.TWILIO_AUTH_TOKEN)
    vi.stubEnv('TWILIO_FROM', TWILIO.TWILIO_FROM)
    // No phone: SMS is configured but unusable, so only `log` is left.
    expect(channelsFor({ phone: null, email: null }).map((c) => c.id)).toEqual(['log'])
    expect(channelsFor({ phone: '+15551234567' }).map((c) => c.id)).toEqual(['sms', 'log'])
  })

  it('falls through to the next channel when one throws', async () => {
    // A real Twilio outage, with no SMTP behind it: the message must land in
    // the log channel rather than be lost or raised to the caller.
    vi.stubEnv('TWILIO_ACCOUNT_SID', TWILIO.TWILIO_ACCOUNT_SID)
    vi.stubEnv('TWILIO_AUTH_TOKEN', TWILIO.TWILIO_AUTH_TOKEN)
    vi.stubEnv('TWILIO_FROM', TWILIO.TWILIO_FROM)
    let attempts = 0
    setSmsFetchForTests(async () => {
      attempts++
      throw new Error('twilio down')
    })
    const result = await notify(
      { phone: '+15551234567' },
      { subject: 'Your next appointment', body: 'b' }
    )
    expect(attempts).toBe(1)
    expect(result.attempted).toEqual(['sms', 'log'])
    expect(result.channel).toBe('log')
    expect(recordedMessages()).toHaveLength(1)
  })

  it('raises the last error when even the override fails', async () => {
    const broken: MessageChannel = {
      id: 'sms',
      isConfigured: () => true,
      canReach: () => true,
      send: async () => {
        throw new Error('twilio down')
      },
    }
    setMessagingTransportForTests(broken)
    await expect(notify({ phone: '+15551234567' }, { subject: 's', body: 'b' })).rejects.toThrow(
      'twilio down'
    )
  })

  it('sends through the transport a test installs', async () => {
    const sent: { subject: string; body: string }[] = []
    setMessagingTransportForTests({
      id: 'sms',
      isConfigured: () => true,
      canReach: () => true,
      send: async (_r, m) => {
        sent.push(m)
        return { channel: 'sms', reference: 'SM1' }
      },
    })
    const result = await notify({ phone: '+15551234567' }, { subject: 's', body: 'b' })
    expect(result).toMatchObject({ channel: 'sms', reference: 'SM1', attempted: ['sms'] })
    expect(sent).toEqual([{ subject: 's', body: 'b' }])
  })
})

describe('phone numbers', () => {
  it('accepts E.164 and refuses anything it will not dial', () => {
    expect(normalisePhone('+1 (555) 123-4567')).toBe('+15551234567')
    expect(normalisePhone('5551234567')).toBeNull() // no country code
    expect(normalisePhone('+0123456789')).toBeNull() // E.164 never starts +0
    expect(normalisePhone('')).toBeNull()
    expect(normalisePhone(null)).toBeNull()
    expect(normalisePhone('not a number')).toBeNull()
  })
})

describe('the Twilio request', () => {
  it('posts the body as a form and never puts credentials in the URL', async () => {
    vi.stubEnv('TWILIO_ACCOUNT_SID', TWILIO.TWILIO_ACCOUNT_SID)
    vi.stubEnv('TWILIO_AUTH_TOKEN', TWILIO.TWILIO_AUTH_TOKEN)
    vi.stubEnv('TWILIO_FROM', TWILIO.TWILIO_FROM)
    let seen: { url: string; init: RequestInit } | null = null
    setSmsFetchForTests(async (url, init) => {
      seen = { url, init }
      return new Response(JSON.stringify({ sid: 'SM9' }), { status: 201 })
    })
    const result = await smsChannel.send(
      { phone: '+15551234567' },
      { subject: 'ignored by sms', body: 'hello' }
    )
    expect(result).toEqual({ channel: 'sms', reference: 'SM9' })
    const call = seen as unknown as { url: string; init: RequestInit & { body: string } }
    expect(call.url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json')
    expect(call.url).not.toContain('tok')
    // The adapter sends a urlencoded string, not an object.
    expect(typeof call.init.body).toBe('string')
    const body = call.init.body
    expect(body).toContain('To=%2B15551234567')
    expect(body).toContain('Body=hello')
  })

  it('does not leak the response body when Twilio refuses', async () => {
    vi.stubEnv('TWILIO_ACCOUNT_SID', TWILIO.TWILIO_ACCOUNT_SID)
    vi.stubEnv('TWILIO_AUTH_TOKEN', TWILIO.TWILIO_AUTH_TOKEN)
    vi.stubEnv('TWILIO_FROM', TWILIO.TWILIO_FROM)
    setSmsFetchForTests(
      async () =>
        new Response(JSON.stringify({ message: 'To=+15551234567 is unreachable' }), {
          status: 400,
        })
    )
    await expect(
      smsChannel.send({ phone: '+15551234567' }, { subject: 's', body: 'b' })
    ).rejects.toThrow(/SMS was refused \(400\)/)
    await expect(
      smsChannel.send({ phone: '+15551234567' }, { subject: 's', body: 'b' })
    ).rejects.not.toThrow(/15551234567/)
  })
})

describe('the follow-up message body (the privacy rule)', () => {
  const message = followUpBooked({
    clinicName: 'Northside Physio',
    startTime: new Date('2026-12-16T09:30:00.000Z'),
    timezone: 'UTC',
    link: 'https://app.medoflow.com/appointments/manage?t=abc',
  })

  it('carries the clinic, the time and the link', () => {
    expect(message.body).toContain('Northside Physio')
    expect(message.body).toContain('Wed 16 Dec at 9:30 AM')
    expect(message.body).toContain('https://app.medoflow.com/appointments/manage?t=abc')
  })

  it('states the time in the clinic zone, not the server zone', () => {
    const kolkata = followUpBooked({
      clinicName: 'C',
      startTime: new Date('2026-12-16T09:30:00.000Z'),
      timezone: 'Asia/Kolkata',
      link: 'https://x.test',
    })
    expect(kolkata.body).toContain('3:00 PM')
  })

  it('carries no service name, reason, clinician or clinical word, and not the patient name', () => {
    const serialized = JSON.stringify(message).toLowerCase()
    for (const forbidden of [
      'physiotherapy',
      'consultation',
      'follow-up appointment for',
      'diagnosis',
      'treatment',
      'prescription',
      'dr.',
      'reason',
      'lumbar',
      'pain',
    ]) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  it('says nothing clinical even with a suggestive clinic name', () => {
    // A clinic name is the clinic's own choice and is allowed through; what
    // must never appear is anything MedoFlow adds about this visit.
    const body = followUpBooked({
      clinicName: 'Back Pain Clinic',
      startTime: new Date('2026-12-16T09:30:00.000Z'),
      timezone: 'UTC',
      link: 'https://x.test',
    }).body
    expect(body).toBe(
      'Your next appointment at Back Pain Clinic is Wed 16 Dec at 9:30 AM. To change or cancel it: https://x.test'
    )
  })
})

describe('F11: the payment link in a patient message', () => {
  const START = new Date('2026-12-16T09:30:00.000Z')

  it('rides along with the booking news, as one message and not two', () => {
    const body = followUpBooked({
      clinicName: 'Northside Physio',
      startTime: START,
      timezone: 'UTC',
      link: 'https://x.test/manage',
      payLink: 'https://x.test/pay',
    }).body
    expect(body).toBe(
      'Your next appointment at Northside Physio is Wed 16 Dec at 9:30 AM. To change or cancel it:' +
        ' https://x.test/manage You can pay for it in advance here: https://x.test/pay'
    )
  })

  it('leaves the body untouched when the clinic takes payment at the desk', () => {
    const payload = {
      clinicName: 'Northside Physio',
      startTime: START,
      timezone: 'UTC',
      link: 'https://x.test/manage',
    }
    expect(followUpBooked(payload).body).toBe(followUpBooked({ ...payload }).body)
    expect(followUpBooked(payload).body).not.toContain('pay')
  })

  it('says the appointment stands, so a chase does not read as a cancellation', () => {
    const message = paymentDue({
      clinicName: 'Northside Physio',
      startTime: START,
      timezone: 'UTC',
      payLink: 'https://x.test/pay',
    })
    expect(message.body).toContain('Wed 16 Dec at 9:30 AM')
    expect(message.body).toContain('https://x.test/pay')
    expect(message.body).toContain('booked either way')
  })

  it('carries no service name or clinician, in the body or the stored title', () => {
    const serialized = JSON.stringify([
      paymentDue({
        clinicName: 'Northside Physio',
        startTime: START,
        timezone: 'UTC',
        payLink: 'https://x.test/pay',
      }),
      paymentLinkNotificationTitle('Northside Physio'),
    ]).toLowerCase()
    for (const forbidden of ['consultation', 'follow-up appointment for', 'dr.', 'reason']) {
      expect(serialized).not.toContain(forbidden)
    }
  })

  it('never states an amount, in any template', () => {
    // A price is not PHI on its own, but a clinic with a published price list
    // makes a figure on a lock screen a usable guess at what was booked. The
    // amount belongs on the payment page, behind sign-in.
    const every = JSON.stringify([
      followUpBooked({
        clinicName: 'C',
        startTime: START,
        timezone: 'UTC',
        link: 'https://x.test/m',
        payLink: 'https://x.test/p',
      }),
      paymentDue({
        clinicName: 'C',
        startTime: START,
        timezone: 'UTC',
        payLink: 'https://x.test/p',
      }),
      preVisitForm({
        clinicName: 'C',
        startTime: START,
        timezone: 'UTC',
        link: 'https://x.test/f',
      }),
      registrationForm({ clinicName: 'C', link: 'https://x.test/r' }),
      paymentLinkNotificationTitle('C'),
    ])
    expect(every).not.toMatch(/[$£€]|\bUSD\b|\bGBP\b|\bEUR\b/)
    // And no bare decimal amount either, e.g. "60.00".
    expect(every).not.toMatch(/\d+\.\d{2}\b/)
  })
})
