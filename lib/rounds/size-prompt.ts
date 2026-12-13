// The <brief_size> block: where the current brief's characters are, so a
// rewrite round knows what to cut. It holds numbers, the brief's own top-level
// key names and ISO dates only, never an entry's text. curatorUserContent
// appends it to the curator's user message in rewrite mode.
import { BRIEF_WARN_CHARS } from '@/lib/agent/brief-size'
import { briefSizeTable } from '@/lib/rounds/size-table'

const n = (value: number) => value.toLocaleString('en-US')

export function rewriteSizeBlock(brief: unknown): string {
  const table = briefSizeTable(brief)
  const lines = [
    '<brief_size>',
    "Where the current brief's characters are: one line per field, the shipped list also by batch date (newest first). Counted as the size above is counted.",
  ]

  for (const row of table.rows) {
    if (row.name === 'shipped') {
      const items = table.shipped.reduce((sum, batch) => sum + batch.items, 0)
      lines.push(`shipped: ${n(row.chars)} (${n(row.count ?? 0)} batches, ${n(items)} items)`)
      for (const batch of table.shipped) {
        lines.push(`  ${batch.date}: ${n(batch.chars)} (${n(batch.items)} items)`)
      }
    } else if (row.count === null) {
      lines.push(`${row.name}: ${n(row.chars)}`)
    } else {
      lines.push(`${row.name}: ${n(row.chars)} (${n(row.count)} entries)`)
    }
  }

  lines.push(`other: ${n(table.other)} (key names and punctuation)`)
  // Never negative: a brief at or under the target has nothing to cut.
  const cut = Math.max(0, table.total - BRIEF_WARN_CHARS)
  lines.push(`Total: ${n(table.total)}. Target: ${n(BRIEF_WARN_CHARS)}. To cut: ${n(cut)}.`)
  lines.push('</brief_size>')
  return lines.join('\n')
}
