import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFakeFirestore } from '@/lib/integration/__tests__/fake-firestore'

// Every step after the claim is a lib function shared with a route; each is
// mocked so these tests see the calls, their order and what was stored.
// Hoisted: the vi.mock factories below run before the rest of this file.
const m = vi.hoisted(() => {
  const calls: string[] = []
  const fns = {
    applyBriefPaste: vi.fn(),
    applyProjectConfig: vi.fn(),
    refreshPrepNudge: vi.fn(),
    startSession: vi.fn(),
    emailMakers: vi.fn(),
    getLatestBriefDoc: vi.fn(),
    listUnfoldedNotes: vi.fn(),
    writeCuratorMemory: vi.fn(),
  }
  // Records the call's name in `calls`, so a test can check the order.
  const track =
    (name: string, fn: (...a: unknown[]) => unknown) =>
    (...a: unknown[]) => {
      calls.push(name)
      return fn(...a)
    }
  return { calls, track, ...fns }
})

vi.mock('@/lib/brief/apply-paste', () => ({ applyBriefPaste: m.track('paste', m.applyBriefPaste) }))
vi.mock('@/lib/projects/apply-config', () => ({
  applyProjectConfig: m.track('config', m.applyProjectConfig),
}))
vi.mock('@/lib/agent/prep-refresh', () => ({
  refreshPrepNudge: m.track('prep', m.refreshPrepNudge),
}))
vi.mock('@/lib/sessions/start', () => ({ startSession: m.track('start', m.startSession) }))
vi.mock('@/lib/email/email-makers', () => ({ emailMakers: m.track('email', m.emailMakers) }))
vi.mock('@/lib/api/latest-brief', () => ({ getLatestBriefDoc: m.getLatestBriefDoc }))
vi.mock('@/lib/api/brief-notes', async (orig) => ({
  ...(await orig<typeof import('@/lib/api/brief-notes')>()),
  listUnfoldedNotes: m.listUnfoldedNotes,
}))
vi.mock('../memory', async (orig) => ({
  ...(await orig<typeof import('../memory')>()),
  writeCuratorMemory: m.track('memory', m.writeCuratorMemory),
}))

const {
  calls,
  applyBriefPaste,
  applyProjectConfig,
  refreshPrepNudge,
  startSession,
  emailMakers,
  getLatestBriefDoc,
  listUnfoldedNotes,
  writeCuratorMemory,
} = m

import { approveRound } from '../approve'

const NOW = new Date('2026-12-04T18:00:00.000Z')
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
const stamp = { brief_version: 3, note_ids: ['n1'], report_ids: [] }
const payload = JSON.stringify({
  _payload_type: 'next-convo',
  _prep_stamp: stamp,
  brief_patch: { decisions: [{ topic: 'Sounds', decision: 'Soft pop' }] },
  welcome_message: 'Hi Danny, round two.',
  session_mode: 'converge',
})

let fake: ReturnType<typeof createFakeFirestore>
let logs: string[]

function seedDraft(over: Record<string, unknown> = {}) {
  fake.seed('round_drafts', 'd1', {
    project_id: 'p1',
    state: 'pending',
    created_at: ago(60 * 60 * 1000),
    trigger: 'manual',
    stamp,
    basis: { payload_pasted_at: null, maker_answered_at: '2026-12-03T10:00:00.000Z' },
    payload,
    next_step: { kind: 'start', conversation_number: 2 },
    memory_updates: [{ file: 'voice', text: 'Short.' }],
    result: null,
    error: null,
    ...over,
  })
}

const approve = () => approveRound(fake.db, 'd1', { now: NOW, approverEmail: 'owner@example.com' })
const draft = () => fake.get('round_drafts', 'd1')!
const project = () => fake.get('projects', 'p1')!
const events = () => logs.map((l) => JSON.parse(l) as Record<string, unknown>)
const eventsNamed = (name: string) => events().filter((e) => e.event === name)
const mocked = [
  applyBriefPaste,
  applyProjectConfig,
  refreshPrepNudge,
  startSession,
  emailMakers,
  writeCuratorMemory,
]

