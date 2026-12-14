import { describe, expect, it } from 'vitest'
import { briefSizeChars } from '@/lib/agent/brief-size'
import { briefSizeTable } from '@/lib/rounds/size-table'
import { rewriteSizeBlock } from '@/lib/rounds/size-prompt'
import { overBudgetBrief } from './fixtures/over-budget'

const brief = {
  problem: 'P',
  target_users: 'T',
  features: ['f1', 'f2'],
  constraints: '',
  additional_context: '',
  decisions: [{ topic: 'A', decision: 'B', locked: true }],
  open_risks: ['r1', { text: 'r2', owner: 'maker' }],
  shipped: [
    { date: '2026-12-01', items: ['a', 'b'] },
    { date: '2026-12-10', items: ['c'] },
    { date: '2026-12-01', items: ['d'] },
    { items: ['e'] },
  ],
  queued: ['q1'],
}

const n = (value: number) => value.toLocaleString('en-US')
const lines = (block: string) => block.split('\n')

describe('rewriteSizeBlock', () => {
  it('gives the whole block for a small brief', () => {
    const table = briefSizeTable(brief)
    const row = (name: string) => table.rows.find((r) => r.name === name)!.chars
    const day = (date: string) => table.shipped.find((s) => s.date === date)!.chars
    const expected = [
      '<brief_size>',
      "Where the current brief's characters are: one line per field, the shipped list also by batch date (newest first). Counted the same way as the Current size line in <current_brief>.",
      'problem: 3',
      'target_users: 3',
      'features: 11 (2 entries)',
      'constraints: 2',
      'additional_context: 2',
      `decisions: ${n(row('decisions'))} (1 entry)`,
      `open_risks: ${n(row('open_risks'))} (2 entries)`,
      `shipped: ${n(row('shipped'))} (4 batches, 5 items)`,
      `  2026-12-10: ${n(day('2026-12-10'))} (1 item)`,
      `  2026-12-01: ${n(day('2026-12-01'))} (3 items)`,
      `  (no date): ${n(day('(no date)'))} (1 item)`,
      'queued: 6 (1 entry)',
      `other: ${n(table.other)} (key names and punctuation)`,
      `Total: ${n(table.total)}. Target: 16,000; over 20,000 the round fails. To cut: 0.`,
      '</brief_size>',
    ].join('\n')
    expect(rewriteSizeBlock(brief)).toBe(expected)
  })

  it('gives the cut for a brief over the target', () => {
    const t = briefSizeChars(overBudgetBrief)
    const all = lines(rewriteSizeBlock(overBudgetBrief))
    expect(all[all.length - 2]).toBe(
      `Total: ${n(t)}. Target: 16,000; over 20,000 the round fails. To cut: at least ${n(t - 16000)}, plus whatever the notes and build reports add.`
    )
  })

  it('never prints a date that is not an ISO date', () => {
    const block = rewriteSizeBlock({
      shipped: [{ date: 'the week Robin was away', items: ['x'] }],
    })
    expect(block).toContain('  (no date): ')
    expect(block).not.toContain('Robin')
  })

  it('holds no entry text', () => {
    const block = rewriteSizeBlock(overBudgetBrief)
    for (const word of ['Filler feature', 'Stripe', 'sticker']) {
      expect(block).not.toContain(word)
    }
  })

  it('gives an unknown key its own row and still adds up', () => {
    const block = rewriteSizeBlock({ ...brief, extras: ['a'] })
    const all = lines(block)
    const queuedAt = all.findIndex((line) => line.startsWith('queued:'))
    expect(all[queuedAt + 1]).toBe('extras: 5 (1 entry)')

    const total = Number(/^Total: ([\d,]+)\./m.exec(block)![1].replace(/,/g, ''))
    const rowLines = all.slice(all.findIndex((l) => l.startsWith('problem:')))
    const sum = rowLines
      .filter((line) => /^[a-z_]+: [\d,]+/.test(line))
      .reduce((acc, line) => acc + Number(/^[a-z_]+: ([\d,]+)/.exec(line)![1].replace(/,/g, '')), 0)
    expect(sum).toBe(total)
  })

  it('says one entry, one batch and one item in the singular', () => {
    const one = { features: ['x'], shipped: [{ date: '2026-12-01', items: ['a'] }] }
    const table = briefSizeTable(one)
    const row = (name: string) => table.rows.find((r) => r.name === name)!.chars
    const all = lines(rewriteSizeBlock(one))
    expect(all).toContain(`features: ${n(row('features'))} (1 entry)`)
    expect(all).toContain(`shipped: ${n(row('shipped'))} (1 batch, 1 item)`)
    expect(all).toContain(`  2026-12-01: ${n(table.shipped[0].chars)} (1 item)`)
  })

  it('keeps the plural for zero', () => {
    const block = rewriteSizeBlock({ features: [] })
    expect(block).toMatch(/^features: [\d,]+ \(0 entries\)$/m)
  })

  it('says zero to cut at or under the target', () => {
    expect(rewriteSizeBlock(brief)).not.toContain('To cut: -')
    expect(rewriteSizeBlock({})).toContain('To cut: 0.\n')
    expect(rewriteSizeBlock({})).not.toContain('at least')
  })
})
