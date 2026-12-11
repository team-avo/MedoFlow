/**
 * F2: send a patient a short, PHI-free notification.
 *
 * One entry point, `notify()`. It walks the configured channels in order and
 * uses the first that is both configured and able to reach the recipient; if
 * none is, the `log` channel records it so nothing silently vanishes and a
 * developer machine still exercises the path.
 *
 * Message bodies are built by the callers in `templates.ts`, which is the one
 * place allowed to compose them — see the privacy note there.
 */
import type { ChannelId, MessageChannel, OutboundMessage, Recipient, SendResult } from './types'
import { configuredChannels } from './config'
import { smsChannel } from './sms'
import { emailChannel } from './email'
import { logChannel } from './log'

const CHANNELS: Record<Exclude<ChannelId, 'log'>, MessageChannel> = {
  sms: smsChannel,
  email: emailChannel,
}

let override: MessageChannel | null = null

/**
 * Tests: route every message through one transport (null restores the real
 * picker), following the house seam pattern.
 */
export function setMessagingTransportForTests(channel: MessageChannel | null) {
  override = channel
}

/** The channels that would be tried for this recipient, in order. */
export const channelsFor = (recipient: Recipient): MessageChannel[] => {
  if (override) return [override]
  const ordered = configuredChannels()
    .filter((id): id is Exclude<ChannelId, 'log'> => id !== 'log')
    .map((id) => CHANNELS[id])
    .filter((c) => c.isConfigured() && c.canReach(recipient))
  // `log` is always last and always able: a message is never lost in silence.
  return [...ordered, logChannel]
}

/**
 * Send to the first channel that works. A channel that throws is recorded and
 * the next one is tried, so a Twilio outage falls through to email rather
 * than failing the caller.
 */
export async function notify(
  recipient: Recipient,
  message: OutboundMessage
): Promise<SendResult & { attempted: ChannelId[] }> {
  const attempted: ChannelId[] = []
  let lastError: unknown = null
  for (const channel of channelsFor(recipient)) {
    attempted.push(channel.id)
    try {
      const result = await channel.send(recipient, message)
      return { ...result, attempted }
    } catch (err) {
      lastError = err
      // Deliberately no detail: a transport error can quote the body back.
      console.warn(`[Messaging] ${channel.id} failed; trying the next channel`)
    }
  }
  throw lastError instanceof Error ? lastError : new Error('No messaging channel could be used')
}

export type { ChannelId, MessageChannel, OutboundMessage, Recipient, SendResult } from './types'
export { recordedMessages, clearRecordedMessages } from './log'
