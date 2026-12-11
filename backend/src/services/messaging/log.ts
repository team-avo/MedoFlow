/**
 * F2: the channel of last resort.
 *
 * Records that a message would have gone out, so a developer machine with no
 * Twilio and no SMTP still exercises the whole path. It logs the subject and
 * the channel only — never the body, which names a person and a time, and
 * never the recipient.
 */
import type { MessageChannel, OutboundMessage, Recipient, SendResult } from './types'

export interface LoggedMessage {
  subject: string
  body: string
  recipient: Recipient
}

const recorded: LoggedMessage[] = []

/** Tests: everything the log channel has "sent", oldest first. */
export const recordedMessages = (): readonly LoggedMessage[] => recorded
export const clearRecordedMessages = () => {
  recorded.length = 0
}

export const logChannel: MessageChannel = {
  id: 'log',
  isConfigured: () => true,
  canReach: () => true,
  send(recipient: Recipient, message: OutboundMessage): Promise<SendResult> {
    recorded.push({ subject: message.subject, body: message.body, recipient })
    // Subject only: the body carries a name and a time (PII).
    console.warn(`[Messaging] no channel configured. Not sent: ${message.subject}`)
    return Promise.resolve({ channel: 'log', reference: null })
  },
}
