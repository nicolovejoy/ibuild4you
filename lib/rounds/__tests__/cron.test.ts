import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFakeFirestore } from '@/lib/integration/__tests__/fake-firestore'
import type { CuratorClient } from '../curator'
import { pacificDay } from '../budget'

// The runner is tested on the fake Firestore. draftRound, the prep and the
// approval email are mocked; closeUnfitPending and cronDecision are real.
const mockDraftRound = vi.fn()
vi.mock('../draft', () => ({
  draftRound: (...args: unknown[]) => mockDraftRound(...args),
}))

const mockBuildPrep = vi.fn()
vi.mock('@/lib/agent/prep-server', () => ({
  buildPrepForProject: (...args: unknown[]) => mockBuildPrep(...args),
}))

const mockSendApproval = vi.fn()
vi.mock('../send-approval', () => ({
  sendApprovalEmail: (...args: unknown[]) => mockSendApproval(...args),
}))

const mockBuildFailureEmail = vi.fn()
vi.mock('../failure-email', () => ({
  buildRoundFailureEmail: (...args: unknown[]) => mockBuildFailureEmail(...args),
}))

import { runRoundDraftsCron, CRON_BUDGET_MS, EMAIL_RESEND_AFTER_MS } from '../cron'

const NOW = new Date('2026-12-04T14:00:00.000Z')
const PASTED = '2026-12-01T10:00:00.000Z'
const ANSWERED = '2026-12-02T10:00:00.000Z'
const client = {} as CuratorClient

let fake: ReturnType<typeof createFakeFirestore>
let logs: string[]

const events = () => logs.map((l) => JSON.parse(l) as Record<string, unknown>)
const eventsNamed = (name: string) => events().filter((e) => e.event === name)

// A project where every condition for a draft holds: the switch is on, the
// maker answered after the last import, the notes have caught up and nothing
// has been called today.
function seedProject(id: string, fields: Record<string, unknown> = {}) {
  fake.seed('projects', id, {
    title: 'Shapes',
    round_autodraft: true,
    payload_pasted_at: PASTED,
    last_maker_message_at: ANSWERED,
    notes_through_at: ANSWERED,
    round_draft_pending_id: null,
    ...fields,
  })
}

// A prep with brief v5 and one unfolded note.
function prep(fields: Record<string, unknown> = {}) {
  return {
    stamp: { brief_version: 5, note_ids: ['n1'], report_ids: [] },
    sizeMode: 'normal',
    ...fields,
  }
}

// A pending draft made from the prep above, a day before NOW.
function seedDraft(id: string, projectId: string, fields: Record<string, unknown> = {}) {
  fake.seed('round_drafts', id, {
    project_id: projectId,
    state: 'pending',
    stamp: { brief_version: 5, note_ids: ['n1'], report_ids: [] },
    basis: { payload_pasted_at: PASTED, maker_answered_at: ANSWERED },
    created_at: new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    email: { subject: 'S', text: 'T', sent_at: '2026-12-03T14:00:00.000Z' },
    ...fields,
  })
  fake.seed('projects', projectId, {
    ...fake.get('projects', projectId),
    round_draft_pending_id: id,
  })
}

const NEW_DRAFT = { status: 200, body: { draft_id: 'new', state: 'pending', reused: false } }

