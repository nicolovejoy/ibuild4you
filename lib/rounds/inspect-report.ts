// Text lines for the read-only round inspection script: one draft, and the
// live brief's size table. Counts and numbers only. A brief's or a maker's
// words never go into a line (see errorLine and the unmatched counts).
import { pacificDay } from '@/lib/rounds/budget'
import { briefSizeTable, type BriefSizeTable } from '@/lib/rounds/size-table'
import type { RoundDraft } from '@/lib/rounds/types'

export type DraftMode = 'rewrite' | 'patch' | 'unknown'

// A draft has no mode field, so it is derived. A failed draft stores no
// payload, so only its error code can say it was a rewrite.
export function draftMode(draft: Partial<RoundDraft>): DraftMode {
  if (draft.rewrite || draft.error?.code === 'rewrite_over_budget') return 'rewrite'
  if (typeof draft.payload !== 'string' || draft.payload === '') return 'unknown'
  try {
    const parsed: unknown = JSON.parse(draft.payload)
    if (parsed && typeof parsed === 'object') {
      if ('brief' in parsed) return 'rewrite'
      if ('brief_patch' in parsed) return 'patch'
    }
  } catch {
    // An unparsable payload is unknown.
  }
  return 'unknown'
}

const num = (n: number | null | undefined): string => (n ?? 0).toLocaleString('en-US')
const text = (s: string | null | undefined): string => s || '-'

function createdLine(createdAt: string | undefined): string {
  if (!createdAt) return '  created   -'
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return `  created   ${createdAt}`
  return `  created   ${createdAt} (Pacific day ${pacificDay(date)})`
}

// Codes whose message is a fixed sentence or an SDK error, with no brief or
// maker words (ruling in docs/superpowers/plans/2026-12-13-round-read-scripts.md).
// Any other code, invalid_payload included, is withheld: its message can quote
// the model's answer, which holds the maker's words. A code added later fails closed.
const SAFE_ERROR_CODES = [
  'rewrite_over_budget',
  'no_brief',
  'no_welcome',
  'drop_unmatched',
  'model_failed',
  'over_budget',
]

function errorLine(error: NonNullable<RoundDraft['error']>): string {
  if (SAFE_ERROR_CODES.includes(error.code)) return `  error     ${error.code}: ${text(error.message)}`
  const length = (error.message ?? '').length
  return `  error     ${error.code}: (message withheld, ${num(length)} characters; it can quote the answer)`
}

type RewriteCounts = NonNullable<RoundDraft['rewrite']>['counts']

export function draftReportLines(id: string, draft: Partial<RoundDraft>): string[] {
  const lines = [`draft ${id}`, createdLine(draft.created_at)]
  lines.push(`  state     ${text(draft.state)}   trigger ${text(draft.trigger)}   mode ${draftMode(draft)}`)

  if (draft.error) {
    lines.push(errorLine(draft.error))
    // Counts per list only: the unmatched texts are brief words.
    const unmatched = draft.error.unmatched
    if (unmatched) {
      const counts = Object.entries(unmatched).map(([list, texts]) => `${list} ${num(texts?.length)}`)
      if (counts.length > 0) lines.push(`  unmatched ${counts.join(', ')}`)
    }
  }

  // The approve's failure: the code only, a message is never printed.
  if (draft.apply_error) lines.push(`  apply_error ${text(draft.apply_error.code)}`)

  const usage = draft.usage
  lines.push(`  model     ${text(draft.model)}`)
  lines.push(
    `  usage     input ${num(usage?.input_tokens)}, output ${num(usage?.output_tokens)}, ` +
      `cache read ${num(usage?.cache_read_input_tokens)}, cache write ${num(usage?.cache_creation_input_tokens)}`
  )
  lines.push(`  cost      $${(draft.cost_usd ?? 0).toFixed(2)}`)
  lines.push(
    `  stamp     brief version ${num(draft.stamp?.brief_version)}, ` +
      `notes ${num(draft.stamp?.note_ids?.length)}, reports ${num(draft.stamp?.report_ids?.length)}`
  )

  const rewrite = draft.rewrite
  if (rewrite) {
    const pair = (key: keyof RewriteCounts) =>
      `${key} ${num(rewrite.counts?.[key]?.before)} -> ${num(rewrite.counts?.[key]?.after)}`
    lines.push(
      `  rewrite   size ${num(rewrite.size_before)} -> ${num(rewrite.size_after)}; ` +
        `${pair('decisions')}; ${pair('features')}; ${pair('open_risks')}; ${pair('queued')}; ${pair('shipped_items')}; ` +
        `locks restored ${num(rewrite.locks_restored?.length)}`
    )
  }

  lines.push(`  warnings  ${num(draft.warnings?.length)}`)
  return lines
}

export function sizeTableLines(table: BriefSizeTable): string[] {
  const { total, budget } = table
  const verdict = total > budget ? `over by ${num(total - budget)}` : `under by ${num(budget - total)}`
  const lines = [`live brief: ${num(total)} characters (budget ${num(budget)}, ${verdict})`]

  // One name column wide enough for every row, numbers right-aligned. A date
  // row is indented two more spaces and gives those back from its padding.
  const nameWidth = Math.max(20, ...table.rows.map((row) => row.name.length))
  const charsWidth = Math.max(6, num(total).length)
  const line = (name: string, chars: number, note: string, extraIndent = 0) =>
    `  ${' '.repeat(extraIndent)}${name.padEnd(nameWidth - extraIndent)}  ${num(chars).padStart(charsWidth)}${note}`

  for (const row of table.rows) {
    let note = ''
    if (row.name === 'shipped') {
      const items = table.shipped.reduce((sum, batch) => sum + batch.items, 0)
      note = `  (${num(row.count)} batches, ${num(items)} items)`
    } else if (row.count !== null) {
      note = `  (${num(row.count)} entries)`
    }
    lines.push(line(row.name, row.chars, note))
    if (row.name === 'shipped') {
      for (const batch of table.shipped) {
        lines.push(line(batch.date, batch.chars, `  (${num(batch.items)} items)`, 2))
      }
    }
  }
  lines.push(line('other', table.other, '  (key names and punctuation)'))
  return lines
}

// The brief block of the report. A brief document with no content object would
// otherwise print a table of zeros that reads like a tiny brief.
export function briefSectionLines(content: unknown): string[] {
  if (!content || typeof content !== 'object') return ['brief: no content']
  return sizeTableLines(briefSizeTable(content))
}
