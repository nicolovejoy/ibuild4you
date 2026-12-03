import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import {
  buildNextConvoPrompt,
  NEXT_CONVO_DISCUSSION_CLOSING,
  NEXT_CONVO_PROMPT_BODY,
  NEXT_CONVO_SYSTEM_PROMPT,
} from '../next-convo-prompt'
import type { BriefContent, BriefNote } from '@/lib/types'

// =============================================================================
// PIN: the next-convo prep text must not change by a byte unless a builder
// chose to change it. The prep is split into parts so the server can reuse
// them (the round curator drops the closing discussion paragraph); this test
// is what proves the split changed nothing. If you edit the prompt on purpose,
// recompute the hashes and say so in the PR.
// =============================================================================

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

const brief: BriefContent = {
  problem: 'Customers cannot order online',
  target_users: 'Local cafe regulars',
  features: ['Online ordering'],
  constraints: 'Must work on mobile',
  additional_context: '',
  decisions: [{ topic: 'Payments', decision: 'Stripe only', locked: true }],
  open_risks: ['No plan yet for first 10 users'],
}

const note: BriefNote = {
  id: 'noteGift1',
  session_id: 'sess4',
  created_at: '2026-10-28T18:00:00.000Z',
  folded_at: null,
  text: 'Maker wants to sell gift cards online.',
  decisions: [{ topic: 'Gift cards', decision: 'Sell gift cards online' }],
  risks_added: [{ text: 'Gift-card fraud path undefined', owner: 'builder' }],
  risks_resolved: [],
  lock_reversals: [],
}

const PIN_SYSTEM_LENGTH = 18789
const PIN_SYSTEM_SHA = '19b977988579108a0f55c146431a532868d2cc6e70030ed4d8322c0e2655e0c3'
const PIN_PROMPT_LENGTH = 19857
const PIN_PROMPT_SHA = '9eee211e4ca509a2c0fc448be68ec93ae9502d60e9762612c1abf1368dfe36f0'

describe('next-convo prep pin', () => {
  it('NEXT_CONVO_SYSTEM_PROMPT is unchanged', () => {
    expect(NEXT_CONVO_SYSTEM_PROMPT.length).toBe(PIN_SYSTEM_LENGTH)
    expect(sha256(NEXT_CONVO_SYSTEM_PROMPT)).toBe(PIN_SYSTEM_SHA)
  })

  it('the system prompt is the body and the closing discussion paragraph, joined by a blank line', () => {
    expect(NEXT_CONVO_SYSTEM_PROMPT).toBe(`${NEXT_CONVO_PROMPT_BODY}\n\n${NEXT_CONVO_DISCUSSION_CLOSING}`)
    expect(NEXT_CONVO_DISCUSSION_CLOSING.startsWith('Please review the project data the builder will give you next')).toBe(true)
    expect(NEXT_CONVO_DISCUSSION_CLOSING.endsWith('switch to converge?')).toBe(true)
    // The body alone carries no invitation to discuss.
    expect(NEXT_CONVO_PROMPT_BODY).not.toContain("let's discuss")
    expect(NEXT_CONVO_PROMPT_BODY.startsWith('NEXT-CONVO PREP')).toBe(true)
  })

  it('buildNextConvoPrompt on a fixture is unchanged', () => {
    const prompt = buildNextConvoPrompt({
      currentBrief: brief,
      notes: [note],
      stamp: { brief_version: 3, note_ids: ['noteGift1'], report_ids: [] },
      projectTitle: "Sam's Cafe",
      sessionCount: 4,
      language: 'fr',
    })
    expect(prompt.length).toBe(PIN_PROMPT_LENGTH)
    expect(sha256(prompt)).toBe(PIN_PROMPT_SHA)
  })
})
