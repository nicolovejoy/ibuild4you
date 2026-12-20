// Builder-facing email: a drafted round waits for the owner's yes. Short on
// purpose (at most EMAIL_MAX_WORDS words): the summary, the counts, what leaves
// the brief with the curator's reason, the concerns, the maker's first question
// and two links. The whole round is on the Review page. A pure builder: it
// reads nothing and sends nothing. Nothing here is sent to a maker.
import { copy } from '@/lib/copy'
import { textToEmailHtml, type LinkLabels } from '@/lib/email/html'
import {
  EMAIL_MAX_WORDS,
  REMOVED_EMAIL_CAP,
  SUMMARY_MAX_WORDS,
  countEmailWords,
  cutSentences,
  roundTop,
  type RoundTop,
} from './round-top'
import type { RoundEmail } from './send-email'
import type { RoundDraft } from './types'

export interface ApprovalEmailInput {
  draftId: string
  // A pending draft: payload, preview_lines, asked_for, curator_notes,
  // removed_reasons, next_step and rewrite are read.
  draft: RoundDraft
  project: {
    title: string
    makerFirstName: string | null
  }
}

const approval = copy.rounds.approval

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The maker's name as the email shows it: the trimmed first name, or the
 * fallback words. The builder and the sender both use it, so a link label
 * rebuilt at send time matches the text.
 */
export function approvalMakerName(firstName: string | null | undefined): string {
  return firstName?.trim() || approval.makerFallback
}

/**
 * The link labels for an approval email's HTML, read from its text. The links
 * are found by their fixed shapes: `/rounds/<draftId>?approve=1`, the bare
 * `/rounds/<draftId>` page link, and `&draft=<draftId>` (the edit link of an
 * email stored before the short one), so a caller that stored only the text
 * gets the same HTML. `makerName` is the name as the email shows it
 * (approvalMakerName). The in-page links (`#removed-1`, `#concerns`) take the
 * line above them as their label, in approvalEmailHtml.
 */
export function approvalLinkLabels(text: string, draftId: string, makerName: string): LinkLabels {
  const id = escapeRegExp(draftId)
  const labels: LinkLabels = {}
  const approveUrl = text.match(new RegExp(`https?://\\S+/rounds/${id}\\?approve=1(?=\\s|$)`))
  if (approveUrl) labels[approveUrl[0]] = approval.approveLabel(makerName)
  const pageUrl = text.match(new RegExp(`https?://\\S+/rounds/${id}(?=\\s|$)`))
  if (pageUrl) labels[pageUrl[0]] = approval.pageLabel
  const editUrl = text.match(new RegExp(`https?://\\S+&draft=${id}(?=\\s|$)`))
  if (editUrl) labels[editUrl[0]] = approval.editLabel
  return labels
}

/**
 * The HTML of an approval email, from its text. The label is the line the
 * reader reads: the text keeps the URL on its own line, the HTML shows the
 * label as the link. The Approve, page and edit label lines are left out (the
 * link carries them); a line followed by an in-page URL becomes that link,
 * keeping its bullet. The lines are found by their exact text, not by position.
 */
export function approvalEmailHtml(text: string, draftId: string, makerName: string): string {
  let body = text
  for (const label of [
    approval.approveLabel(makerName),
    approval.editLabel,
    approval.pageLabel,
  ]) {
    body = body.replace(`${approval.linkLine(label)}\n`, '')
  }
  const labels = approvalLinkLabels(text, draftId, makerName)
  const inPage = new RegExp(`^\\s*(https?://\\S+/rounds/${escapeRegExp(draftId)}#[\\w-]+)$`)
  const lines = body.split('\n')
  const merged: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const url = i + 1 < lines.length ? lines[i + 1].match(inPage)?.[1] : undefined
    if (url && lines[i].trim() !== '') {
      const bullet = lines[i].match(/^(\s*)- /)
      merged.push(bullet ? `- ${url}` : url)
      labels[url] = lines[i].replace(/^\s*- /, '').trim()
      i++
    } else {
      merged.push(lines[i])
    }
  }
  return textToEmailHtml(merged.join('\n'), { linkLabels: labels })
}

