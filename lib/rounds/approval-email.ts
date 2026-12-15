// Builder-facing email: a round is drafted and waits for the owner's yes. It
// says what Approve will do, what the patch changes in the brief, the welcome
// the maker will get word for word, and carries the two links. A pure builder:
// it reads nothing and sends nothing. Nothing here is sent to a maker.
import { BRIEF_CHAR_BUDGET } from '@/lib/agent/brief-size'
import { copy } from '@/lib/copy'
import { textToEmailHtml, type LinkLabels } from '@/lib/email/html'
import { LOCALE_NAMES, isLocale } from '@/lib/locale'
import { DROP_LIST_CAP, capList, roundDrops } from './drops'
import type { RoundEmail } from './send-email'
import type { AskedFor, RewriteCountKey, RoundDraft } from './types'

export interface ApprovalEmailInput {
  draftId: string
  // A pending draft: payload, preview_lines, asked_for, curator_notes, next_step,
  // memory_updates, memory_refused, warnings, stamp and cost_usd are read.
  draft: RoundDraft
  project: {
    title: string
    slug: string
    makerFirstName: string | null
    language: string | null
    // The project's session mode now; the email lists the payload's mode only
    // when it differs.
    sessionMode: string | null
  }
  // Topics of locked decisions with a contest waiting on the live brief.
  contestedTopics: string[]
}

const approval = copy.rounds.approval

// The order the lists of what the patch changes are shown in.
const ASKED_ORDER: (keyof AskedFor)[] = [
  'new_decisions',
  'revised_decisions',
  'decisions_dropped',
  'new_queued',
  'queued_dropped',
  'new_features',
  'features_dropped',
  'new_risks',
  'risks_reassigned',
  'risks_dropped',
  'risks_settled',
  'shipped_added',
  'shipped_removed',
  'fields_replaced',
]

// One paragraph of list items. textToEmailHtml makes a list of a paragraph
// whose lines all start with "- ", so the label above it is its own paragraph.
// An item with a newline in it would end that list (and a blank line would end
// the paragraph), so its later lines are indented: textToEmailHtml reads an
// indented line as part of the bullet above it.
function bullets(items: string[]): string {
  return items.map((item) => `- ${item.trim().replace(/\s*\n\s*/g, '\n  ')}`).join('\n')
}

// The payload's values that are not empty strings, as a list of strings.
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
}

