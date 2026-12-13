// Where a brief's characters go: one row per top-level field, and the shipped
// list by date. Numbers only, so a script can print it without the brief's
// words. The total is the number the budget check uses (briefSizeChars).
import { BRIEF_CHAR_BUDGET, briefSizeChars } from '@/lib/agent/brief-size'
import { briefWithoutProvenance } from '@/lib/api/brief-merge'

export type BriefSizeRow = { name: string; chars: number; count: number | null } // count: entries of a list, null for a text field
export type ShippedBatchSize = { date: string; chars: number; items: number }
export type BriefSizeTable = {
  total: number // briefSizeChars(content)
  budget: number // BRIEF_CHAR_BUDGET
  rows: BriefSizeRow[]
  shipped: ShippedBatchSize[] // one per date, newest first
  other: number // total minus the rows: key names, quotes, commas, braces
}

// The nine fields the table always shows, in this order, even when absent.
const FIXED_ROWS = [
  'problem',
  'target_users',
  'features',
  'constraints',
  'additional_context',
  'decisions',
  'open_risks',
  'shipped',
  'queued',
]
// The ones that are lists: their count is the array length (0 when absent).
const LIST_ROWS = new Set(['features', 'decisions', 'open_risks', 'shipped', 'queued'])

const NO_DATE = '(no date)'

function jsonLength(value: unknown): number {
  return JSON.stringify(value).length
}

function itemsLength(batch: unknown): number {
  const items = (batch as { items?: unknown } | null)?.items
  return Array.isArray(items) ? items.length : 0
}

function batchDate(batch: unknown): string {
  const date = (batch as { date?: unknown } | null)?.date
  // Only the first ten characters of an ISO-looking date become a row name, so
  // the same day groups into one row and any words after it never print.
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date)) return date.slice(0, 10)
  return NO_DATE
}

function shippedByDate(shipped: unknown): ShippedBatchSize[] {
  if (!Array.isArray(shipped)) return []
  const byDate = new Map<string, ShippedBatchSize>()
  for (const batch of shipped) {
    const date = batchDate(batch)
    const entry = byDate.get(date) ?? { date, chars: 0, items: 0 }
    entry.chars += jsonLength(batch)
    entry.items += itemsLength(batch)
    byDate.set(date, entry)
  }
  // Newest date first (ISO dates sort as text). Undated batches go last.
  return [...byDate.values()].sort((a, b) => {
    if (a.date === NO_DATE) return b.date === NO_DATE ? 0 : 1
    if (b.date === NO_DATE) return -1
    return a.date < b.date ? 1 : a.date > b.date ? -1 : 0
  })
}

export function briefSizeTable(content: unknown): BriefSizeTable {
  // The same object briefSizeChars measures, so the rows add up to its total.
  const brief: Record<string, unknown> =
    content && typeof content === 'object'
      ? (briefWithoutProvenance(content as { decisions?: unknown }) as Record<string, unknown>)
      : {}

  const unknownKeys = Object.keys(brief)
    .filter((key) => !FIXED_ROWS.includes(key))
    .sort()

  const rows: BriefSizeRow[] = [...FIXED_ROWS, ...unknownKeys].map((name) => {
    const value = brief[name]
    const chars = value === undefined ? 0 : jsonLength(value)
    let count: number | null = null
    if (LIST_ROWS.has(name) || Array.isArray(value)) count = Array.isArray(value) ? value.length : 0
    return { name, chars, count }
  })

  const total = briefSizeChars(content)
  return {
    total,
    budget: BRIEF_CHAR_BUDGET,
    rows,
    shipped: shippedByDate(brief.shipped),
    other: total - rows.reduce((sum, row) => sum + row.chars, 0),
  }
}
