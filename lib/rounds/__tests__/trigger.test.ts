import { describe, it, expect } from 'vitest'
import { cronDecision, type CronDecisionInput } from '../trigger'
import { failedInputKey } from '../budget'

const NOW = new Date('2026-12-03T14:00:00.000Z')

// An input that drafts: answered after the paste, notes caught up, one new note.
function base(): CronDecisionInput {
  return {
    pending: 'none',
    project: {
      payload_pasted_at: '2026-12-01T10:00:00.000Z',
      last_maker_message_at: '2026-12-02T10:00:00.000Z',
      notes_through_at: '2026-12-02T10:00:00.000Z',
    },
    stamp: { brief_version: 5, note_ids: ['n1'], report_ids: [] },
  }
}

function withProject(project: Partial<CronDecisionInput['project']>): CronDecisionInput {
  const input = base()
  return { ...input, project: { ...input.project, ...project } }
}

describe('cronDecision', () => {
  it('the base input drafts', () => {
    expect(cronDecision(base(), NOW)).toEqual({ draft: true })
  })

  it('a fresh pending draft skips with pending_fresh', () => {
    expect(cronDecision({ ...base(), pending: 'fresh' }, NOW)).toEqual({
      draft: false,
      reason: 'pending_fresh',
    })
  })

  it('a running approve skips with approve_running', () => {
    expect(cronDecision({ ...base(), pending: 'applying' }, NOW)).toEqual({
      draft: false,
      reason: 'approve_running',
    })
  })

  it('a chat answer before the paste and no email skips with maker_not_answered', () => {
    const input = withProject({ last_maker_message_at: '2026-11-30T10:00:00.000Z' })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'maker_not_answered' })
  })

  it('no answer times at all skips with maker_not_answered', () => {
    const input = withProject({ last_maker_message_at: null, last_maker_email_at: null })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'maker_not_answered' })
  })

  it('no paste ever and one answer drafts', () => {
    const input = withProject({ payload_pasted_at: null })
    expect(cronDecision(input, NOW)).toEqual({ draft: true })
  })

  it('an answer by email only drafts when the notes cover the email', () => {
    const input = withProject({
      last_maker_message_at: null,
      last_maker_email_at: '2026-12-02T12:00:00.000Z',
      last_email_at: '2026-12-02T12:00:00.000Z',
      notes_through_at: '2026-12-02T12:00:00.000Z',
    })
    expect(cronDecision(input, NOW)).toEqual({ draft: true })
  })

  it('notes behind the last maker message skip with notes_behind', () => {
    const input = withProject({ notes_through_at: '2026-12-02T09:00:00.000Z' })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'notes_behind' })
  })

  it('notes behind a later email skip with notes_behind', () => {
    const input = withProject({ last_email_at: '2026-12-02T11:00:00.000Z' })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'notes_behind' })
  })

  it('no notes_through_at with an answer skips with notes_behind', () => {
    const input = withProject({ notes_through_at: null })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'notes_behind' })
  })

  it('no unfolded note and no unfolded report skips with nothing_new', () => {
    const input = { ...base(), stamp: { brief_version: 5, note_ids: [], report_ids: [] } }
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'nothing_new' })
  })

  it('a report alone drafts', () => {
    const input = { ...base(), stamp: { brief_version: 5, note_ids: [], report_ids: ['r1'] } }
    expect(cronDecision(input, NOW)).toEqual({ draft: true })
  })

  it('a call already made this Pacific day skips with called_today', () => {
    const input = withProject({ round_draft_calls_today: { day: '2026-12-03', count: 1 } })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'called_today' })
  })

  it('a call counted on an earlier day drafts', () => {
    const input = withProject({ round_draft_calls_today: { day: '2026-12-02', count: 1 } })
    expect(cronDecision(input, NOW)).toEqual({ draft: true })
  })

  it('the day is Pacific: 03:00 UTC on 4 December is still 3 December', () => {
    const input = withProject({ round_draft_calls_today: { day: '2026-12-03', count: 1 } })
    expect(cronDecision(input, new Date('2026-12-04T03:00:00.000Z'))).toEqual({
      draft: false,
      reason: 'called_today',
    })
  })

  it('the same input as the last failure skips with same_failed_input', () => {
    const key = failedInputKey({
      briefVersion: 5,
      noteIds: ['n1'],
      reportIds: [],
      makerAnsweredAt: '2026-12-02T10:00:00.000Z',
      payloadPastedAt: '2026-12-01T10:00:00.000Z',
    })
    const input = withProject({ round_draft_failed_key: key })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'same_failed_input' })
  })

  it('a different failed key drafts', () => {
    const input = withProject({ round_draft_failed_key: 'some-other-key' })
    expect(cronDecision(input, NOW)).toEqual({ draft: true })
  })

  it('the same input as the last dismissed draft skips with same_dismissed_input', () => {
    const key = failedInputKey({
      briefVersion: 5,
      noteIds: ['n1'],
      reportIds: [],
      makerAnsweredAt: '2026-12-02T10:00:00.000Z',
      payloadPastedAt: '2026-12-01T10:00:00.000Z',
    })
    const input = withProject({ round_draft_dismissed_key: key })
    expect(cronDecision(input, NOW)).toEqual({ draft: false, reason: 'same_dismissed_input' })
  })

  it('a new answer from the maker after a dismiss drafts again', () => {
    const key = failedInputKey({
      briefVersion: 5,
      noteIds: ['n1'],
      reportIds: [],
      makerAnsweredAt: '2026-12-02T10:00:00.000Z',
      payloadPastedAt: '2026-12-01T10:00:00.000Z',
    })
    const input = withProject({
      round_draft_dismissed_key: key,
      last_maker_message_at: '2026-12-03T09:00:00.000Z',
      notes_through_at: '2026-12-03T09:00:00.000Z',
    })
    expect(cronDecision(input, NOW)).toEqual({ draft: true })
  })

  it('a new note after a dismiss drafts again', () => {
    const key = failedInputKey({
      briefVersion: 5,
      noteIds: ['n1'],
      reportIds: [],
      makerAnsweredAt: '2026-12-02T10:00:00.000Z',
      payloadPastedAt: '2026-12-01T10:00:00.000Z',
    })
    const input = withProject({ round_draft_dismissed_key: key })
    input.stamp = { brief_version: 5, note_ids: ['n1', 'n2'], report_ids: [] }
    expect(cronDecision(input, NOW)).toEqual({ draft: true })
  })
})