function nonBlank(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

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
 * The link labels for an approval email's HTML, read from its text. The two
 * URLs are found by their fixed shapes, `/rounds/<draftId>?approve=1` and
 * `&draft=<draftId>`, so a caller that stored only the text gets the same HTML.
 * `makerName` is the name as the email shows it (approvalMakerName).
 */
export function approvalLinkLabels(text: string, draftId: string, makerName: string): LinkLabels {
  const id = escapeRegExp(draftId)
  const labels: LinkLabels = {}
  const approveUrl = text.match(new RegExp(`https?://\\S+/rounds/${id}\\?approve=1(?=\\s|$)`))
  if (approveUrl) labels[approveUrl[0]] = approval.approveLabel(makerName)
  const editUrl = text.match(new RegExp(`https?://\\S+&draft=${id}(?=\\s|$)`))
  if (editUrl) labels[editUrl[0]] = approval.editLabel
  return labels
}

/**
 * The HTML of an approval email, from its text. The two label lines above the
 * links are left out of the HTML, where the link itself carries the label. The
 * lines are found by their exact text, not by position.
 */
export function approvalEmailHtml(text: string, draftId: string, makerName: string): string {
  let body = text
  for (const label of [approval.approveLabel(makerName), approval.editLabel]) {
    body = body.replace(`${approval.linkLine(label)}\n`, '')
  }
  return textToEmailHtml(body, { linkLabels: approvalLinkLabels(text, draftId, makerName) })
}

/**
 * The email's text for the /rounds/[id] page: the same text without the two
 * link paragraphs (a label line followed by its URL). The page has its own
 * buttons. A link paragraph is found by its second line being one of the two
 * URLs, so no maker name is needed. Free of server-only imports: a client page
 * uses it.
 *
 * With `drops` (the counts of roundDrops for the draft), what the page's own
 * box already names is left out too: the "Approving takes out of the brief"
 * line, and the dropped-risks and dropped-queued labels each with the list
 * under it. The email caps those lists; the box shows them whole. They are
 * found by their exact text, so a draft whose email was built before those
 * texts existed keeps all of its text.
 */
export function approvalPageText(
  text: string,
  draftId: string,
  drops?: { risks: number; queued: number }
): string {
  const id = escapeRegExp(draftId)
  const linkUrl = new RegExp(`^https?://\\S+(?:/rounds/${id}\\?approve=1|&draft=${id})$`)
  const paragraphs = text.split('\n\n').filter((paragraph) => {
    const lines = paragraph.split('\n')
    return !(lines.length === 2 && linkUrl.test(lines[1]))
  })
  if (!drops || (drops.risks === 0 && drops.queued === 0)) return paragraphs.join('\n\n')

  const dropsLine = approval.dropsLine(drops.risks, drops.queued)
  const listLabels = [approval.askedLabels.risks_dropped, approval.askedLabels.queued_dropped]
  const kept: string[] = []
  for (let i = 0; i < paragraphs.length; i++) {
    if (paragraphs[i] === dropsLine) continue
    // A label and the list paragraph under it go together.
    if (listLabels.includes(paragraphs[i]) && paragraphs[i + 1]?.startsWith('- ')) {
      i++
      continue
    }
    kept.push(paragraphs[i])
  }
  return kept.join('\n\n')
}

/**
 * Throws when the draft has no next step or its payload is not a JSON object
 * (a failed draft has neither); the caller catches.
 */
export function buildApprovalEmail({
  draftId,
  draft,
  project,
  contestedTopics,
}: ApprovalEmailInput): RoundEmail {
  if (!draft.next_step) throw new Error('approval email: the draft has no next step')
  const payload: unknown = JSON.parse(draft.payload)
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new Error('approval email: the payload is not an object')
  }
  const fields = payload as Record<string, unknown>

  const base = process.env.NEXT_PUBLIC_APP_URL || 'https://ibuild4you.com'
  const name = approvalMakerName(project.makerFirstName)
  const { kind, conversation_number: n } = draft.next_step

  // A draft stored before rewrite rounds existed has no `rewrite`: a patch round.
  const rewrite = draft.rewrite ?? null

  // 1. What Approve does. A rewrite round also says how much shorter the brief
  // gets and how many entries of each kind it keeps.
  const paragraphs = [
    rewrite ? approval.firstLineRewrite(kind, n, name) : approval.firstLine(kind, n, name),
  ]
  if (rewrite) {
    const counts = (Object.keys(approval.rewriteCountLabels) as RewriteCountKey[]).map(
      (key) =>
        `${approval.rewriteCountLabels[key]} ${rewrite.counts[key].before} to ${rewrite.counts[key].after}`
    )
    paragraphs.push(
      approval.rewriteSize(rewrite.size_before, rewrite.size_after, BRIEF_CHAR_BUDGET),
      approval.rewriteCounts(counts)
    )
  }

  // What the round takes out of the brief unanswered, counted in full; the
  // lists below name them.
  const drops = roundDrops(draft.asked_for)
  if (drops.risks.length > 0 || drops.queued.length > 0) {
    paragraphs.push(approval.dropsLine(drops.risks.length, drops.queued.length))
  }

  // 2. What is new, from the lists code derived; then the curator's own words.
  paragraphs.push(rewrite ? approval.rewriteChanges : approval.newFrom(name))
  // A stored draft may lack a list (or all of them): that reads as empty.
  const askedList = (key: keyof AskedFor): string[] => draft.asked_for?.[key] ?? []
  const changed = ASKED_ORDER.filter((key) => askedList(key).length > 0)
  if (changed.length > 0) {
    for (const key of changed) {
      // Only the two dropped lists are capped; the Review page shows them whole.
      const items =
        key === 'queued_dropped' || key === 'risks_dropped'
          ? capList(askedList(key), DROP_LIST_CAP, approval.dropsMore)
          : askedList(key)
      paragraphs.push(approval.askedLabels[key], bullets(items))
    }
  } else {
    paragraphs.push(approval.nothingChanges)
  }
  const summary = nonBlank(draft.curator_notes?.summary_for_builder)
  if (summary) paragraphs.push(`${approval.curatorSummary}\n${summary.trim()}`)

  // 3. The welcome, exactly as stored.
  const welcome = nonBlank(fields.welcome_message)
  if (welcome) {
    const language = project.language
    const languageName =
      isLocale(language) && language !== 'en' ? LOCALE_NAMES[language] : null
    paragraphs.push(approval.welcomeHeading(name, languageName), welcome)
  }

  // 4. The line the Brief tab would show under the paste box.
  if (draft.preview_lines.length > 0) {
    paragraphs.push([approval.pasteBoxLine, ...draft.preview_lines].join('\n'))
  }

  // 5. What else the payload sets, and what the import would warn about.
  const other: string[] = []
  const sessionMode = nonBlank(fields.session_mode)
  if (sessionMode && sessionMode !== project.sessionMode) other.push(approval.sessionMode(sessionMode))
  const seedQuestions = stringList(fields.seed_questions)
  if (seedQuestions.length > 0) other.push(approval.seedQuestions, bullets(seedQuestions))
  const directives = stringList(fields.builder_directives)
  if (directives.length > 0) other.push(approval.directives, bullets(directives))
  const context = nonBlank(fields.context)
  if (context) other.push(`${approval.context}\n${context.trim()}`)
  if (other.length > 0) paragraphs.push(approval.otherChanges, ...other)
  if (draft.warnings.length > 0) {
    paragraphs.push(approval.importWarnings, bullets(draft.warnings))
  }

  // 6. The curator's concerns, its memory, and a contest waiting on the brief.
  const concerns = draft.curator_notes?.concerns ?? []
  if (concerns.length > 0) paragraphs.push(approval.concerns, bullets(concerns))
  if (draft.memory_updates.length > 0) {
    paragraphs.push(approval.memoryRewritten(draft.memory_updates.map((u) => u.file)))
  }
  if (draft.memory_refused.length > 0) {
    const refused = draft.memory_refused.map((r) =>
      approval.memoryRefusedItem(r.file, approval.memoryRefusalReason[r.reason])
    )
    paragraphs.push(approval.memoryRefused, bullets(refused))
  }
  if (rewrite && rewrite.locks_restored.length > 0) {
    paragraphs.push(approval.rewriteLocksRestored(rewrite.locks_restored))
  }
  if (contestedTopics.length > 0) paragraphs.push(approval.contested(contestedTopics))

  // 7. The two links, each under its label.
  const approveUrl = `${base}/rounds/${draftId}?approve=1`
  const editUrl = `${base}/projects/${project.slug}?tab=brief&draft=${draftId}`
  paragraphs.push(
    `${approval.linkLine(approval.approveLabel(name))}\n${approveUrl}`,
    `${approval.linkLine(approval.editLabel)}\n${editUrl}`
  )

  // 8. What the draft was made from.
  paragraphs.push(
    approval.footer(
      draft.stamp.brief_version,
      draft.stamp.note_ids.length,
      draft.stamp.report_ids.length,
      draft.cost_usd,
      draftId
    )
  )

  const text = paragraphs.join('\n\n')
  const html = approvalEmailHtml(text, draftId, name)
  const subject = rewrite
    ? approval.subjectRewrite(project.title, n, name)
    : approval.subject(project.title, n, name)
  return { subject, text, html }
}
