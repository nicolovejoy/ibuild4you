import type { FeedbackType } from '@/lib/types'
import { textToEmailHtml } from '@/lib/email/html'
import { copy } from '@/lib/copy'
import { makeIssueLink } from '@/lib/feedback/issue-link'

// =============================================================================
// Pure builder for the admin feedback-notification email (#143).
// No I/O — the route passes plain values and swaps in the returned subject/text.
// =============================================================================

export interface FeedbackEmailInput {
  type: FeedbackType
  projectTitle: string
  body: string
  /** Lowercased submitter email, or null when the widget isn't identity-aware. */
  submitterEmail: string | null
  pageUrl: string
  viewport: string
  userAgent: string
  /** Canonical app slug; the review link opens that app's page. */
  appSlug: string
  feedbackId: string
  /** 1 for a lone note; 2+ for repeat notes on the same project within the burst window. */
  burstIndex: number
  /** True when the app's github_repo parses: the email then offers the one-click Make GitHub issue link. */
  canMakeIssue: boolean
}

const SNIPPET_MAX = 60
const REVIEW_BASE = 'https://ibuild4you.com/admin/apps/'

/** English ordinal: 1→1st, 2→2nd, 3→3rd, 4→4th, 11→11th, 21→21st. */
function ordinal(n: number): string {
  const rem100 = n % 100
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`
  switch (n % 10) {
    case 1:
      return `${n}st`
    case 2:
      return `${n}nd`
    case 3:
      return `${n}rd`
    default:
      return `${n}th`
  }
}

export function buildFeedbackEmail(input: FeedbackEmailInput): { subject: string; text: string; html: string } {
  const { type, projectTitle, body, submitterEmail, pageUrl, viewport, userAgent, feedbackId, appSlug } =
    input

  // Snippet: collapse all whitespace, then clamp to SNIPPET_MAX with an ellipsis.
  const collapsed = body.trim().replace(/\s+/g, ' ')
  const snippet =
    collapsed.length > SNIPPET_MAX ? `${collapsed.slice(0, SNIPPET_MAX)}…` : collapsed

  const burstSuffix =
    input.burstIndex >= 2 ? ` · ${ordinal(input.burstIndex)} note this session` : ''

  const subject = `[${type}] ${projectTitle}: ${snippet}${burstSuffix}`

  const fromLine = submitterEmail
    ? `From: ${submitterEmail}`
    : 'From: submitter not captured (widget not identity-aware yet)'

  const text = [
    body.trim(),
    '',
    `Page: ${pageUrl || 'n/a'}`,
    `Review: ${REVIEW_BASE}${appSlug}?id=${feedbackId}`,
    ...(input.canMakeIssue
      ? [`${copy.adminFeedback.emailMakeIssueLabel}: ${makeIssueLink(appSlug, feedbackId)}`]
      : []),
    '',
    fromLine,
    '',
    '—',
    `viewport: ${viewport || 'n/a'} · ua: ${userAgent || 'n/a'}`,
    `feedback id: ${feedbackId}`,
  ].join('\n')

  // html is derived from text so the two bodies can never drift apart.
  return { subject, text, html: textToEmailHtml(text) }
}
