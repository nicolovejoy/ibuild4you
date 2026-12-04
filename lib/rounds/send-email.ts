// The one place a round email is handed to Resend. Builder-facing mail only:
// the failure email and the approval email. Nothing here is sent to a maker.
import { Resend } from 'resend'

export interface RoundEmail {
  subject: string
  text: string
  html: string
}

/**
 * 'suppressed' when FEEDBACK_NOTIFY_SUPPRESS is on or there is no API key.
 * Throws on a Resend error; the caller catches and logs it. The Resend SDK
 * does not throw for an API or network error, it resolves `{ data: null,
 * error }`, so the result is read here. The message thrown carries the error's
 * name only: Resend's own message can quote a recipient's address.
 */
export async function sendRoundEmail(
  to: string[],
  email: RoundEmail
): Promise<'sent' | 'suppressed'> {
  if (process.env.FEEDBACK_NOTIFY_SUPPRESS === 'on') return 'suppressed'
  if (!process.env.RESEND_API_KEY) return 'suppressed'
  const { error } = await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: 'iBuild4you <noreply@ibuild4you.com>',
    to,
    subject: email.subject,
    text: email.text,
    html: email.html,
  })
  if (error) throw new Error(`Resend error: ${error.name}`)
  return 'sent'
}
