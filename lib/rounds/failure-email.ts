// Builder-facing email: the app tried to draft a brief's next round and could
// not. Sent for the daily check (trigger 'cron') only; a manual press gets its
// answer in the response. Nothing here is sent to a maker.
import { Resend } from 'resend'
import { copy } from '@/lib/copy'
import { textToEmailHtml } from '@/lib/email/html'
import type { RoundFailCode } from './types'

export interface RoundFailureEmailInput {
  projectTitle: string
  slug: string
  code: RoundFailCode
  // The validator's own sentence. It stays on the draft; the email says the
  // plain reason for the code instead.
  message: string
  // For drop_unmatched: list name -> the drop texts that matched nothing.
  unmatched?: Record<string, string[]>
}

export interface RoundEmail {
  subject: string
  text: string
  html: string
}

export function buildRoundFailureEmail({
  projectTitle,
  slug,
  code,
  unmatched,
}: RoundFailureEmailInput): RoundEmail {
  const base = process.env.NEXT_PUBLIC_APP_URL || 'https://ibuild4you.com'
  const paragraphs = [copy.rounds.failureBody(copy.rounds.failureReason[code])]
  if (code === 'drop_unmatched' && unmatched) {
    const lines = Object.entries(unmatched).flatMap(([list, texts]) =>
      texts.map((t) => `- ${list}: ${t}`)
    )
    if (lines.length > 0) paragraphs.push(lines.join('\n'))
  }
  paragraphs.push(`${base}/projects/${slug}?tab=brief`)
  const text = paragraphs.join('\n\n')
  return { subject: copy.rounds.failureSubject(projectTitle), text, html: textToEmailHtml(text) }
}

/**
 * 'suppressed' when FEEDBACK_NOTIFY_SUPPRESS is on or there is no API key.
 * Throws on a Resend error; the caller catches and logs it.
 */
export async function sendRoundFailureEmail(
  to: string[],
  email: RoundEmail
): Promise<'sent' | 'suppressed'> {
  if (process.env.FEEDBACK_NOTIFY_SUPPRESS === 'on') return 'suppressed'
  if (!process.env.RESEND_API_KEY) return 'suppressed'
  await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: 'iBuild4you <noreply@ibuild4you.com>',
    to,
    subject: email.subject,
    text: email.text,
    html: email.html,
  })
  return 'sent'
}
