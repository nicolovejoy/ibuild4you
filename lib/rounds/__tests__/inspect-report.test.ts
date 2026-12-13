import { describe, expect, it } from 'vitest'
import { briefSectionLines, draftMode, draftReportLines, sizeTableLines } from '@/lib/rounds/inspect-report'
import { briefSizeTable } from '@/lib/rounds/size-table'
import type { RoundDraft, RoundFailCode } from '@/lib/rounds/types'

const failedRewrite: Partial<RoundDraft> = {
  state: 'failed',
  created_at: '2026-12-13T14:00:30.000Z',
  trigger: 'cron',
  stamp: { brief_version: 74, note_ids: ['n1', 'n2'], report_ids: [] },
  payload: '',
  rewrite: null,
  model: 'claude-x',
  usage: { input_tokens: 24002, output_tokens: 16888 },
  cost_usd: 0.4312,
  warnings: [],
  error: { code: 'rewrite_over_budget', message: 'The rewrite is 21,345 characters, over the budget of 20,000.' },
}

describe('draftMode', () => {
  it('reads the mode from the rewrite summary, the error code or the payload', () => {
    expect(draftMode(failedRewrite)).toBe('rewrite')
    expect(draftMode({ rewrite: { size_before: 1, size_after: 1, counts: {} as never, locks_restored: [] } })).toBe('rewrite')
    expect(draftMode({ payload: JSON.stringify({ brief: {} }) })).toBe('rewrite')
    expect(draftMode({ payload: JSON.stringify({ brief_patch: {} }) })).toBe('patch')
    expect(draftMode({ payload: '', error: { code: 'model_failed', message: 'x' } })).toBe('unknown')
    expect(draftMode({ payload: '{not json' })).toBe('unknown')
  })
})

describe('draftReportLines', () => {
  it('prints a failed rewrite with its message, usage, cost and stamp counts', () => {
    const text = draftReportLines('d1', failedRewrite).join('\n')
    expect(text).toContain('draft d1')
    expect(text).toContain('2026-12-13T14:00:30.000Z (Pacific day 2026-12-13)')
    expect(text).toMatch(/state\s+failed\s+trigger cron\s+mode rewrite/)
    expect(text).toContain('rewrite_over_budget: The rewrite is 21,345 characters, over the budget of 20,000.')
    expect(text).toContain('input 24,002, output 16,888, cache read 0, cache write 0')
    expect(text).toContain('$0.43')
    expect(text).toContain('brief version 74, notes 2, reports 0')
    expect(text).not.toMatch(/^\s+rewrite\s/m)
  })

  it('withholds a message that can quote the answer, and counts unmatched drops', () => {
    const invalid = draftReportLines('d2', {
      ...failedRewrite,
      error: { code: 'invalid_payload', message: 'Unexpected token in "the secret words"' },
    }).join('\n')
    expect(invalid).not.toContain('secret words')
    expect(invalid).toContain('invalid_payload: (message withheld, 38 characters')

    const unmatched = draftReportLines('d3', {
      ...failedRewrite,
      error: {
        code: 'drop_unmatched',
        message: 'A drop in the patch matches nothing in the live brief.',
        unmatched: { features: ['a private feature', 'another'] },
      },
    }).join('\n')
    expect(unmatched).not.toContain('private feature')
    expect(unmatched).toMatch(/unmatched\s+features 2/)
  })

  it('prints the message whole only for the codes known to be safe, and the length for any other', () => {
    for (const code of ['rewrite_over_budget', 'no_brief', 'no_welcome', 'drop_unmatched', 'model_failed', 'over_budget']) {
      const text = draftReportLines('d', { ...failedRewrite, error: { code: code as RoundFailCode, message: 'a fixed sentence' } }).join('\n')
      expect(text).toContain(`error     ${code}: a fixed sentence`)
    }
    const unknown = draftReportLines('d', {
      ...failedRewrite,
      error: { code: 'brand_new_code' as RoundFailCode, message: 'quoted private words' },
    }).join('\n')
    expect(unknown).not.toContain('private')
    expect(unknown).not.toContain('quoted')
    expect(unknown).toContain('brand_new_code: (message withheld, 20 characters')
  })

  it('prints the apply error as its code only, never its message', () => {
    const failed = draftReportLines('d6', {
      ...failedRewrite,
      state: 'apply_failed',
      apply_error: { code: 'stale_brief', message: 'words from the brief' },
    }).join('\n')
    expect(failed).toMatch(/apply_error\s+stale_brief/)
    expect(failed).not.toContain('words from')
    expect(draftReportLines('d7', failedRewrite).join('\n')).not.toContain('apply_error')
  })

  it('prints a rewrite summary as numbers and never a restored topic', () => {
    const pair = { before: 40, after: 38 }
    const text = draftReportLines('d4', {
      ...failedRewrite,
      state: 'pending',
      error: null,
      warnings: ['a warning with words'],
      rewrite: {
        size_before: 22638,
        size_after: 19000,
        counts: { decisions: pair, features: pair, open_risks: pair, queued: pair, shipped_items: pair },
        locks_restored: ['A private topic'],
      },
    }).join('\n')
    expect(text).toContain('size 22,638 -> 19,000; decisions 40 -> 38')
    expect(text).toContain('locks restored 1')
    expect(text).toMatch(/warnings\s+1/)
    expect(text).not.toContain('private topic')
    expect(text).not.toContain('with words')
    expect(text).not.toMatch(/^\s+error\s/m)
  })

  it('prints an old or empty draft without throwing', () => {
    const text = draftReportLines('d5', {}).join('\n')
    expect(text).toContain('draft d5')
    expect(text).toContain('brief version 0, notes 0, reports 0')
    expect(text).not.toContain('Pacific day')
  })
})

describe('sizeTableLines', () => {
  it('prints the total against the budget and one line per row and shipped date', () => {
    const table = briefSizeTable({
      problem: 'P', target_users: '', features: ['f'], constraints: '', additional_context: '',
      shipped: [{ date: '2026-12-10', items: ['a secret item', 'b'] }],
    })
    const lines = sizeTableLines(table)
    expect(lines[0]).toBe(`live brief: ${table.total} characters (budget 20,000, under by ${(20000 - table.total).toLocaleString('en-US')})`)
    const text = lines.join('\n')
    expect(text).toMatch(/shipped\s+\d+\s+\(1 batches, 2 items\)/)
    expect(text).toMatch(/2026-12-10\s+\d+\s+\(2 items\)/)
    expect(text).toMatch(/features\s+\d+\s+\(1 entries\)/)
    expect(text).toMatch(/other\s+\d+\s+\(key names and punctuation\)/)
    expect(text).not.toContain('secret item')
  })

  it('says over by how much', () => {
    const table = { total: 22638, budget: 20000, rows: [], shipped: [], other: 0 }
    expect(sizeTableLines(table)[0]).toBe('live brief: 22,638 characters (budget 20,000, over by 2,638)')
  })
})

describe('briefSectionLines', () => {
  it('says there is no content instead of a table of zeros', () => {
    for (const content of [undefined, null, 'text', 5]) {
      expect(briefSectionLines(content)).toEqual(['brief: no content'])
    }
  })

  it('prints the size table for an object, even an empty one', () => {
    const lines = briefSectionLines({ problem: 'P' })
    expect(lines[0]).toMatch(/^live brief: /)
    expect(briefSectionLines({})[0]).toMatch(/^live brief: /)
  })
})
