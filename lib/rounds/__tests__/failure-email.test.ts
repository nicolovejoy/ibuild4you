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
