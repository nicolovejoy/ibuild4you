import { describe, it, expect, vi, beforeEach } from 'vitest'

import { buildRoundFailureEmail } from '../failure-email'
import { copy } from '@/lib/copy'
import type { RoundFailCode } from '../types'

const base = { projectTitle: 'Shapes game', slug: 'shapes-game' }

describe('buildRoundFailureEmail', () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
  })

  it('has the subject and the body line, and ends with the brief link', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    const { subject, text } = buildRoundFailureEmail({
      ...base,
      code: 'model_failed',
      message: 'x',
    })
    expect(subject).toBe('No round drafted for Shapes game')
    expect(text.startsWith(copy.rounds.failureBody(copy.rounds.failureReason.model_failed))).toBe(true)
    expect(text.endsWith('https://ibuild4you.com/projects/shapes-game?tab=brief')).toBe(true)
  })

  it('uses NEXT_PUBLIC_APP_URL when set', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://preview.ibuild4you.com')
    const { text, html } = buildRoundFailureEmail({ ...base, code: 'no_brief', message: 'x' })
    expect(text.endsWith('https://preview.ibuild4you.com/projects/shapes-game?tab=brief')).toBe(true)
    expect(html).toContain('href="https://preview.ibuild4you.com/projects/shapes-game?tab=brief"')
  })

  it('says the brief is over its size budget for over_budget', () => {
    const { text } = buildRoundFailureEmail({ ...base, code: 'over_budget', message: 'x' })
    expect(text).toContain('the brief is over its size budget')
  })

  it('gives both sizes and the budget for rewrite_over_budget', () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    const { text } = buildRoundFailureEmail({
      ...base,
      code: 'rewrite_over_budget',
      message: 'x',
      sizes: { size_before: 22638, size_after: 21400, budget: 20000 },
    })
    expect(text).toContain(
      'The brief was 22,638 characters before the rewrite and 21,400 after it. The budget is 20,000, so the rewrite is 1,400 over.'
    )
    // Reason first, sizes second, link last.
    const parts = text.split('\n\n')
    expect(parts).toHaveLength(3)
    expect(parts[0]).toContain('the rewritten brief was still over the size budget')
    expect(parts[2]).toBe('https://ibuild4you.com/projects/shapes-game?tab=brief')
  })

  it('says nothing about sizes when it has none, or for another code', () => {
    const none = buildRoundFailureEmail({ ...base, code: 'rewrite_over_budget', message: 'x' })
    const other = buildRoundFailureEmail({
      ...base,
      code: 'model_failed',
      message: 'x',
      sizes: { size_before: 1, size_after: 2, budget: 3 },
    })
    for (const { text } of [none, other]) {
      expect(text.split('\n\n')).toHaveLength(2)
      expect(text).not.toMatch(/undefined|NaN|characters/)
    }
  })

  it('lists each unmatched drop text for drop_unmatched', () => {
    const { text, html } = buildRoundFailureEmail({
      ...base,
      code: 'drop_unmatched',
      message: 'x',
      unmatched: { decisions: ['Use red buttons', 'No login'], open_risks: ['Who pays <the bill>?'] },
    })
    expect(text).toContain('- decisions: Use red buttons')
    expect(text).toContain('- decisions: No login')
    expect(text).toContain('- open_risks: Who pays <the bill>?')
    expect(html).toContain('Who pays &lt;the bill&gt;?')
    expect(html).not.toContain('<the bill>')
  })

  it('has a reason for every failure code that reads inside the body sentence', () => {
    const codes: RoundFailCode[] = [
      'no_brief',
      'over_budget',
      'rewrite_over_budget',
      'model_failed',
      'invalid_payload',
      'drop_unmatched',
      'no_welcome',
    ]
    for (const code of codes) {
      const reason = copy.rounds.failureReason[code]
      expect(reason.length).toBeGreaterThan(10)
      expect(reason).toMatch(/^[a-z]/)
      expect(reason).not.toMatch(/\.$/)
    }
  })
})