beforeEach(() => {
  fake = createFakeFirestore()
  logs = []
  calls.length = 0
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logs.push(line)
  })
  fake.seed('projects', 'p1', {
    title: 'Shapes',
    round_draft_pending_id: 'd1',
    payload_pasted_at: null,
  })
  seedDraft()
  getLatestBriefDoc.mockReset().mockResolvedValue({ id: 'b1', data: () => ({ version: 3 }) })
  listUnfoldedNotes.mockReset().mockResolvedValue([{ id: 'n1' }])
  applyBriefPaste.mockReset().mockResolvedValue({ ok: true, body: { version: 4, locks_kept: [] } })
  applyProjectConfig
    .mockReset()
    .mockResolvedValue({ ok: true, body: { import_applied: 'maker_replied' } })
  refreshPrepNudge.mockReset().mockResolvedValue({ ok: true, status: 200, body: {} })
  startSession
    .mockReset()
    .mockResolvedValue({ ok: true, status: 201, body: { id: 's2', session_number: 2 }, welcomePosted: true })
  emailMakers.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    body: { to: ['m@example.com'], suppressed: false },
  })
  writeCuratorMemory.mockReset().mockResolvedValue(1)
})

afterEach(() => {
  vi.restoreAllMocks()
})

// Makes the `times` transactions after the first `skip` throw.
function failTransactionsAfter(skip: number, times: number) {
  const db = fake.db as unknown as { runTransaction: (fn: unknown) => Promise<unknown> }
  const real = db.runTransaction
  let seen = 0
  let left = times
  db.runTransaction = (fn: unknown) => {
    seen += 1
    if (seen > skip && left > 0) {
      left -= 1
      return Promise.reject(new Error('deadline exceeded'))
    }
    return real(fn)
  }
}

// What a second approve leaves after closing this draft's expired claim.
const interruptedError = { code: 'interrupted', message: 'closed by another call' }
const closeAsInterrupted = () =>
  seedDraft({
    state: 'apply_failed',
    applying_at: NOW.toISOString(),
    apply_error: interruptedError,
  })

function expectNothingCalled() {
  for (const fn of mocked) expect(fn).not.toHaveBeenCalled()
}

