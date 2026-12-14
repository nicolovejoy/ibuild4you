// Builder-facing email: the app tried to draft a brief's next round and could
// not. Sent for the daily check (trigger 'cron') only; a manual press gets its
// answer in the response. Nothing here is sent to a maker.
import { copy } from '@/lib/copy'
import { textToEmailHtml } from '@/lib/email/html'
import type { RoundEmail } from './send-email'
import type { RewriteFailSizes, RoundFailCode } from './types'

export interface RoundFailureEmailInput {
  projectTitle: string
  slug: string
  code: RoundFailCode
  // The validator's own sentence. It stays on the draft; the email says the
  // plain reason for the code instead.
  message: string
  // For drop_unmatched: list name -> the drop texts that matched nothing.
  unmatched?: Record<string, string[]>
  // For rewrite_over_budget: the sizes the check measured.
  sizes?: RewriteFailSizes
}

export function buildRoundFailureEmail({
  projectTitle,
  slug,
  code,
  unmatched,
  sizes,
}: RoundFailureEmailInput): RoundEmail {
  const base = process.env.NEXT_PUBLIC_APP_URL || 'https://ibuild4you.com'
  const paragraphs = [copy.rounds.failureBody(copy.rounds.failureReason[code])]
  if (code === 'drop_unmatched' && unmatched) {
    const lines = Object.entries(unmatched).flatMap(([list, texts]) =>
      texts.map((t) => `- ${list}: ${t}`)
    )
    if (lines.length > 0) paragraphs.push(lines.join('\n'))
  }
  if (code === 'rewrite_over_budget' && sizes) {
    paragraphs.push(
      copy.rounds.failureRewriteSizes(sizes.size_before, sizes.size_after, sizes.budget)
    )
  }
  paragraphs.push(`${base}/projects/${slug}?tab=brief`)
  const text = paragraphs.join('\n\n')
  return { subject: copy.rounds.failureSubject(projectTitle), text, html: textToEmailHtml(text) }
}
