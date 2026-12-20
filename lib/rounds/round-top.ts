// The short top of a drafted round, shared by the approval email and the
// Review page. Pure and free of server-only imports: the page uses it.
import { copy } from '@/lib/copy'
import { roundDrops } from './drops'
import type { RewriteCountKey, RoundDraft } from './types'

export const REASON_MAX_WORDS = 15

// One line: every run of whitespace is one space, trimmed.
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

// The text as one line, cut to `max` words; a cut text ends in "…".
export function cutWords(text: string, max: number): string {
  const words = oneLine(text)
    .split(' ')
    .filter((w) => w !== '')
  if (words.length <= max) return words.join(' ')
  return `${words.slice(0, max).join(' ')}…`
}

export const SUMMARY_MAX_WORDS = 90
export const LINE_MAX_WORDS = 25
export const FALLBACK_WORDS = 12
// How much of an item's text names it in front of the curator's reason.
export const NAME_WORDS = 6
export const REMOVED_EMAIL_CAP = 5
export const EMAIL_MAX_WORDS = 240
// The prefix copy.brief.patchPreview puts on its counts line.
export const CHANGES_PREFIX = 'Changes: '

export type RemovedLine = {
  n: number // 1-based: risks, then queued, then left-out note risks; the page anchor is `removed-${n}`
  kind: 'risk' | 'queued' | 'missing' // 'missing' is left out of the brief, not taken out of it
  text: string // the stored text, whole
  line: string // the text cut to NAME_WORDS, then the curator's reason; or the text cut to FALLBACK_WORDS
  fromCurator: boolean
}
export type RoundTop = {
  summary: string | null // trimmed, whole (the email cuts it)
  counts: string | null
  removed: RemovedLine[] // all of them (the email caps)
  concernCount: number
  firstConcern: string | null // cut to LINE_MAX_WORDS
  firstQuestion: string | null // cut to LINE_MAX_WORDS; null on a reminder round
}
// The page reads drafts from the API, which may lack any field.
export type RoundTopDraft = Partial<
  Pick<
    RoundDraft,
    | 'payload'
    | 'preview_lines'
    | 'asked_for'
    | 'curator_notes'
    | 'next_step'
    | 'rewrite'
    | 'removed_reasons'
  >
>

function sentences(text: string): string[] {
  return oneLine(text)
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean)
}

// Whole sentences while the running word count stays within `max`. When not
// even the first fits, the text cut to `max` words.
export function cutSentences(text: string, max: number): string {
  const kept: string[] = []
  let total = 0
  for (const sentence of sentences(text)) {
    total += sentence.split(' ').length
    if (total > max) break
    kept.push(sentence)
  }
  if (kept.length === 0) return cutWords(text, max)
  return kept.join(' ')
}

// Words as a reader counts them: URLs, dashes and middots are not words.
export function countEmailWords(text: string): number {
  return text.split(/\s+/).filter((t) => !/^https?:\/\//.test(t) && /[\p{L}\p{N}]/u.test(t)).length
}

// The question the welcome ends on, or null when it does not end on one.
export function lastQuestion(welcome: string): string | null {
  const lines = welcome.split('\n').filter((l) => l.trim() !== '')
  const last = lines[lines.length - 1]
  if (!last) return null
  const sentence = sentences(last.trim().replace(/^(?:- |• )/, '')).pop()
  if (!sentence || !sentence.endsWith('?')) return null
  return cutWords(sentence, LINE_MAX_WORDS)
}

// What the round changes, as one line: the rewrite's sizes and counts, or the
// preview's "Changes:" line with "dropped" read as "removed".
export function countsLine(draft: RoundTopDraft): string | null {
  const approval = copy.rounds.approval
  if (draft.rewrite) {
    const { rewrite } = draft
    const parts = (Object.keys(approval.rewriteCountLabels) as RewriteCountKey[]).map(
      (key) =>
        `${approval.rewriteCountLabels[key]} ${rewrite.counts[key].before} to ${rewrite.counts[key].after}`
    )
    return approval.rewriteCountsLine(rewrite.size_before, rewrite.size_after, parts)
  }
  const line = (draft.preview_lines ?? []).find((l) => l.startsWith(CHANGES_PREFIX))
  if (line === undefined) return null
  const rest = line.slice(CHANGES_PREFIX.length)
  if (rest.startsWith('none')) return approval.nothingChanges
  if (rest.startsWith('not evaluated')) return null
  return rest.replace(/\bdropped\b/g, 'removed')
}

// Every risk and queued item the round takes out, numbered, each with the
// curator's reason when one was matched, else the text cut short. A reason
// alone does not say which item it is about ("Reworded with the build
// status."), so the item's first words go in front of it. After them,
// numbered on, the open risks a folded note added that the brief leaves out:
// always the text cut short, as no curator sentence is about a risk that was
// never in the live brief.
export function removedLines(draft: RoundTopDraft): RemovedLine[] {
  const reasons = new Map<string, string>()
  for (const entry of Array.isArray(draft.removed_reasons) ? draft.removed_reasons : []) {
    if (!entry || typeof entry.text !== 'string' || typeof entry.reason !== 'string') continue
    if (!reasons.has(entry.text)) reasons.set(entry.text, entry.reason)
  }
  const drops = roundDrops(draft.asked_for)
  const items: Array<{ kind: RemovedLine['kind']; text: string }> = [
    ...drops.risks.map((text) => ({ kind: 'risk' as const, text })),
    ...drops.queued.map((text) => ({ kind: 'queued' as const, text })),
    ...drops.missing.map((text) => ({ kind: 'missing' as const, text })),
  ]
  return items.map(({ kind, text }, i) => {
    const reason = kind === 'missing' ? undefined : reasons.get(text)
    return {
      n: i + 1,
      kind,
      text,
      line:
        reason !== undefined
          ? `${cutWords(text, NAME_WORDS)}: ${cutWords(reason, REASON_MAX_WORDS)}`
          : cutWords(text, FALLBACK_WORDS),
      fromCurator: reason !== undefined,
    }
  })
}

function welcomeOf(payload: string | undefined): string {
  if (typeof payload !== 'string') return ''
  try {
    const parsed: unknown = JSON.parse(payload)
    if (typeof parsed !== 'object' || parsed === null) return ''
    const welcome = (parsed as Record<string, unknown>).welcome_message
    return typeof welcome === 'string' ? welcome : ''
  } catch {
    return ''
  }
}

export function roundTop(draft: RoundTopDraft): RoundTop {
  const summaryText = draft.curator_notes?.summary_for_builder
  const summary =
    typeof summaryText === 'string' && summaryText.trim() !== '' ? summaryText.trim() : null
  const concerns = (draft.curator_notes?.concerns ?? []).filter(
    (c): c is string => typeof c === 'string' && c.trim() !== ''
  )
  return {
    summary,
    counts: countsLine(draft),
    removed: removedLines(draft),
    concernCount: concerns.length,
    firstConcern: concerns.length > 0 ? cutWords(concerns[0], LINE_MAX_WORDS) : null,
    firstQuestion:
      draft.next_step?.kind === 'remind' ? null : lastQuestion(welcomeOf(draft.payload)),
  }
}
