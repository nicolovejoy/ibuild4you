import { describe, it, expect } from 'vitest'
import { whatsNewBlock } from '../whats-new'
import { BRIEF_CHAR_BUDGET } from '@/lib/agent/brief-size'
import { copy } from '@/lib/copy'
import type { BriefContent } from '@/lib/types'

const small: BriefContent = {
  problem: 'Orders are slow',
  target_users: '',
  features: [],
  constraints: '',
  additional_context: '',
  decisions: [],
  open_risks: [],
}
const empty: BriefContent = { ...small, problem: '' }
const big: BriefContent = { ...small, problem: 'x'.repeat(BRIEF_CHAR_BUDGET + 1) }

// The brief is v3 and the last import produced v3, unless a test says otherwise.
const at = (o: Partial<Parameters<typeof whatsNewBlock>[0]>) =>
  whatsNewBlock({
    briefContent: small,
    briefVersion: 3,
    pastedVersion: 3,
    noteCount: 1,
    reportCount: 0,
    ...o,
  })

describe('whatsNewBlock', () => {
  it('lets the button be pressed with a note, or with a report and no note', () => {
    expect(at({})).toBeNull()
    expect(at({ noteCount: 0, reportCount: 2 })).toBeNull()
  })

  it('is nothing_new with no unfolded note and no unfolded report', () => {
    expect(at({ noteCount: 0, reportCount: 0 })).toBe('nothing_new')
  })

  it('does not block on counts it does not know yet', () => {
    expect(at({ noteCount: undefined, reportCount: 0 })).toBeNull()
    expect(at({ noteCount: 0, reportCount: undefined })).toBeNull()
  })

  it('asks for the full prep when there is no brief, or it is empty, or over budget', () => {
    expect(at({ briefContent: null })).toBe('no_brief')
    expect(at({ briefContent: empty })).toBe('no_brief')
    expect(at({ briefContent: big })).toBe('over_budget')
  })

  it('is brief_moved when the brief is not the version the last import produced', () => {
    expect(at({ briefVersion: 4, pastedVersion: 3 })).toBe('brief_moved')
  })

  it('is brief_moved when nothing was ever pasted: no comms conversation holds this brief', () => {
    expect(at({ pastedVersion: null })).toBe('brief_moved')
  })

  it('does not block on the version while the brief or the project is still loading', () => {
    expect(at({ briefVersion: undefined, pastedVersion: 2 })).toBeNull()
    expect(at({ pastedVersion: undefined })).toBeNull()
  })

  it('does not block on size while the brief is still loading', () => {
    expect(at({ briefContent: undefined })).toBeNull()
  })

  it('orders the reasons no_brief, over_budget, brief_moved, nothing_new', () => {
    const none = { noteCount: 0, reportCount: 0 }
    expect(at({ ...none, briefContent: null, briefVersion: 4 })).toBe('no_brief')
    expect(at({ ...none, briefContent: big, briefVersion: 4 })).toBe('over_budget')
    expect(at({ ...none, briefVersion: 4 })).toBe('brief_moved')
    expect(at({ ...none })).toBe('nothing_new')
  })
})

describe("copy: what's new", () => {
  it('names the button and says why it is off', () => {
    expect(copy.brief.copyWhatsNew).toBe("Copy what's new")
    expect(copy.brief.whatsNewBlocked.nothing_new).toBe(
      'Nothing new since the last import: no new notes or build reports.'
    )
    expect(copy.brief.whatsNewBlocked.no_brief).toBe(
      'No brief yet, so this round needs the whole brief: copy the full prep.'
    )
    expect(copy.brief.whatsNewBlocked.over_budget).toBe(
      'The brief is over budget, so this round needs the whole brief: copy the full prep.'
    )
    expect(copy.brief.whatsNewBlocked.brief_moved).toBe(
      'The brief changed outside the last import, so the comms conversation does not hold it: copy the full prep.'
    )
  })
})
