// #72 (slice A) — let the intake agent perceive the running prototype via Loop.
//
// Loop already runs as the logged-in maker inside the host app and posts
// feedback rows (bug/idea/other) keyed by the project slug. Rather than build
// headless browsing, this slice feeds those real reports into the agent's system
// prompt so Sam can ground the conversation in what the maker actually saw —
// instead of confabulating a site walkthrough (#69 covered the honesty stopgap).
//
// Since 2026-11-30 Sam is given every open report under a size limit, with who
// sent it, and closed reports only as a count
// (docs/superpowers/specs/2026-11-30-sam-open-feedback-design.md).
//
// Pure helpers here (no Firestore) so selection/formatting is unit-testable; the
// chat routes query the rows and call summarizePrototypeFeedback before building
// the prompt.

import { normalizeFeedbackStatus } from '@/lib/feedback/status'

export interface RawFeedbackRow {
  id?: string // Firestore doc id, set by the fetcher
  type?: string
  body?: string
  page_url?: string
  status?: string
  created_at?: string
  submitter_email?: unknown
  submitter_email_verified?: unknown
  submitter_uid?: unknown
}

// Who sent a report. `verified` is the rule app/api/feedback/route.ts stores
// by: a signed identity from the host app, or a sign-in. Otherwise the address
// was typed by the sender and nobody checked it.
export interface FeedbackSender {
  address: string
  verified: boolean
}

export interface PrototypeFeedbackItem {
  id?: string // Firestore doc id; carried for the note writer, never rendered into a prompt
  type: string
  body: string
  path: string | null // route the report came from, e.g. "/checkout" — host/query stripped
  ageLabel: string // "today", "3 days ago", ...
  createdAt?: string | null // stored UTC time, for the "new since" mark
  sender?: FeedbackSender | null // null = no address on the row
}

// What Sam is given: the open reports that fit, newest first, and two counts.
export interface PrototypeFeedback {
  items: PrototypeFeedbackItem[]
  closedCount: number // closed reports, never listed
  notShownCount: number // older open reports left out by the size limit
}

const BODY_MAX = 500
// The listed lines together stay under this many characters.
export const ITEMS_BUDGET_CHARS = 6000
const NEW_MARK = ' [new since your last conversation]'

// Pull the path off a captured page URL. Loop stores a full URL; the host and
// query string are noise (and mild PII) for the agent — the route is the useful
// signal. Returns null if the URL is missing or unparseable.
function pathFromUrl(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).pathname || '/'
  } catch {
    // Not an absolute URL — if it already looks like a path, keep it.
    return url.startsWith('/') ? url.split('?')[0] : null
  }
}

function ageLabel(createdAt: string | undefined, nowMs: number): string {
  if (!createdAt) return 'recently'
  const then = new Date(createdAt).getTime()
  if (Number.isNaN(then)) return 'recently'
  const days = Math.floor((nowMs - then) / (24 * 60 * 60 * 1000))
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days} days ago`
  if (days < 14) return 'last week'
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`
  return 'a while ago'
}

function truncate(s: string): string {
  const t = s.trim()
  return t.length <= BODY_MAX ? t : t.slice(0, BODY_MAX - 1).trimEnd() + '…'
}

function senderOf(r: RawFeedbackRow): FeedbackSender | null {
  const address = typeof r.submitter_email === 'string' ? r.submitter_email.trim() : ''
  if (!address) return null
  const signedIn = typeof r.submitter_uid === 'string' && r.submitter_uid.length > 0
  return { address, verified: r.submitter_email_verified === true || signedIn }
}

export function senderLabel(sender: FeedbackSender | null | undefined): string {
  if (!sender) return 'sender unknown'
  return sender.verified ? `from ${sender.address}` : `from ${sender.address}, unconfirmed`
}

// One list line. The "new" mark is added by the renderer and is not counted
// against the size limit.
function lineFor(it: PrototypeFeedbackItem): string {
  const where = it.path ? ` (on ${it.path})` : ''
  return `- **${it.type}**${where} — ${it.body} _(${it.ageLabel}; ${senderLabel(it.sender)})_`
}

// Normalize the feedback rows for the prompt. Rows are expected newest-first
// (the fetcher sorts them) with hidden rows already removed. Empty-body rows
// are dropped. Closed rows are counted, not listed. Open rows are listed
// newest first until the size limit is reached; the rest are counted. The
// newest open row is always listed.
export function summarizePrototypeFeedback(rows: RawFeedbackRow[], nowMs: number): PrototypeFeedback {
  const withBody = rows.filter((r) => typeof r.body === 'string' && r.body.trim().length > 0)
  const open = withBody.filter((r) => normalizeFeedbackStatus(r.status) !== 'closed')
  const closedCount = withBody.length - open.length

  const items: PrototypeFeedbackItem[] = []
  let used = 0
  for (const r of open) {
    const item: PrototypeFeedbackItem = {
      id: typeof r.id === 'string' ? r.id : undefined,
      type: typeof r.type === 'string' && r.type ? r.type : 'other',
      body: truncate(r.body as string),
      path: pathFromUrl(r.page_url),
      ageLabel: ageLabel(r.created_at, nowMs),
      createdAt: typeof r.created_at === 'string' ? r.created_at : null,
      sender: senderOf(r),
    }
    const cost = lineFor(item).length + 1 // the newline
    if (items.length > 0 && used + cost > ITEMS_BUDGET_CHARS) break
    items.push(item)
    used += cost
  }
  return { items, closedCount, notShownCount: open.length - items.length }
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

// Render the system-prompt block, or null when no open report is listed. Kept
// next to the summarizer so the wording and the data shape evolve together.
// `newSince` is the time of the last message of the newest earlier
// conversation (UTC ISO); a report created after it is marked new. null or
// undefined (a first conversation) marks nothing.
export function renderPrototypeFeedbackBlock(
  feedback: PrototypeFeedback,
  newSince?: string | null,
): string | null {
  if (feedback.items.length === 0) return null
  const lines = feedback.items.map((it) => {
    const isNew = !!newSince && !!it.createdAt && it.createdAt > newSince
    return lineFor(it) + (isNew ? NEW_MARK : '')
  })
  const counts: string[] = []
  if (feedback.notShownCount > 0) {
    const n = feedback.notShownCount
    counts.push(`${n} older open ${plural(n, 'report is', 'reports are')} not shown.`)
  }
  if (feedback.closedCount > 0) {
    const n = feedback.closedCount
    counts.push(`${n} other ${plural(n, 'report is', 'reports are')} closed and not listed.`)
  }
  const countsBlock = counts.length > 0 ? `\n\n${counts.join(' ')}` : ''
  return `
## What the maker has reported from the prototype

These are the open reports the maker or their testers sent from the running app through the feedback widget, newest first — actual signal from the deployed prototype, not guesses. Use them to ground the conversation: reference specific things that were reported, and if they ask you to "walk me through the site," draw on these.

You still cannot see the live screen yourself, so don't invent UI details beyond what's reported here or what they tell you.

Each report says who sent it. An address marked "unconfirmed" is the one the report came with; the app did not check it. Refer to it normally ("the report from …"). Only when it matters who said something, or the maker asks who sent a report, say the address is unconfirmed. "sender unknown" means the report came with no address; say so if asked.

A report marked "new since your last conversation" arrived after you last spoke with the maker. Say that there are new reports when it fits; do not read the list out.

When the maker decides what to do with a report (not worth doing, already fine, or to be fixed), it is closed after this conversation and not shown again. If their answer is unclear, ask what they want done with it. Never say a report is already closed.

${lines.join('\n')}${countsBlock}
`.trim()
}
