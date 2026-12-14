// The <brief_size> block: where the current brief's characters are, so a
// rewrite round knows what to cut. It holds numbers, the brief's own top-level
// key names and ISO dates only, never an entry's text. curatorUserContent
// appends it to the curator's user message in rewrite mode.
import { BRIEF_CHAR_BUDGET, BRIEF_WARN_CHARS } from '@/lib/agent/brief-size'
import { briefSizeTable } from '@/lib/rounds/size-table'

const n = (value: number) => value.toLocaleString('en-US')
// "1 entry", "0 entries", "2 entries": the singular for exactly one.
const count = (value: number, one: string, many: string) =>
  `${n(value)} ${value === 1 ? one : many}`

export function rewriteSizeBlock(brief: unknown): string {
  const table = briefSizeTable(brief)
  const lines = [
    '<brief_size>',
    "Where the current brief's characters are: one line per field, the shipped list also by batch date (newest first). Counted the same way as the Current size line in <current_brief>.",
  ]

  for (const row of table.rows) {
    if (row.name === 'shipped') {
      const items = table.shipped.reduce((sum, batch) => sum + batch.items, 0)
      const batches = count(row.count ?? 0, 'batch', 'batches')
      lines.push(`shipped: ${n(row.chars)} (${batches}, ${count(items, 'item', 'items')})`)
      for (const batch of table.shipped) {
        lines.push(`  ${batch.date}: ${n(batch.chars)} (${count(batch.items, 'item', 'items')})`)
      }
    } else if (row.count === null) {
      lines.push(`${row.name}: ${n(row.chars)}`)
    } else {
      lines.push(`${row.name}: ${n(row.chars)} (${count(row.count, 'entry', 'entries')})`)
    }
  }

  lines.push(`other: ${n(table.other)} (key names and punctuation)`)
  // Never negative: a brief at or under the target has nothing to cut.
  const cut = Math.max(0, table.total - BRIEF_WARN_CHARS)
  // The cut is a floor: the notes and build reports folded in this round add
  // characters the table cannot see yet.
  const cutText =
    cut === 0 ? '0.' : `at least ${n(cut)}, plus whatever the notes and build reports add.`
  lines.push(
    `Total: ${n(table.total)}. Target: ${n(BRIEF_WARN_CHARS)}; over ${n(BRIEF_CHAR_BUDGET)} the round fails. To cut: ${cutText}`
  )
  lines.push('</brief_size>')
  return lines.join('\n')
}
