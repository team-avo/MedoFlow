/**
 * F2: one message, and the channels that can carry it.
 *
 * Deliberately narrow. A message body carries the clinic name, a date and
 * time, and a link — never a service name, a reason for the visit, or any
 * clinical detail. SMS and WhatsApp are not BAA-covered by default and their
 * contents sit in a phone's notification shade, so the shape of the type is
 * the first line of defence: there is nowhere to put PHI.
 */

/** Which transports a notification may use, in preference order. */
export type ChannelId = 'sms' | 'email' | 'log'

export interface Recipient {
  /** E.164 where we have it. Required for SMS. */
  phone?: string | null
  email?: string | null
  /** For the log channel's record only; never sent to a third party. */
  userId?: string | null
}

export interface OutboundMessage {
  /** Short, for an email subject. SMS ignores it. */
  subject: string
  /** The whole body. Plain text: SMS and email share it. */
  body: string
}

export interface SendResult {
  channel: ChannelId
  /** The transport's own id, where it gives one. Never logged with PHI. */
  reference?: string | null
}

export interface MessageChannel {
  id: ChannelId
  /** False when credentials are missing: the channel is skipped, not an error. */
  isConfigured(): boolean
  /** True when this recipient can be reached on this channel. */
  canReach(recipient: Recipient): boolean
  send(recipient: Recipient, message: OutboundMessage): Promise<SendResult>
}
