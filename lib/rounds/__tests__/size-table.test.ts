import { describe, expect, it } from 'vitest'
import { briefSizeChars, BRIEF_CHAR_BUDGET } from '@/lib/agent/brief-size'
import { briefSizeTable } from '@/lib/rounds/size-table'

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

describe('briefSizeTable', () => {
  it('measures the total as the budget code does', () => {
    const table = briefSizeTable(brief)
    expect(table.total).toBe(briefSizeChars(brief))
    expect(table.budget).toBe(BRIEF_CHAR_BUDGET)
  })

  it('gives every row its JSON length and the rest as other', () => {
    const table = briefSizeTable(brief)
    expect(table.rows.map((r) => r.name)).toEqual([
      'problem', 'target_users', 'features', 'constraints', 'additional_context',
      'decisions', 'open_risks', 'shipped', 'queued',
    ])
    const row = (name: string) => table.rows.find((r) => r.name === name)!
    expect(row('features')).toEqual({ name: 'features', chars: JSON.stringify(brief.features).length, count: 2 })
    expect(row('problem')).toEqual({ name: 'problem', chars: 3, count: null })
    expect(row('shipped').count).toBe(4)
    expect(table.other).toBe(table.total - table.rows.reduce((sum, r) => sum + r.chars, 0))
    expect(table.other).toBeGreaterThan(0)
  })

  it('groups shipped by date, newest first, with undated batches last', () => {
    const { shipped } = briefSizeTable(brief)
    expect(shipped.map((s) => s.date)).toEqual(['2026-12-10', '2026-12-01', '(no date)'])
    expect(shipped[1].items).toBe(3)
    expect(shipped[1].chars).toBe(
      JSON.stringify(brief.shipped[0]).length + JSON.stringify(brief.shipped[2]).length
    )
  })

  it('uses a date as a row name only when it starts like an ISO date', () => {
    const { shipped } = briefSizeTable({
      shipped: [
        { date: '2026-12-05', items: ['a'] },
        { date: '', items: ['b'] },
        { date: 'purple elephants on the moon', items: ['c'] },
      ],
    })
    expect(shipped.map((s) => s.date)).toEqual(['2026-12-05', '(no date)'])
    expect(shipped[1].items).toBe(2)
  })

  it('names a row by the first ten characters of an ISO date, never the rest', () => {
    const table = briefSizeTable({
      shipped: [
        { date: '2026-12-05 first pass for someone', items: ['a'] },
        { date: '2026-12-05T10:00:00Z', items: ['b'] },
        { date: '2026-12-05', items: ['c'] },
      ],
    })
    expect(table.shipped.map((s) => s.date)).toEqual(['2026-12-05'])
    expect(table.shipped[0].items).toBe(3)
    expect(JSON.stringify(table)).not.toContain('first pass')
  })

  it('puts a whitespace-only date and a non-string date under (no date)', () => {
    const { shipped } = briefSizeTable({
      shipped: [
        { date: '   ', items: ['a'] },
        { date: 20261205, items: ['b'] },
      ],
    })
    expect(shipped.map((s) => s.date)).toEqual(['(no date)'])
    expect(shipped[0].items).toBe(2)
  })

  it('does not count decision provenance', () => {
    const stamped = { ...brief, decisions: [{ ...brief.decisions[0], decided_at: '2026-12-01T00:00:00.000Z', decided_in_session: 'sess-1' }] }
    expect(briefSizeTable(stamped).total).toBe(briefSizeChars(stamped))
    expect(briefSizeTable(stamped).total).toBe(briefSizeTable(brief).total)
  })

  it('prints all nine rows for a brief with no optional lists', () => {
    const table = briefSizeTable({ problem: 'P', target_users: '', features: [], constraints: '', additional_context: '' })
    expect(table.rows).toHaveLength(9)
    expect(table.rows.find((r) => r.name === 'shipped')).toEqual({ name: 'shipped', chars: 0, count: 0 })
    expect(table.shipped).toEqual([])
  })

  it('adds an unknown key after the nine, and reads a non-object as empty', () => {
    expect(briefSizeTable({ ...brief, zebra: 'z' }).rows[9]).toEqual({ name: 'zebra', chars: 3, count: null })
    expect(briefSizeTable(null).total).toBe(2)
  })
})