type Urls = { approve: string; page: string; anchor: (anchor: string) => string }

// The email's text with `shown` removed or left-out lines listed; the rest are counted.
function emailText(top: RoundTop, name: string, urls: Urls, shown: number): string {
  const paragraphs: string[] = []
  if (top.summary) paragraphs.push(cutSentences(top.summary, SUMMARY_MAX_WORDS))
  if (top.counts) paragraphs.push(top.counts)
  // The shown lines are the first `shown` of all of them, both groups counted
  // together. Each group prints its own heading and counts its own hidden
  // lines, so a left-out note risk is never counted as "removed from the brief".
  const groups = [
    {
      heading: approval.removedHeading,
      lines: top.removed.filter((r) => r.kind !== 'missing'),
      moreAnchor: 'removed',
    },
    {
      heading: approval.missingHeading,
      lines: top.removed.filter((r) => r.kind === 'missing'),
      moreAnchor: 'missing',
    },
  ]
  const shownLines = new Set(top.removed.slice(0, shown))
  for (const group of groups) {
    if (group.lines.length === 0) continue
    const items = group.lines
      .filter((r) => shownLines.has(r))
      .map((r) => `- ${r.line}\n  ${urls.anchor(`removed-${r.n}`)}`)
    const left = group.lines.filter((r) => !shownLines.has(r)).length
    if (left > 0) items.push(`- ${approval.removedMore(left)}\n  ${urls.anchor(group.moreAnchor)}`)
    paragraphs.push(group.heading, items.join('\n'))
  }
  if (top.concernCount > 0 && top.firstConcern) {
    paragraphs.push(
      `${approval.concernsLine(top.concernCount, top.firstConcern)}\n${urls.anchor('concerns')}`
    )
  }
  if (top.firstQuestion) paragraphs.push(approval.firstQuestion(name, top.firstQuestion))
  paragraphs.push(
    `${approval.linkLine(approval.approveLabel(name))}\n${urls.approve}`,
    `${approval.linkLine(approval.pageLabel)}\n${urls.page}`
  )
  return paragraphs.join('\n\n')
}

/**
 * Throws when the draft has no next step or its payload is not a JSON object
 * (a failed draft has neither); the caller catches.
 */
export function buildApprovalEmail({ draftId, draft, project }: ApprovalEmailInput): RoundEmail {
  if (!draft.next_step) throw new Error('approval email: the draft has no next step')
  const payload: unknown = JSON.parse(draft.payload)
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('approval email: the payload is not an object')
  }

  const base = process.env.NEXT_PUBLIC_APP_URL || 'https://ibuild4you.com'
  const name = approvalMakerName(project.makerFirstName)
  const { conversation_number: n } = draft.next_step
  const urls: Urls = {
    approve: `${base}/rounds/${draftId}?approve=1`,
    page: `${base}/rounds/${draftId}`,
    anchor: (anchor) => `${base}/rounds/${draftId}#${anchor}`,
  }

  // The caps do not add up to the word limit on their own, so one removed item
  // fewer is shown (and counted in "and N more") until the text fits, down to
  // one item. A normal round never hits this.
  const top = roundTop(draft)
  let shown = Math.min(REMOVED_EMAIL_CAP, top.removed.length)
  let text = emailText(top, name, urls, shown)
  while (countEmailWords(text) > EMAIL_MAX_WORDS && shown > 1) {
    shown -= 1
    text = emailText(top, name, urls, shown)
  }

  const html = approvalEmailHtml(text, draftId, name)
  const subject = draft.rewrite
    ? approval.subjectRewrite(project.title, n, name)
    : approval.subject(project.title, n, name)
  return { subject, text, html }
}