describe('approveRound', () => {
  it('applies the round in order and stores the result', async () => {
    const res = await approve()

    expect(res.status).toBe(200)
    expect(calls).toEqual(['paste', 'config', 'prep', 'start', 'config', 'email', 'memory'])

    const pasteInput = applyBriefPaste.mock.calls[0][2]
    expect(applyBriefPaste.mock.calls[0][1]).toBe('p1')
    expect(pasteInput.prep_stamp).toEqual(stamp)
    expect(pasteInput.force).toBe(false)
    expect(pasteInput.patch).toEqual({ decisions: [{ topic: 'Sounds', decision: 'Soft pop' }] })

    const firstConfig = applyProjectConfig.mock.calls[0][2]
    expect(firstConfig.welcome_message).toBe('Hi Danny, round two.')
    expect(firstConfig.session_mode).toBe('converge')
    expect(typeof firstConfig.payload_pasted_at).toBe('string')
    expect(firstConfig.payload_pasted_version).toBe(4)
    expect(applyProjectConfig.mock.calls[1][2]).toEqual({
      last_builder_activity_at: NOW.toISOString(),
    })

    expect(refreshPrepNudge.mock.calls[0][2]).toEqual({ force: false })
    expect(emailMakers.mock.calls[0][2]).toBe('nudge')
    expect(emailMakers.mock.calls[0][3]).toEqual({ sender: 'owner@example.com' })
    expect(writeCuratorMemory.mock.calls[0].slice(1)).toEqual([
      'p1',
      'voice',
      'Short.',
      'curator',
      NOW.toISOString(),
    ])

    const result = {
      brief_version: 4,
      import_applied: 'maker_replied',
      step: 'start',
      failed_step: null,
      failed_message: null,
      session_number: 2,
      welcome_posted: true,
      emailed_to: ['m@example.com'],
      suppressed: false,
      memory_written: ['voice'],
    }
    expect(res.body).toEqual({ draft_id: 'd1', state: 'applied', result })
    expect(draft().state).toBe('applied')
    expect(draft().result).toEqual(result)
    expect(draft().approved_by).toBe('owner@example.com')
    expect(project().round_draft_pending_id).toBeNull()

    const applied = eventsNamed('round_approve_applied')
    expect(applied).toHaveLength(1)
    expect(applied[0]).toMatchObject({
      project_id: 'p1',
      draft_id: 'd1',
      brief_version: 4,
      import_applied: 'maker_replied',
      step: 'start',
      session_number: 2,
      welcome_posted: true,
    })
  })

  it('a started conversation with no welcome says so in the result and the log', async () => {
    startSession.mockResolvedValue({
      ok: true,
      status: 201,
      body: { id: 's2', session_number: 2 },
      welcomePosted: false,
    })
    await approve()
    expect((draft().result as Record<string, unknown>).welcome_posted).toBe(false)
    expect(eventsNamed('round_approve_applied')[0]).toMatchObject({
      session_number: 2,
      welcome_posted: false,
    })
  })

  it('a second call on an applied draft returns the stored result and runs nothing', async () => {
    const first = await approve()
    for (const fn of mocked) fn.mockClear()
    const second = await approve()
    expect(second).toEqual(first)
    expectNothingCalled()
  })

  it('a call while another holds the claim answers in_progress', async () => {
    seedDraft({ state: 'applying', applying_at: ago(30 * 1000), approved_by: 'other@example.com' })
    const res = await approve()
    expect(res).toEqual({ status: 409, body: { error: 'in_progress' } })
    expectNothingCalled()
    expect(draft().state).toBe('applying')
    expect(project().round_draft_pending_id).toBe('d1')
  })

  it('two calls at once: one applies, one is in_progress', async () => {
    const [a, b] = await Promise.all([approve(), approve()])
    expect(applyBriefPaste).toHaveBeenCalledTimes(1)
    const statuses = [a, b].map((r) => r.status).sort()
    expect(statuses).toEqual([200, 409])
    const loser = a.status === 409 ? a : b
    expect(loser.body).toEqual({ error: 'in_progress' })
    expect(draft().state).toBe('applied')
    expect(startSession).toHaveBeenCalledTimes(1)
    expect(emailMakers).toHaveBeenCalledTimes(1)
    expect(writeCuratorMemory).toHaveBeenCalledTimes(1)
  })

  it('a claim older than 120 seconds is closed, not run again', async () => {
    seedDraft({ state: 'applying', applying_at: ago(121 * 1000), approved_by: 'other@example.com' })
    const res = await approve()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'apply_failed', code: 'interrupted' })
    expect(draft().state).toBe('apply_failed')
    expect((draft().apply_error as { code: string }).code).toBe('interrupted')
    expect(project().round_draft_pending_id).toBeNull()
    expectNothingCalled()
  })

  it('a draft that is not pending answers with its state', async () => {
    for (const state of ['stale', 'superseded', 'dismissed', 'expired', 'failed']) {
      seedDraft({ state })
      const res = await approve()
      expect(res).toEqual({ status: 409, body: { error: 'not_pending', state } })
      expect(draft().state).toBe(state)
    }
    expectNothingCalled()
  })

  it('an apply_failed draft answers with its apply_error', async () => {
    const apply_error = { code: 'patch_drop_unmatched', message: 'x' }
    seedDraft({ state: 'apply_failed', apply_error })
    const res = await approve()
    expect(res).toEqual({
      status: 409,
      body: { error: 'not_pending', state: 'apply_failed', apply_error },
    })
    expectNothingCalled()
  })

  describe('a moved brief makes it stale and applies nothing', () => {
    async function expectStale() {
      const res = await approve()
      expect(res).toEqual({ status: 409, body: { error: 'stale' } })
      expect(draft().state).toBe('stale')
      expect(project().round_draft_pending_id).toBeNull()
      expect(applyBriefPaste).not.toHaveBeenCalled()
      expect(writeCuratorMemory).not.toHaveBeenCalled()
      expect(eventsNamed('round_approve_stale')).toHaveLength(1)
    }

    it('a newer brief version', async () => {
      getLatestBriefDoc.mockResolvedValue({ id: 'b1', data: () => ({ version: 4 }) })
      await expectStale()
    })

    it('an unfolded note the draft did not see', async () => {
      listUnfoldedNotes.mockResolvedValue([{ id: 'n1' }, { id: 'n2' }])
      await expectStale()
    })

    it('a paste since the draft', async () => {
      fake.seed('projects', 'p1', {
        round_draft_pending_id: 'd1',
        payload_pasted_at: '2026-12-04T12:00:00.000Z',
      })
      await expectStale()
    })
  })

  it('an old draft is expired', async () => {
    seedDraft({ created_at: ago(8 * 24 * 60 * 60 * 1000) })
    const res = await approve()
    expect(res).toEqual({ status: 409, body: { error: 'not_pending', state: 'expired' } })
    expect(draft().state).toBe('expired')
    expect(project().round_draft_pending_id).toBeNull()
    expectNothingCalled()
  })

  it('stale_prep from the paste is stale too', async () => {
    applyBriefPaste.mockResolvedValue({ ok: false, status: 409, body: { error: 'stale_prep' } })
    const res = await approve()
    expect(res).toEqual({ status: 409, body: { error: 'stale' } })
    expect(draft().state).toBe('stale')
    expect(project().round_draft_pending_id).toBeNull()
    expect(applyProjectConfig).not.toHaveBeenCalled()
    expect(writeCuratorMemory).not.toHaveBeenCalled()
    const stale = eventsNamed('round_approve_stale')
    expect(stale).toHaveLength(1)
    expect(stale[0]).toMatchObject({ project_id: 'p1', draft_id: 'd1', state: 'stale' })
  })

  it('an unmatched drop at approve saves nothing', async () => {
    applyBriefPaste.mockResolvedValue({
      ok: false,
      status: 400,
      body: { error: 'patch_drop_unmatched', unmatched: { decisions: ['Gone'] } },
    })
    const res = await approve()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'apply_failed', code: 'patch_drop_unmatched' })
    expect(draft().state).toBe('apply_failed')
    expect((draft().apply_error as { code: string }).code).toBe('patch_drop_unmatched')
    expect(project().round_draft_pending_id).toBeNull()
    for (const fn of [applyProjectConfig, startSession, emailMakers, writeCuratorMemory]) {
      expect(fn).not.toHaveBeenCalled()
    }
    expect(eventsNamed('round_approve_failed')).toHaveLength(1)
  })

  it('a paste that throws saves nothing', async () => {
    applyBriefPaste.mockRejectedValue(new Error('firestore down'))
    const res = await approve()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'apply_failed', code: 'paste_threw' })
    expect(draft().state).toBe('apply_failed')
    expect(writeCuratorMemory).not.toHaveBeenCalled()
  })

  it('a payload that does not parse saves nothing', async () => {
    seedDraft({ payload: '' })
    const res = await approve()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'apply_failed', code: 'invalid_payload' })
    expect(draft().state).toBe('apply_failed')
    expect(project().round_draft_pending_id).toBeNull()
    expectNothingCalled()
  })

  describe('a rewrite draft (the payload carries a whole brief)', () => {
    const rewriteBrief = {
      problem: 'A short problem.',
      target_users: 'Test users.',
      features: [{ name: 'Sounds', description: 'Soft pop' }],
      constraints: 'None.',
      additional_context: '',
    }
    const rewritePayload = JSON.stringify({
      _payload_type: 'next-convo',
      _prep_stamp: stamp,
      brief: rewriteBrief,
      welcome_message: 'Hi Danny, round two.',
    })

    it('is pasted as a whole brief with the draft stamp', async () => {
      seedDraft({ payload: rewritePayload })
      const res = await approve()
      expect(res.status).toBe(200)
      expect(draft().state).toBe('applied')
      const input = applyBriefPaste.mock.calls[0][2]
      expect(input.content).toEqual(rewriteBrief)
      expect(input.patch).toBeUndefined()
      expect(input.prep_stamp).toEqual(stamp)
      expect(input.force).toBe(false)
      // The config step still gets the payload's own fields.
      expect(applyProjectConfig.mock.calls[0][2].welcome_message).toBe('Hi Danny, round two.')
    })

    it('a stale whole-brief paste closes the draft as stale', async () => {
      seedDraft({ payload: rewritePayload })
      applyBriefPaste.mockResolvedValue({ ok: false, status: 409, body: { error: 'stale_prep' } })
      const res = await approve()
      expect(res).toEqual({ status: 409, body: { error: 'stale' } })
      expect(draft().state).toBe('stale')
      expect(applyProjectConfig).not.toHaveBeenCalled()
    })
  })

  it('a patch draft is still pasted as a patch', async () => {
    await approve()
    const input = applyBriefPaste.mock.calls[0][2]
    expect(input.patch).toEqual({ decisions: [{ topic: 'Sounds', decision: 'Soft pop' }] })
    expect(input.content).toBeUndefined()
  })

  it('a bare brief with no payload type is still refused', async () => {
    seedDraft({ payload: JSON.stringify({ problem: 'P' }) })
    const res = await approve()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ error: 'apply_failed', code: 'invalid_payload' })
    expect(draft().state).toBe('apply_failed')
    expectNothingCalled()
  })

  it('the start runs only when the import agrees', async () => {
    applyProjectConfig.mockResolvedValue({ ok: true, body: { import_applied: 'applied' } })
    const res = await approve()
    expect(res.status).toBe(200)
    expect(draft().state).toBe('applied')
    const result = draft().result as Record<string, unknown>
    expect(result.step).toBe('none')
    expect(result.import_applied).toBe('applied')
    expect(result.session_number).toBeNull()
    expect(result.emailed_to).toEqual([])
    expect(startSession).not.toHaveBeenCalled()
    expect(emailMakers).not.toHaveBeenCalled()
    expect(result.memory_written).toEqual(['voice'])
  })

  it('a reminder draft sends the reminder', async () => {
    seedDraft({ next_step: { kind: 'remind', conversation_number: 1 } })
    applyProjectConfig.mockResolvedValue({ ok: true, body: { import_applied: 'applied' } })
    const res = await approve()
    expect(res.status).toBe(200)
    expect(emailMakers.mock.calls[0][2]).toBe('reminder')
    expect(emailMakers.mock.calls[0][3]).toEqual({ sender: 'owner@example.com' })
    expect(startSession).not.toHaveBeenCalled()
    const result = draft().result as Record<string, unknown>
    expect(result.step).toBe('remind')
    expect(result.emailed_to).toEqual(['m@example.com'])
  })

  it('a failed start keeps the brief and names the step', async () => {
    startSession.mockResolvedValue({ ok: false, status: 404, body: { error: 'Not found' } })
    const res = await approve()
    expect(res.status).toBe(200)
    expect(draft().state).toBe('applied')
    const result = draft().result as Record<string, unknown>
    expect(result.failed_step).toBe('start')
    expect(result.step).toBe('start')
    expect(result.session_number).toBeNull()
    expect(result.welcome_posted).toBeNull()
    expect(emailMakers).not.toHaveBeenCalled()
    expect(result.memory_written).toEqual(['voice'])
    const failed = eventsNamed('round_followup_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ project_id: 'p1', draft_id: 'd1', step: 'start' })
  })

  it('a refused email keeps the conversation and names the step', async () => {
    const text = 'This brief has no maker email to send to. Add one first.'
    emailMakers.mockResolvedValue({ ok: false, status: 400, body: { error: text } })
    const res = await approve()
    expect(res.status).toBe(200)
    const result = draft().result as Record<string, unknown>
    expect(result.failed_step).toBe('email')
    expect(result.failed_message).toBe(text)
    expect(result.session_number).toBe(2)
    expect(result.emailed_to).toEqual([])
    expect(eventsNamed('round_followup_failed')[0]).toMatchObject({ step: 'email', message: text })
  })

  it('a config write that throws is failed_step config', async () => {
    applyProjectConfig.mockRejectedValue(new Error('write failed'))
    const res = await approve()
    expect(res.status).toBe(200)
    expect(draft().state).toBe('applied')
    expect(project().round_draft_pending_id).toBeNull()
    const result = draft().result as Record<string, unknown>
    expect(result.failed_step).toBe('config')
    expect(result.failed_message).toBe('write failed')
    expect(result.import_applied).toBeNull()
    expect(result.step).toBe('none')
    expect(startSession).not.toHaveBeenCalled()
    expect(emailMakers).not.toHaveBeenCalled()
    expect(result.memory_written).toEqual(['voice'])
  })

  it('a prep refresh that throws stops nothing', async () => {
    refreshPrepNudge.mockRejectedValue(new Error('model down'))
    const res = await approve()
    expect(res.status).toBe(200)
    const result = draft().result as Record<string, unknown>
    expect(result.failed_step).toBeNull()
    expect(result.session_number).toBe(2)
    expect(result.emailed_to).toEqual(['m@example.com'])
  })

  describe('a prep refresh that hangs', () => {
    beforeEach(() => {
      // Only the timers: the fake Firestore and the mocks run on promises.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('is given up after 20 seconds: the conversation starts and the email goes', async () => {
      refreshPrepNudge.mockImplementation(() => new Promise(() => {}))
      const pending = approve()
      await vi.advanceTimersByTimeAsync(20_000)
      const res = await pending
      expect(res.status).toBe(200)
      const result = draft().result as Record<string, unknown>
      expect(result.step).toBe('start')
      expect(result.failed_step).toBeNull()
      expect(result.session_number).toBe(2)
      expect(result.emailed_to).toEqual(['m@example.com'])
    })

    it('a rejection after it was given up is not an unhandled rejection', async () => {
      refreshPrepNudge.mockImplementation(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 30_000))
      )
      const unhandled: unknown[] = []
      const onUnhandled = (reason: unknown) => unhandled.push(reason)
      process.on('unhandledRejection', onUnhandled)
      try {
        const pending = approve()
        await vi.advanceTimersByTimeAsync(20_000)
        expect((await pending).status).toBe(200)
        await vi.advanceTimersByTimeAsync(10_000)
        // Lets Node report an unhandled rejection, if there is one.
        await new Promise((resolve) => setImmediate(resolve))
        expect(unhandled).toEqual([])
      } finally {
        process.off('unhandledRejection', onUnhandled)
      }
    })
  })

  it('a re-check of the claim that throws releases the claim', async () => {
    // The claim is the first transaction, the re-check before the paste the second.
    failTransactionsAfter(1, 1)
    const res = await approve()
    expect(res).toEqual({
      status: 409,
      body: { error: 'apply_failed', code: 'read_failed', message: 'deadline exceeded' },
    })
    expect(draft().state).toBe('pending')
    expect(draft().applying_at).toBeNull()
    expect(project().round_draft_pending_id).toBe('d1')
    expect(applyBriefPaste).not.toHaveBeenCalled()
  })

  it('a memory write that throws is logged and left out', async () => {
    writeCuratorMemory.mockRejectedValue(new Error('memory down'))
    const res = await approve()
    expect(res.status).toBe(200)
    expect(draft().state).toBe('applied')
    expect((draft().result as Record<string, unknown>).memory_written).toEqual([])
    const failed = eventsNamed('round_memory_write_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ project_id: 'p1', draft_id: 'd1', file: 'voice' })
  })

  it('a read that throws before anything was saved releases the claim', async () => {
    getLatestBriefDoc.mockRejectedValueOnce(new Error('firestore unavailable'))
    const res = await approve()
    expect(res).toEqual({
      status: 409,
      body: { error: 'apply_failed', code: 'read_failed', message: 'firestore unavailable' },
    })
    expect(draft().state).toBe('pending')
    expect(draft().applying_at).toBeNull()
    expect(draft().approved_by).toBeNull()
    expect(project().round_draft_pending_id).toBe('d1')
    expect(applyBriefPaste).not.toHaveBeenCalled()
    const failed = eventsNamed('round_approve_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({
      project_id: 'p1',
      draft_id: 'd1',
      code: 'read_failed',
      message: 'firestore unavailable',
    })

    // The claim is free again: the next call approves as usual.
    const again = await approve()
    expect(again.status).toBe(200)
    expect(draft().state).toBe('applied')
    expect(applyBriefPaste).toHaveBeenCalledTimes(1)
  })

  it('a read that throws after another call closed the claim answers with the state', async () => {
    getLatestBriefDoc.mockImplementationOnce(async () => {
      closeAsInterrupted()
      throw new Error('slow read')
    })
    const res = await approve()
    expect(res).toEqual({
      status: 409,
      body: { error: 'not_pending', state: 'apply_failed', apply_error: interruptedError },
    })
    expect(draft().state).toBe('apply_failed')
    expect(eventsNamed('round_approve_failed')).toHaveLength(0)
    expect(applyBriefPaste).not.toHaveBeenCalled()
  })

  it('a release that throws is logged, then rethrown', async () => {
    getLatestBriefDoc.mockRejectedValueOnce(new Error('slow read'))
    // The claim is the first transaction, the release the second.
    failTransactionsAfter(1, 1)
    await expect(approve()).rejects.toThrow('deadline exceeded')
    const failed = eventsNamed('round_approve_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({
      project_id: 'p1',
      draft_id: 'd1',
      code: 'release_failed',
      message: 'deadline exceeded',
    })
  })

  it('a claim lost during the reads saves nothing', async () => {
    getLatestBriefDoc.mockImplementationOnce(async () => {
      closeAsInterrupted()
      return { id: 'b1', data: () => ({ version: 3 }) }
    })
    const res = await approve()
    expect(res).toEqual({
      status: 409,
      body: { error: 'not_pending', state: 'apply_failed', apply_error: interruptedError },
    })
    expect(applyBriefPaste).not.toHaveBeenCalled()
    expect(draft().state).toBe('apply_failed')
    expect(draft().apply_error).toEqual(interruptedError)
    expectNothingCalled()
  })

  describe('the closing write', () => {
    // The claim and the check before the paste are the first two
    // transactions; the closing write is the next one (memory writes are mocked).
    const failClosingWrites = (times: number) => failTransactionsAfter(2, times)

    it('one throw is retried: still 200 and applied', async () => {
      failClosingWrites(1)
      const res = await approve()
      expect(res.status).toBe(200)
      expect(draft().state).toBe('applied')
      expect(project().round_draft_pending_id).toBeNull()
      expect(eventsNamed('round_approve_failed')).toHaveLength(0)
    })

    it('two throws log the whole result, then rethrow', async () => {
      failClosingWrites(2)
      await expect(approve()).rejects.toThrow('deadline exceeded')
      const failed = eventsNamed('round_approve_failed')
      expect(failed).toHaveLength(1)
      expect(failed[0]).toMatchObject({
        project_id: 'p1',
        draft_id: 'd1',
        code: 'close_failed',
        message: 'deadline exceeded',
        result: {
          brief_version: 4,
          import_applied: 'maker_replied',
          step: 'start',
          failed_step: null,
          failed_message: null,
          session_number: 2,
          welcome_posted: true,
          emailed_to: ['m@example.com'],
          suppressed: false,
          memory_written: ['voice'],
        },
      })
    })
  })

  it('a refused activity update is logged and the email still goes', async () => {
    applyProjectConfig
      .mockResolvedValueOnce({ ok: true, body: { import_applied: 'maker_replied' } })
      .mockResolvedValueOnce({ ok: false, status: 404, body: { error: 'Project not found' } })
    const res = await approve()
    expect(res.status).toBe(200)
    expect(emailMakers).toHaveBeenCalledTimes(1)
    expect((draft().result as Record<string, unknown>).failed_step).toBeNull()
    const failed = eventsNamed('round_followup_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({
      project_id: 'p1',
      draft_id: 'd1',
      step: 'activity',
      message: 'Project not found',
    })
  })

  it('an unknown draft is 404', async () => {
    const res = await approveRound(fake.db, 'nope', {
      now: NOW,
      approverEmail: 'owner@example.com',
    })
    expect(res).toEqual({ status: 404, body: { error: 'Not found' } })
    expectNothingCalled()
  })
})
