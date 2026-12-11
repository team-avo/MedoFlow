/**
 * F2: email, wrapping the existing nodemailer transport.
 *
 * A thin adapter on purpose. `emailService` already decides what to do when
 * SMTP is unset (warn in development, refuse in production), so this channel
 * reports itself configured only when SMTP really is.
 */
import type { MessageChannel, OutboundMessage, Recipient, SendResult } from './types'
import { sendPlainMessage } from '../emailService'

export const emailChannel: MessageChannel = {
  id: 'email',
  isConfigured: () => Boolean(process.env.SMTP_HOST?.trim()),
  canReach: (recipient: Recipient) => Boolean(recipient.email?.trim()),
  async send(recipient: Recipient, message: OutboundMessage): Promise<SendResult> {
    await sendPlainMessage({
      to: recipient.email!.trim(),
      subject: message.subject,
      text: message.body,
    })
    return { channel: 'email', reference: null }
  },
}