beforeEach(() => {
  fake = createFakeFirestore()
  logs = []
  vi.clearAllMocks()
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logs.push(line)
  })
  mockBuildPrep.mockResolvedValue(prep())
  mockDraftRound.mockResolvedValue(NEW_DRAFT)
  mockSendApproval.mockResolvedValue('sent')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('runRoundDraftsCron', () => {
  it('a brief with the switch off is not read', async () => {
    seedProject('on')
    seedProject('off', { round_autodraft: false })
    seedProject('absent', { round_autodraft: undefined })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(summary.checked).toBe(1)
    expect(mockBuildPrep).toHaveBeenCalledTimes(1)
    expect(mockBuildPrep.mock.calls[0][1]).toBe('on')
  })

  it('drafts when the conditions hold', async () => {
    seedProject('p1')
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockDraftRound).toHaveBeenCalledTimes(1)
    expect(mockDraftRound).toHaveBeenCalledWith(fake.db, 'p1', {
      trigger: 'cron',
      now: NOW,
      client,
    })
    expect(summary).toEqual({
      checked: 1,
      drafted: 1,
      failed: 0,
      skipped: 0,
      emailed: 0,
      failure_emailed: 0,
      errors: 0,
      deferred: 0,
    })
  })

  it('a skip logs its reason and calls nothing', async () => {
    seedProject('p1')
    mockBuildPrep.mockResolvedValue(
      prep({ stamp: { brief_version: 5, note_ids: [], report_ids: [] } })
    )
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockDraftRound).not.toHaveBeenCalled()
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'nothing_new' },
    ])
    expect(summary.skipped).toBe(1)
  })

  it('a failed draft is counted, not thrown', async () => {
    seedProject('p1')
    mockDraftRound.mockResolvedValue({
      status: 200,
      body: { state: 'failed', code: 'over_budget' },
    })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(summary.failed).toBe(1)
    expect(summary.drafted).toBe(0)
    expect(summary.errors).toBe(0)
  })

  it('counts a failure email that went, apart from approval emails', async () => {
    seedProject('p1')
    mockDraftRound.mockResolvedValue({
      status: 200,
      body: { state: 'failed', code: 'rewrite_over_budget', failure_emailed: true },
    })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(summary).toMatchObject({ failed: 1, failure_emailed: 1, emailed: 0 })
  })

  it('a failed draft whose email did not go is not counted as told', async () => {
    seedProject('p1')
    mockDraftRound.mockResolvedValue({
      status: 200,
      body: { state: 'failed', code: 'model_failed' },
    })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(summary).toMatchObject({ failed: 1, failure_emailed: 0 })
  })

  it('a fresh pending draft with an unsent email is mailed and not redrafted', async () => {
    seedProject('p1')
    seedDraft('d1', 'p1', { email: { subject: 'S', text: 'T', sent_at: null } })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockSendApproval).toHaveBeenCalledTimes(1)
    expect(mockSendApproval).toHaveBeenCalledWith(fake.db, 'd1', NOW)
    expect(mockDraftRound).not.toHaveBeenCalled()
    expect(summary.emailed).toBe(1)
  })

  it('a fresh pending draft whose email went is left alone', async () => {
    seedProject('p1')
    seedDraft('d1', 'p1')
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockSendApproval).not.toHaveBeenCalled()
    expect(mockDraftRound).not.toHaveBeenCalled()
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'pending_fresh' },
    ])
    expect(summary.emailed).toBe(0)
    expect(fake.get('round_drafts', 'd1')!.state).toBe('pending')
  })

  it('a claimed, unsent email older than the resend age is mailed once more', async () => {
    seedProject('p1')
    seedDraft('d1', 'p1', {
      email: {
        subject: 'S',
        text: 'T',
        sent_at: null,
        send_claimed_at: new Date(NOW.getTime() - EMAIL_RESEND_AFTER_MS - 1000).toISOString(),
      },
    })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockSendApproval).toHaveBeenCalledTimes(1)
    expect(mockSendApproval).toHaveBeenCalledWith(fake.db, 'd1', NOW, {
      resendClaimOlderThanMs: EMAIL_RESEND_AFTER_MS,
    })
    expect(summary.emailed).toBe(1)
    expect(eventsNamed('round_draft_email_stuck')).toEqual([])
    expect(mockDraftRound).not.toHaveBeenCalled()
  })

  it('an old claim that was already resent once is reported, never mailed again', async () => {
    seedProject('p1')
    const claimedAt = new Date(NOW.getTime() - EMAIL_RESEND_AFTER_MS - 1000).toISOString()
    seedDraft('d1', 'p1', {
      email: {
        subject: 'S',
        text: 'T',
        sent_at: null,
        send_claimed_at: claimedAt,
        resend_claimed_at: claimedAt,
      },
    })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(eventsNamed('round_draft_email_stuck')).toEqual([
      { event: 'round_draft_email_stuck', project_id: 'p1', draft_id: 'd1' },
    ])
    expect(mockSendApproval).not.toHaveBeenCalled()
    expect(summary.emailed).toBe(0)
    expect(mockDraftRound).not.toHaveBeenCalled()
  })

  it('a claim younger than the resend age is a send in progress: not reported, not mailed', async () => {
    seedProject('p1')
    seedDraft('d1', 'p1', {
      email: {
        subject: 'S',
        text: 'T',
        sent_at: null,
        send_claimed_at: new Date(NOW.getTime() - 30 * 1000).toISOString(),
      },
    })
    await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(eventsNamed('round_draft_email_stuck')).toEqual([])
    expect(mockSendApproval).not.toHaveBeenCalled()
    expect(mockDraftRound).not.toHaveBeenCalled()
  })

  it('a stale pending draft is closed and a new one drafted', async () => {
    seedProject('p1')
    // The brief has moved on to v6 since the draft was made.
    seedDraft('d1', 'p1')
    mockBuildPrep.mockResolvedValue(
      prep({ stamp: { brief_version: 6, note_ids: ['n1'], report_ids: [] } })
    )
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(fake.get('round_drafts', 'd1')!.state).toBe('stale')
    expect(mockDraftRound).toHaveBeenCalledTimes(1)
    expect(summary.drafted).toBe(1)
  })

  it('a stale pending draft is closed when no draft is due', async () => {
    seedProject('p1', { round_draft_calls_today: { day: pacificDay(NOW), count: 1 } })
    seedDraft('d1', 'p1')
    mockBuildPrep.mockResolvedValue(
      prep({ stamp: { brief_version: 6, note_ids: ['n1'], report_ids: [] } })
    )
    await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(fake.get('round_drafts', 'd1')!.state).toBe('stale')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBeNull()
    expect(mockDraftRound).not.toHaveBeenCalled()
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'called_today' },
    ])
  })

  it('an approve in flight is left alone', async () => {
    seedProject('p1')
    seedDraft('d1', 'p1', {
      state: 'applying',
      // The approve's claim still holds.
      applying_at: new Date(NOW.getTime() - 60 * 1000).toISOString(),
    })
    await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(fake.get('round_drafts', 'd1')!.state).toBe('applying')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBe('d1')
    expect(mockDraftRound).not.toHaveBeenCalled()
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'approve_running' },
    ])
  })

  it('a brief that throws does not stop the next', async () => {
    seedProject('p1')
    seedProject('p2')
    mockBuildPrep.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(prep())
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(eventsNamed('round_cron_project_failed')).toEqual([
      expect.objectContaining({ event: 'round_cron_project_failed', project_id: 'p1' }),
    ])
    expect(summary.errors).toBe(1)
    expect(mockDraftRound).toHaveBeenCalledTimes(1)
    expect(mockDraftRound.mock.calls[0][1]).toBe('p2')
    expect(summary.drafted).toBe(1)
  })

  it('a brief with no brief document is skipped', async () => {
    seedProject('p1')
    mockBuildPrep.mockResolvedValue(
      prep({ sizeMode: 'no_brief', stamp: { brief_version: 0, note_ids: [], report_ids: [] } })
    )
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockDraftRound).not.toHaveBeenCalled()
    expect(mockBuildFailureEmail).not.toHaveBeenCalled()
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'nothing_new' },
    ])
    expect(summary.skipped).toBe(1)
  })

  it('stops starting drafts past the budget', async () => {
    seedProject('p1')
    seedProject('p2')
    const elapsed = [0, CRON_BUDGET_MS + 1]
    const summary = await runRoundDraftsCron(fake.db, {
      now: NOW,
      client,
      elapsedMs: () => elapsed.shift() ?? CRON_BUDGET_MS + 1,
    })
    expect(mockBuildPrep).toHaveBeenCalledTimes(1)
    expect(mockBuildPrep.mock.calls[0][1]).toBe('p1')
    expect(summary.deferred).toBe(1)
    expect(eventsNamed('round_cron_deferred')).toHaveLength(1)
  })

  it('decides from the project as it stands when its turn comes, not from the query', async () => {
    seedProject('p1')
    seedProject('p2')
    // While p1 is drafted, another run (or a press) fails a call on p2.
    mockDraftRound.mockImplementationOnce(async () => {
      await fake.db
        .collection('projects')
        .doc('p2')
        .update({ round_draft_calls_today: { day: pacificDay(NOW), count: 1 } })
      return NEW_DRAFT
    })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockDraftRound).toHaveBeenCalledTimes(1)
    expect(mockDraftRound.mock.calls[0][1]).toBe('p1')
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p2', reason: 'called_today' },
    ])
    expect(summary).toMatchObject({ drafted: 1, skipped: 1 })
  })

  it('a brief switched off or gone by its turn is skipped unread', async () => {
    seedProject('p1')
    seedProject('p2')
    seedProject('p3')
    mockDraftRound.mockImplementationOnce(async () => {
      await fake.db.collection('projects').doc('p2').update({ round_autodraft: false })
      await fake.db.collection('projects').doc('p3').delete()
      return NEW_DRAFT
    })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockBuildPrep).toHaveBeenCalledTimes(1)
    expect(mockDraftRound).toHaveBeenCalledTimes(1)
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p2', reason: 'switch_off' },
      { event: 'round_draft_skipped', project_id: 'p3', reason: 'not_found' },
    ])
    expect(summary).toMatchObject({ checked: 3, drafted: 1, skipped: 2, errors: 0 })
  })

  it("draftRound's 429 called_today counts as skipped, with draftRound's own log line only", async () => {
    seedProject('p1')
    // The other delivery of the same cron event took today's slot first.
    mockDraftRound.mockResolvedValue({ status: 429, body: { error: 'called_today' } })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(summary).toMatchObject({ drafted: 0, failed: 0, skipped: 1, errors: 0 })
    expect(eventsNamed('round_draft_skipped')).toEqual([])
  })

  it("draftRound's 404 is skipped with the reason not_found", async () => {
    seedProject('p1')
    mockDraftRound.mockResolvedValue({ status: 404, body: { error: 'Not found' } })
    const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(summary.skipped).toBe(1)
    expect(eventsNamed('round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'not_found' },
    ])
  })

  it('the budget leaves room for one curator call inside the route limit', () => {
    expect(CRON_BUDGET_MS).toBe(45 * 1000)
  })

  it('a second run the same morning drafts nothing', async () => {
    seedProject('p1')
    // As draftRound does: the call is counted on the project for today.
    mockDraftRound.mockImplementation(async (db, projectId: string) => {
      await fake.db
        .collection('projects')
        .doc(projectId)
        .update({ round_draft_calls_today: { day: pacificDay(NOW), count: 1 } })
      return NEW_DRAFT
    })
    await runRoundDraftsCron(fake.db, { now: NOW, client })
    await runRoundDraftsCron(fake.db, { now: NOW, client })
    expect(mockDraftRound).toHaveBeenCalledTimes(1)
  })
})
