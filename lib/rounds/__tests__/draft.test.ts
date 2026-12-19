import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'
import { createFakeFirestore } from '@/lib/integration/__tests__/fake-firestore'
import type { BriefContent } from '@/lib/types'

const buildPrepForProject = vi.fn()
vi.mock('@/lib/agent/prep-server', () => ({
  buildPrepForProject: (...a: unknown[]) => buildPrepForProject(...a),
}))
const getLatestBriefDoc = vi.fn()
vi.mock('@/lib/api/latest-brief', () => ({
  getLatestBriefDoc: (...a: unknown[]) => getLatestBriefDoc(...a),
}))
const listUnfoldedNotes = vi.fn()
vi.mock('@/lib/api/brief-notes', async (orig) => ({
  ...(await orig<typeof import('@/lib/api/brief-notes')>()),
  listUnfoldedNotes: (...a: unknown[]) => listUnfoldedNotes(...a),
}))
const readCuratorMemory = vi.fn()
vi.mock('../memory', async (orig) => ({
  ...(await orig<typeof import('../memory')>()),
  readCuratorMemory: (...a: unknown[]) => readCuratorMemory(...a),
  writeCuratorMemory: vi.fn(async () => {
    throw new Error('drafting must not write memory')
  }),
}))
const ownerEmails = vi.fn()
vi.mock('../owners', () => ({ ownerEmails: (...a: unknown[]) => ownerEmails(...a) }))
const sendRoundEmail = vi.fn()
vi.mock('../send-email', () => ({
  sendRoundEmail: (...a: unknown[]) => sendRoundEmail(...a),
}))
// Mocked so these tests see the call, not the mail.
const sendApprovalEmail = vi.fn()
vi.mock('../send-approval', () => ({
  sendApprovalEmail: (...a: unknown[]) => sendApprovalEmail(...a),
}))
const validateSubmission = vi.fn()
vi.mock('../validate', async (orig) => ({
  ...(await orig<typeof import('../validate')>()),
  validateSubmission: (...a: unknown[]) => validateSubmission(...a),
}))
vi.mock('@/lib/observability/anthropic', () => ({ logAnthropicCall: vi.fn(async () => {}) }))

import { draftRound, STORE_ATTEMPTS, STORE_RETRY_PAUSES_MS } from '../draft'
import {
  CURATOR_MODEL,
  SUBMIT_REWRITE_TOOL,
  buildCuratorSystemPrompt,
  type CuratorClient,
} from '../curator'
import { rewriteSizeBlock } from '../size-prompt'
import { failedInputKey, pacificDay } from '../budget'

const NOW = new Date('2026-12-03T18:00:00.000Z')
const brief: BriefContent = {
  problem: 'Kids learn shapes',
  target_users: 'Grade 1',
  features: ['Drag shapes'],
  constraints: '',
  additional_context: '',
  decisions: [{ topic: 'Levels', decision: 'Three levels' }],
  open_risks: ['Will the tablets cope?'],
  queued: ['Add sound effects'],
}
const stamp = { brief_version: 4, note_ids: ['n1'], report_ids: ['r1'] }
const welcome = 'Hi Danny, here is round two.'
const goodAnswer = {
  brief_patch: { decisions: [{ topic: 'Sounds', decision: 'Soft pop on a match' }] },
  welcome_message: welcome,
  summary_for_builder: 'Added sounds.',
  memory_updates: [{ file: 'voice', text: 'Short sentences.' }],
}

// The answer to a rewrite: the whole brief, shorter than the live one.
const rewriteAnswer = {
  brief: {
    problem: 'Kids learn shapes',
    target_users: 'Grade 1',
    features: ['Drag shapes'],
    constraints: '',
    additional_context: '',
    decisions: [{ topic: 'Levels', decision: 'Three levels' }],
    open_risks: [],
    queued: [],
  },
  welcome_message: welcome,
  summary_for_builder: 'Dropped the settled risk and the queue.',
  memory_updates: [],
}

function prep(over: Record<string, unknown> = {}) {
  return {
    userContent: 'prep text',
    stamp,
    hasBriefContent: true,
    sizeMode: 'under',
    projectTitle: 'Shapes game',
    sessionCount: 1,
    currentBrief: brief,
    notes: [],
    reports: [],
    ...over,
  }
}

function message(over: Partial<Anthropic.Message>): Anthropic.Message {
  return {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: CURATOR_MODEL,
    content: [],
    stop_reason: 'tool_use',
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 200 },
    ...over,
  } as Anthropic.Message
}

function toolUse(input: Record<string, unknown>): Anthropic.ContentBlock {
  return { type: 'tool_use', id: 'tu_1', name: 'submit_round', input } as Anthropic.ContentBlock
}

// The parts of a stream call the tests read.
type StreamParams = {
  tools: Anthropic.Tool[]
  messages: Anthropic.MessageParam[]
  system?: unknown
}

function clientReturning(msg: Anthropic.Message) {
  const stream = vi.fn((params?: StreamParams) => {
    void params
    return { finalMessage: async () => msg }
  })
  return { client: { messages: { stream } } as unknown as CuratorClient, stream }
}

const answering = (input: Record<string, unknown>) =>
  clientReturning(message({ content: [toolUse(input)] }))

let fake: ReturnType<typeof createFakeFirestore>
let logs: string[]
// Injected so a retried store never really waits.
const sleep = vi.fn(async (ms: number) => {
  void ms
})

function seedProject(extra: Record<string, unknown> = {}) {
  fake.seed('projects', 'p1', {
    title: 'Shapes game',
    slug: 'shapes-game',
    session_mode: 'discover',
    payload_pasted_at: '2026-12-01T10:00:00.000Z',
    last_maker_message_at: '2026-12-02T10:00:00.000Z',
    ...extra,
  })
}

const run = (client: CuratorClient, trigger: 'manual' | 'cron' = 'manual') =>
  draftRound(fake.db, 'p1', { trigger, now: NOW, client, sleep })
const project = () => fake.get('projects', 'p1')!
const events = () => logs.map((l) => JSON.parse(l) as Record<string, unknown>)
const failedEvent = () => events().find((e) => e.event === 'round_draft_failed')!
const SIZES = { size_before: 22638, size_after: 21000, budget: 20000 }

beforeEach(async () => {
  fake = createFakeFirestore()
  logs = []
  sleep.mockClear()
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logs.push(line)
  })
  // The real check unless a test makes it throw.
  const realValidate = (await vi.importActual<typeof import('../validate')>('../validate'))
    .validateSubmission
  validateSubmission.mockReset().mockImplementation(realValidate)
  buildPrepForProject.mockReset().mockResolvedValue(prep())
  getLatestBriefDoc.mockReset().mockResolvedValue({ id: 'b1', data: () => ({ version: 4 }) })
  listUnfoldedNotes.mockReset().mockResolvedValue([{ id: 'n1' }])
  readCuratorMemory.mockReset().mockResolvedValue({ about: '', voice: '', promises: '' })
  ownerEmails.mockReset().mockResolvedValue(['nico@example.com'])
  sendRoundEmail.mockReset().mockResolvedValue('sent')
  sendApprovalEmail.mockReset().mockResolvedValue('sent')
  seedProject()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('draftRound: a valid answer', () => {
  it('passes the prep notes to the check', async () => {
    const n1 = { id: 'n1', risks_added: ['x'], risks_resolved: [] }
    buildPrepForProject.mockResolvedValue(prep({ notes: [n1] }))
    await run(answering(goodAnswer).client)
    expect(validateSubmission.mock.calls[0][0]).toMatchObject({ notes: [n1] })
  })
  it('stores the matched reasons on the draft, not in its payload', async () => {
    const answer = {
      ...goodAnswer,
      brief_patch: { ...goodAnswer.brief_patch, drop: { open_risks: ['Will the tablets cope?'] } },
      removed_items: [{ text: 'Will the tablets cope?', reason: 'Settled by the speed test.' }],
    }
    await run(answering(answer).client)
    const d = fake.all('round_drafts')[0]
    expect(d.removed_reasons).toEqual([{ text: 'Will the tablets cope?', reason: 'Settled by the speed test.' }])
    expect(d.payload as string).not.toContain('removed_items')
  })
  it('stores a pending draft with the prep stamp and holds the memory updates', async () => {
    const { client } = answering(goodAnswer)
    const r = await run(client)

    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    const drafts = fake.all('round_drafts')
    expect(drafts).toHaveLength(1)
    const d = drafts[0]
    expect(r.body.draft_id).toBe(d.id)
    expect(d.state).toBe('pending')
    expect(d.stamp).toEqual(stamp)
    expect(JSON.parse(d.payload as string)._prep_stamp).toEqual(stamp)
    // What the check derived from the patch is stored as it came.
    const checked = validateSubmission.mock.results[0].value as { askedFor: unknown }
    expect(checked.askedFor).toMatchObject({ new_decisions: ['Sounds: Soft pop on a match'] })
    expect(d.asked_for).toEqual(checked.askedFor)
    expect(d.removed_reasons).toEqual([])
    expect(d.contested_topics).toEqual([])
    expect(d.result).toBeNull()
    expect(d.error).toBeNull()
    expect(d.trigger).toBe('manual')
    expect(d.model).toBe(CURATOR_MODEL)
    expect(d.basis).toEqual({
      payload_pasted_at: '2026-12-01T10:00:00.000Z',
      maker_answered_at: '2026-12-02T10:00:00.000Z',
    })
    expect(d.memory_updates).toEqual([{ file: 'voice', text: 'Short sentences.' }])
    expect((d.preview_lines as string[]).length).toBeGreaterThan(0)
    expect(d.cost_usd).toBeGreaterThan(0)
    // Nothing was written to curator_memory: the writer is mocked to throw.
    expect(fake.all('curator_memory')).toHaveLength(0)

    const p = project()
    expect(p.round_draft_pending_id).toBe(d.id)
    expect(p.round_draft_running_until).toBeNull()
    expect(p.round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 1 })
    expect(p.round_draft_last_call_at).toBe(NOW.toISOString())
    expect(events().find((e) => e.event === 'round_draft_created')).toMatchObject({
      project_id: 'p1',
      draft_id: d.id,
    })
  })

  it('reads the prep user content into the model call and the memory for the prompt', async () => {
    readCuratorMemory.mockResolvedValue({ about: 'Danny teaches.', voice: '', promises: '' })
    const { client, stream } = answering(goodAnswer)
    await run(client)
    const params = (stream.mock.calls[0] as unknown as [Anthropic.MessageStreamParams])[0]
    expect(params.messages[0].content).toBe('prep text')
    expect(String(params.system)).toContain('Danny teaches.')
  })

  it('guesses start with the next conversation number when there is no open conversation', async () => {
    const { client } = answering(goodAnswer)
    await run(client)
    expect(fake.all('round_drafts')[0].next_step).toEqual({ kind: 'start', conversation_number: 2 })
  })

  it('guesses remind when the open conversation is not answered, start when it is', async () => {
    fake.seed('sessions', 's1', {
      project_id: 'p1',
      status: 'active',
      created_at: '2026-12-01T09:00:00.000Z',
    })
    fake.seed('messages', 'm1', {
      session_id: 's1',
      role: 'agent',
      kind: 'welcome',
      created_at: '2026-12-01T10:00:00.000Z',
    })
    await run(answering(goodAnswer).client)
    expect(fake.all('round_drafts')[0].next_step).toEqual({
      kind: 'remind',
      conversation_number: 1,
    })

    // The maker answers the opening: the conversation is done, the next starts.
    fake.seed('messages', 'm2', {
      session_id: 's1',
      role: 'user',
      created_at: '2026-12-01T11:00:00.000Z',
    })
    fake.seed('projects', 'p1', {
      ...project(),
      round_draft_pending_id: null,
      round_draft_calls_today: null,
    })
    await run(answering(goodAnswer).client)
    const second = fake.all('round_drafts').find((d) => d.id !== fake.all('round_drafts')[0].id)!
    expect(second.next_step).toEqual({ kind: 'start', conversation_number: 2 })
  })
})

describe('draftRound: the approval email', () => {
  type StoredEmail = { subject: string; text: string; sent_at: string | null }

  it.each(['cron', 'manual'] as const)(
    'a pending draft stores its approval email and sends it once (%s)',
    async (trigger) => {
      seedProject({ requester_first_name: 'Danny' })
      const r = await run(answering(goodAnswer).client, trigger)

      expect(r.body).toMatchObject({ state: 'pending', reused: false })
      const d = fake.all('round_drafts')[0]
      expect(r.body.draft_id).toBe(d.id)
      const email = d.email as StoredEmail
      expect(email.subject).toBe('Round ready: Shapes game, conversation 2 for Danny')
      expect(email.text).not.toContain(welcome)
      expect(email.text).toContain(`/rounds/${d.id}?approve=1`)
      expect(email.text).toMatch(new RegExp(`/rounds/${d.id}$`, 'm'))
      // The sender is mocked, so this is the draft as first written.
      expect(email.sent_at).toBeNull()
      expect(Object.keys(email).sort()).toEqual(['sent_at', 'subject', 'text'])
      expect(sendApprovalEmail).toHaveBeenCalledTimes(1)
      // The send time is read at the send, not the `now` taken before the
      // curator call, so sent_at is not created_at.
      expect(sendApprovalEmail).toHaveBeenCalledWith(fake.db, d.id, expect.any(Date))
      expect(sendApprovalEmail.mock.calls[0][2]).not.toBe(NOW)
      // The owners' failure email is not sent for a good draft.
      expect(sendRoundEmail).not.toHaveBeenCalled()
    }
  )

  it('a send that fails does not change the response or the draft', async () => {
    sendApprovalEmail.mockResolvedValue('failed')
    const r = await run(answering(goodAnswer).client)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    expect(fake.all('round_drafts')[0].state).toBe('pending')
  })

  it('a reused pending draft sends nothing', async () => {
    await run(answering(goodAnswer).client)
    sendApprovalEmail.mockClear()
    const again = await run(answering(goodAnswer).client)
    expect(again.body).toMatchObject({ reused: true })
    expect(sendApprovalEmail).not.toHaveBeenCalled()
  })

  it('a failed draft stores no email and sends none', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
    await run(answering(goodAnswer).client)
    const d = fake.all('round_drafts')[0]
    expect(d.state).toBe('failed')
    expect(d.email).toBeNull()
    expect(sendApprovalEmail).not.toHaveBeenCalled()
  })

  it('an email that cannot be built still stores the paid draft', async () => {
    const realValidate = (await vi.importActual<typeof import('../validate')>('../validate'))
      .validateSubmission
    // An ok check whose payload the email builder cannot read.
    validateSubmission.mockImplementation((input: Parameters<typeof realValidate>[0]) => ({
      ...realValidate(input),
      payload: 'not json',
    }))
    const r = await run(answering(goodAnswer).client)

    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    const d = fake.all('round_drafts')[0]
    expect(d.state).toBe('pending')
    expect(d.email).toBeNull()
    expect(d.cost_usd).toBeGreaterThan(0)
    expect(project().round_draft_pending_id).toBe(d.id)
    const failed = events().filter((e) => e.event === 'round_draft_email_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ project_id: 'p1', draft_id: d.id })
    expect(sendApprovalEmail).not.toHaveBeenCalled()
  })

  it('a contested lock on the live brief is named in the email', async () => {
    buildPrepForProject.mockResolvedValue(
      prep({
        currentBrief: {
          ...brief,
          decisions: [
            ...brief.decisions!,
            {
              topic: 'Colour palette',
              decision: 'Pastels only',
              locked: true,
              contested: { proposed: 'x', reason: 'y' },
            },
          ],
        },
      })
    )
    await run(answering(goodAnswer).client)
    const email = fake.all('round_drafts')[0].email as StoredEmail
    expect(email.text).not.toContain('A contested lock')
    expect(fake.all('round_drafts')[0].contested_topics).toEqual(['Colour palette'])
  })
})

describe('draftRound: failures before the model', () => {
  it('an over-budget brief is drafted as a rewrite', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    const { client, stream } = answering(rewriteAnswer)
    const r = await run(client)

    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    expect(stream.mock.calls[0][0]!.tools[0]).toBe(SUBMIT_REWRITE_TOOL)
    expect(stream.mock.calls[0][0]!.messages[0].content).toBe(
      'prep text\n\n' + rewriteSizeBlock(brief)
    )
    expect(validateSubmission.mock.calls[0][0].mode).toBe('rewrite')
    const d = fake.all('round_drafts')[0]
    expect(d.rewrite).toMatchObject({
      counts: { open_risks: { before: 1, after: 0 }, queued: { before: 1, after: 0 } },
      locks_restored: [],
    })
    expect(d.error).toBeNull()
    expect(events().find((e) => e.event === 'round_draft_created')).toMatchObject({
      mode: 'rewrite',
    })
  })

  it('a brief under budget is drafted as a patch, with rewrite null', async () => {
    const { client, stream } = answering(goodAnswer)
    await run(client)

    expect(stream.mock.calls[0][0]!.tools[0].input_schema.properties).toHaveProperty('brief_patch')
    expect(stream.mock.calls[0][0]!.messages[0].content).toBe('prep text')
    expect(stream.mock.calls[0][0]!.system).toBe(
      buildCuratorSystemPrompt({ about: '', voice: '', promises: '' }, 'patch')
    )
    expect(validateSubmission.mock.calls[0][0].mode).toBe('patch')
    expect(fake.all('round_drafts')[0].rewrite).toBeNull()
    expect(events().find((e) => e.event === 'round_draft_created')).toMatchObject({ mode: 'patch' })
  })

  it('a rewrite still over budget fails with its cost and leaves nothing pending', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    validateSubmission.mockReturnValue({
      ok: false,
      code: 'rewrite_over_budget',
      message: 'The rewrite is 21,000 characters, over the budget of 20,000.',
    })
    const r = await run(answering(rewriteAnswer).client, 'cron')

    expect(r.body).toMatchObject({ state: 'failed', code: 'rewrite_over_budget' })
    const d = fake.all('round_drafts')[0]
    expect(d.state).toBe('failed')
    expect(d.cost_usd).toBeGreaterThan(0)
    expect(d.model).toBe(CURATOR_MODEL)
    expect(project().round_draft_pending_id ?? null).toBeNull()
    expect(project().round_draft_running_until).toBeNull()
    expect(sendRoundEmail).toHaveBeenCalledTimes(1) // the cron's failure email
  })

  it('an over-budget rewrite stores its sizes on the draft and logs them with the mode', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    validateSubmission.mockReturnValue({
      ok: false,
      code: 'rewrite_over_budget',
      message: 'The rewrite is 21,000 characters, over the budget of 20,000.',
      sizes: SIZES,
    })
    await run(answering(rewriteAnswer).client, 'cron')

    const d = fake.all('round_drafts')[0]
    expect(d.error).toEqual({
      code: 'rewrite_over_budget',
      message: 'The rewrite is 21,000 characters, over the budget of 20,000.',
      sizes: SIZES,
    })
    expect(failedEvent()).toEqual({
      event: 'round_draft_failed',
      project_id: 'p1',
      draft_id: expect.any(String),
      code: 'rewrite_over_budget',
      cost_usd: expect.any(Number),
      mode: 'rewrite',
      ...SIZES,
    })
    expect((sendRoundEmail.mock.calls[0] as unknown[])[1]).toMatchObject({
      text: expect.stringContaining('22,638 characters before the rewrite and 21,000 after it'),
    })
  })

  it('an over-budget verdict with no sizes leaves the fields out, never zero', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    validateSubmission.mockReturnValue({ ok: false, code: 'rewrite_over_budget', message: 'x' })
    await run(answering(rewriteAnswer).client, 'cron')
    expect('sizes' in (fake.all('round_drafts')[0].error as object)).toBe(false)
    const e = failedEvent()
    expect(e.mode).toBe('rewrite')
    for (const key of ['size_before', 'size_after', 'budget']) expect(key in e).toBe(false)
  })

  it('a rewrite that fails for another reason logs the mode and no sizes', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    await run(answering({ ...rewriteAnswer, welcome_message: ' ' }).client)
    const e = failedEvent()
    expect(e).toMatchObject({ code: 'no_welcome', mode: 'rewrite' })
    expect('size_after' in e).toBe(false)
  })

  it('a patch failure logs mode patch; no_brief logs no mode', async () => {
    await run(answering({ ...goodAnswer, welcome_message: ' ' }).client)
    expect(failedEvent()).toMatchObject({ code: 'no_welcome', mode: 'patch' })

    logs.length = 0
    seedProject()
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
    await run(answering(goodAnswer).client)
    expect(failedEvent().code).toBe('no_brief')
    expect('mode' in failedEvent()).toBe(false)
  })

  it('no_brief: stores a zero-cost failed draft, with the slot counted and the input remembered', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
    const { client, stream } = answering(goodAnswer)
    const r = await run(client, 'cron')

    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'failed', code: 'no_brief' })
    expect(stream).not.toHaveBeenCalled()
    expect(sendRoundEmail.mock.calls[0][0]).toEqual(['nico@example.com'])
    const d = fake.all('round_drafts')[0]
    expect(d.state).toBe('failed')
    expect(d.cost_usd).toBe(0)
    expect(d.model).toBe('')
    expect(d.usage).toEqual({
      input_tokens: 0,
      output_tokens: 0,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    })
    expect(d.next_step).toBeNull()
    expect((d.error as { code: string }).code).toBe('no_brief')
    expect(project().round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 1 })
    expect(project().round_draft_running_until).toBeNull()
    expect(project().round_draft_pending_id).toBeUndefined()
  })

  it('no_brief under a manual press sends no email', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
    await run(answering(goodAnswer).client, 'manual')
    expect(sendRoundEmail).not.toHaveBeenCalled()
  })

  it('no_brief: failed draft, no model call, one email under cron', async () => {
    buildPrepForProject.mockResolvedValue(
      prep({ sizeMode: 'no_brief', currentBrief: null, hasBriefContent: false })
    )
    const { client, stream } = answering(goodAnswer)
    const r = await run(client, 'cron')
    expect(r.body).toMatchObject({ state: 'failed', code: 'no_brief' })
    expect(stream).not.toHaveBeenCalled()
    expect(sendRoundEmail).toHaveBeenCalledTimes(1)
  })

  it('records the failed-input key from the prep stamp, the maker answer and the paste time', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
    await run(answering(goodAnswer).client)
    expect(project().round_draft_failed_key).toBe(
      failedInputKey({
        briefVersion: 4,
        noteIds: ['n1'],
        reportIds: ['r1'],
        makerAnsweredAt: '2026-12-02T10:00:00.000Z',
        payloadPastedAt: '2026-12-01T10:00:00.000Z',
      })
    )
  })
})

describe('draftRound: failures after the model', () => {
  it('an unmatched drop is drop_unmatched, keeps its cost, and sends one email under cron', async () => {
    const { client } = answering({
      ...goodAnswer,
      brief_patch: { drop: { decisions: ['A decision that is not there'] } },
    })
    const r = await run(client, 'cron')
    expect(r.body).toMatchObject({ state: 'failed', code: 'drop_unmatched' })
    const d = fake.all('round_drafts')[0]
    expect((d.error as { unmatched: unknown }).unmatched).toEqual({
      decisions: ['A decision that is not there'],
    })
    expect(d.cost_usd).toBeGreaterThan(0)
    expect(d.model).toBe(CURATOR_MODEL)
    expect(project().round_draft_failed_key).toEqual(expect.any(String))
    expect(sendRoundEmail).toHaveBeenCalledTimes(1)
    expect((sendRoundEmail.mock.calls[0] as unknown[])[1]).toMatchObject({
      text: expect.stringContaining('A decision that is not there'),
    })
  })

  it('a blank welcome is no_welcome', async () => {
    const r = await run(answering({ ...goodAnswer, welcome_message: '   ' }).client)
    expect(r.body).toMatchObject({ state: 'failed', code: 'no_welcome' })
  })

  it('an answer with no tool call is model_failed', async () => {
    const { client } = clientReturning(
      message({ content: [{ type: 'text', text: 'Here is the round.' } as Anthropic.ContentBlock] })
    )
    const r = await run(client)
    expect(r.body).toMatchObject({ state: 'failed', code: 'model_failed' })
  })

  it('an answer with no tool call in rewrite mode logs model_failed with mode rewrite', async () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    const { client } = clientReturning(
      message({ content: [{ type: 'text', text: 'Here is the round.' } as Anthropic.ContentBlock] })
    )
    await run(client)
    expect(failedEvent()).toMatchObject({ code: 'model_failed', mode: 'rewrite' })
    expect('size_after' in failedEvent()).toBe(false)
  })

  it('max_tokens is model_failed even with a complete-looking tool call', async () => {
    const { client } = clientReturning(
      message({ stop_reason: 'max_tokens', content: [toolUse(goodAnswer)] })
    )
    const r = await run(client)
    expect(r.body).toMatchObject({ state: 'failed', code: 'model_failed' })
    expect(fake.all('round_drafts')[0].cost_usd).toBeGreaterThan(0)
  })

  it('a client that throws is model_failed and the lock is cleared', async () => {
    const client = {
      messages: {
        stream: () => {
          throw new Error('socket hang up')
        },
      },
    } as unknown as CuratorClient
    const r = await run(client)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'failed', code: 'model_failed' })
    expect(project().round_draft_running_until).toBeNull()
  })

  it('a check that throws after a paid call is a failed invalid_payload draft that keeps the cost', async () => {
    validateSubmission.mockImplementation(() => {
      throw new Error('preview blew up')
    })
    const r = await run(answering(goodAnswer).client)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'failed', code: 'invalid_payload' })
    const d = fake.all('round_drafts')[0]
    expect(d.state).toBe('failed')
    expect(d.cost_usd).toBeGreaterThan(0)
    expect(d.model).toBe(CURATOR_MODEL)
    expect(d.usage).toMatchObject({ input_tokens: 1000, output_tokens: 200 })
    expect((d.error as { code: string; message: string }).code).toBe('invalid_payload')
    expect((d.error as { message: string }).message).toContain('preview blew up')
    expect(project().round_draft_running_until).toBeNull()
    expect(project().round_draft_pending_id ?? null).toBeNull()
  })

  it('cron with no owner rows and a send that throws is still a 200 failed draft', async () => {
    ownerEmails.mockResolvedValue(['ops@example.com'])
    sendRoundEmail.mockRejectedValue(new Error('resend 500'))
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
    const r = await run(answering(goodAnswer).client, 'cron')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'failed', code: 'no_brief' })
    expect(events().find((e) => e.event === 'round_draft_failure_email_failed')).toMatchObject({
      project_id: 'p1',
    })
    expect(fake.all('round_drafts')[0].state).toBe('failed')
  })

  it('a failure to look up the owners does not change the response either', async () => {
    ownerEmails.mockRejectedValue(new Error('firestore down'))
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
    const r = await run(answering(goodAnswer).client, 'cron')
    expect(r.body).toMatchObject({ state: 'failed' })
  })
})

describe('draftRound: the failure email is accounted for', () => {
  const eventsNamed = (name: string) => events().filter((e) => e.event === name)
  const overBudget = () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    validateSubmission.mockReturnValue({
      ok: false,
      code: 'rewrite_over_budget',
      message: 'x',
      sizes: SIZES,
    })
  }

  it('a sent mail logs round_draft_failure_email_sent and marks the answer', async () => {
    overBudget()
    ownerEmails.mockResolvedValue(['a@example.com', 'b@example.com'])
    const r = await run(answering(rewriteAnswer).client, 'cron')
    expect(r.body.failure_emailed).toBe(true)
    expect(eventsNamed('round_draft_failure_email_sent')).toEqual([
      {
        event: 'round_draft_failure_email_sent',
        project_id: 'p1',
        draft_id: r.body.draft_id,
        code: 'rewrite_over_budget',
        recipients: 2,
      },
    ])
  })

  it('a suppressed mail is logged as suppressed, not sent, and not marked', async () => {
    overBudget()
    sendRoundEmail.mockResolvedValue('suppressed')
    const r = await run(answering(rewriteAnswer).client, 'cron')
    expect('failure_emailed' in r.body).toBe(false)
    expect(eventsNamed('round_draft_failure_email_sent')).toEqual([])
    expect(eventsNamed('round_draft_failure_email_suppressed')).toEqual([
      {
        event: 'round_draft_failure_email_suppressed',
        project_id: 'p1',
        draft_id: r.body.draft_id,
      },
    ])
  })

  it('a send that throws is logged with the draft id and not marked', async () => {
    overBudget()
    sendRoundEmail.mockRejectedValue(new Error('Resend error: x'))
    const r = await run(answering(rewriteAnswer).client, 'cron')
    expect('failure_emailed' in r.body).toBe(false)
    expect(eventsNamed('round_draft_failure_email_sent')).toEqual([])
    expect(eventsNamed('round_draft_failure_email_failed')[0]).toMatchObject({
      project_id: 'p1',
      draft_id: r.body.draft_id,
    })
  })

  it('a manual press sends nothing, logs no email line, and still logs the sizes', async () => {
    overBudget()
    const r = await run(answering(rewriteAnswer).client, 'manual')
    expect(sendRoundEmail).not.toHaveBeenCalled()
    expect('failure_emailed' in r.body).toBe(false)
    expect(
      events().filter((e) => String(e.event).startsWith('round_draft_failure_email_'))
    ).toEqual([])
    expect(failedEvent()).toMatchObject(SIZES)
  })

  it('no log line of a failed draft holds an address', async () => {
    overBudget()
    await run(answering(rewriteAnswer).client, 'cron')
    expect(logs.join('\n')).not.toContain('@')
  })
})

describe('draftRound: reservation', () => {
  it('answers 404 for a project that does not exist', async () => {
    const r = await draftRound(fake.db, 'nope', {
      trigger: 'manual',
      now: NOW,
      client: answering(goodAnswer).client,
    })
    expect(r).toEqual({ status: 404, body: { error: 'Not found' } })
    expect(fake.all('round_drafts')).toHaveLength(0)
  })

  it('answers 429 at the daily cap without calling the model', async () => {
    seedProject({ round_draft_calls_today: { day: pacificDay(NOW), count: 3 } })
    const { client, stream } = answering(goodAnswer)
    const r = await run(client)
    expect(r).toEqual({ status: 429, body: { error: 'daily_cap' } })
    expect(stream).not.toHaveBeenCalled()
    expect(buildPrepForProject).not.toHaveBeenCalled()
    expect(project().round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 3 })
    // One line, written after the reservation transaction returned.
    expect(events().filter((e) => e.event === 'round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'daily_cap' },
    ])
  })

  it('a cron call with a call already counted today answers 429 called_today, with no model call', async () => {
    // Another delivery of the same cron event reserved first and failed fast.
    seedProject({ round_draft_calls_today: { day: pacificDay(NOW), count: 1 } })
    const { client, stream } = answering(goodAnswer)
    const r = await run(client, 'cron')
    expect(r).toEqual({ status: 429, body: { error: 'called_today' } })
    expect(stream).not.toHaveBeenCalled()
    expect(buildPrepForProject).not.toHaveBeenCalled()
    expect(sendRoundEmail).not.toHaveBeenCalled()
    expect(fake.all('round_drafts')).toHaveLength(0)
    expect(project().round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 1 })
    expect(events().filter((e) => e.event === 'round_draft_skipped')).toEqual([
      { event: 'round_draft_skipped', project_id: 'p1', reason: 'called_today' },
    ])
  })

  it('a manual press with a call already counted today, below the cap, still goes through', async () => {
    seedProject({ round_draft_calls_today: { day: pacificDay(NOW), count: 2 } })
    const { client, stream } = answering(goodAnswer)
    const r = await run(client, 'manual')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'pending' })
    expect(stream).toHaveBeenCalledTimes(1)
    expect(project().round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 3 })
  })

  it('counts from zero on a new Pacific day', async () => {
    seedProject({ round_draft_calls_today: { day: '2026-12-02', count: 3 } })
    const r = await run(answering(goodAnswer).client)
    expect(r.status).toBe(200)
    expect(project().round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 1 })
  })

  it('answers 409 in_progress while another call runs, with no model call and no extra count', async () => {
    seedProject({
      round_draft_calls_today: { day: pacificDay(NOW), count: 1 },
      round_draft_running_until: new Date(NOW.getTime() + 60_000).toISOString(),
    })
    const { client, stream } = answering(goodAnswer)
    const r = await run(client)
    expect(r).toEqual({ status: 409, body: { error: 'in_progress' } })
    expect(stream).not.toHaveBeenCalled()
    expect(buildPrepForProject).not.toHaveBeenCalled()
    expect(project().round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 1 })
  })

  it('an expired lock does not block', async () => {
    seedProject({ round_draft_running_until: new Date(NOW.getTime() - 1000).toISOString() })
    const r = await run(answering(goodAnswer).client)
    expect(r.status).toBe(200)
  })

  it('two presses in a row make one call: the second finds the draft pending and fresh', async () => {
    const first = answering(goodAnswer)
    const a = await run(first.client)
    const second = answering(goodAnswer)
    const b = await run(second.client)
    expect(b.body).toEqual({ draft_id: a.body.draft_id, state: 'pending', reused: true })
    expect(second.stream).not.toHaveBeenCalled()
    expect(project().round_draft_calls_today).toEqual({ day: pacificDay(NOW), count: 1 })
  })
})

describe('draftRound: a pending draft', () => {
  const pendingDraft = (over: Record<string, unknown> = {}) => ({
    project_id: 'p1',
    state: 'pending',
    created_at: new Date(NOW.getTime() - 3600_000).toISOString(),
    stamp,
    basis: { payload_pasted_at: '2026-12-01T10:00:00.000Z', maker_answered_at: null },
    ...over,
  })

  it('a fresh one is returned as is, with no model call and no count', async () => {
    fake.seed('round_drafts', 'old', pendingDraft())
    seedProject({ round_draft_pending_id: 'old' })
    const { client, stream } = answering(goodAnswer)
    const r = await run(client)
    expect(r).toEqual({ status: 200, body: { draft_id: 'old', state: 'pending', reused: true } })
    expect(stream).not.toHaveBeenCalled()
    expect(project().round_draft_calls_today).toBeUndefined()
  })

  it('one made for an older brief version is marked stale and a new draft is made', async () => {
    getLatestBriefDoc.mockResolvedValue({ id: 'b1', data: () => ({ version: 5 }) })
    buildPrepForProject.mockResolvedValue(prep({ stamp: { ...stamp, brief_version: 5 } }))
    fake.seed('round_drafts', 'old', pendingDraft())
    seedProject({ round_draft_pending_id: 'old' })
    const r = await run(answering(goodAnswer).client)

    expect(fake.get('round_drafts', 'old')!.state).toBe('stale')
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    expect(r.body.draft_id).not.toBe('old')
    expect(project().round_draft_pending_id).toBe(r.body.draft_id)
  })

  it('one being approved answers in_progress and is left alone, with no model call', async () => {
    // The approve has already moved the brief: a freshness check would call it stale.
    getLatestBriefDoc.mockResolvedValue({ id: 'b1', data: () => ({ version: 5 }) })
    fake.seed(
      'round_drafts',
      'old',
      pendingDraft({
        state: 'applying',
        applying_at: new Date(NOW.getTime() - 10_000).toISOString(),
      })
    )
    seedProject({ round_draft_pending_id: 'old' })
    const { client, stream } = answering(goodAnswer)
    const r = await run(client)
    expect(r).toEqual({ status: 409, body: { error: 'in_progress' } })
    expect(fake.get('round_drafts', 'old')!.state).toBe('applying')
    expect(project().round_draft_pending_id).toBe('old')
    expect(project().round_draft_calls_today).toBeUndefined()
    expect(stream).not.toHaveBeenCalled()
    expect(buildPrepForProject).not.toHaveBeenCalled()
    expect(fake.all('round_drafts')).toHaveLength(1)
  })

  it('one whose approve claim is past 120 seconds is closed as interrupted, and drafting goes on', async () => {
    // The dead approve may have moved the brief: it must not read as stale.
    getLatestBriefDoc.mockResolvedValue({ id: 'b1', data: () => ({ version: 5 }) })
    buildPrepForProject.mockResolvedValue(prep({ stamp: { ...stamp, brief_version: 5 } }))
    fake.seed(
      'round_drafts',
      'old',
      pendingDraft({
        state: 'applying',
        applying_at: new Date(NOW.getTime() - 121_000).toISOString(),
      })
    )
    seedProject({ round_draft_pending_id: 'old' })
    const r = await run(answering(goodAnswer).client)

    const old = fake.get('round_drafts', 'old')!
    expect(old.state).toBe('apply_failed')
    expect((old.apply_error as { code: string }).code).toBe('interrupted')
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    expect(r.body.draft_id).not.toBe('old')
    expect(project().round_draft_pending_id).toBe(r.body.draft_id)
    const failed = events().filter((e) => e.event === 'round_approve_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ project_id: 'p1', draft_id: 'old', code: 'interrupted' })
  })

  it('one older than seven days is marked expired', async () => {
    fake.seed(
      'round_drafts',
      'old',
      pendingDraft({ created_at: new Date(NOW.getTime() - 8 * 86400_000).toISOString() })
    )
    seedProject({ round_draft_pending_id: 'old' })
    await run(answering(goodAnswer).client)
    expect(fake.get('round_drafts', 'old')!.state).toBe('expired')
  })

  it('a pointer to a draft that no longer exists is cleared and a new draft is made', async () => {
    seedProject({ round_draft_pending_id: 'gone' })
    const r = await run(answering(goodAnswer).client)
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    expect(project().round_draft_pending_id).toBe(r.body.draft_id)
  })

  it('a stale draft is still marked when the press then answers 429', async () => {
    getLatestBriefDoc.mockResolvedValue({ id: 'b1', data: () => ({ version: 5 }) })
    fake.seed('round_drafts', 'old', pendingDraft())
    seedProject({
      round_draft_pending_id: 'old',
      round_draft_calls_today: { day: pacificDay(NOW), count: 3 },
    })
    const r = await run(answering(goodAnswer).client)
    expect(r.status).toBe(429)
    expect(fake.get('round_drafts', 'old')!.state).toBe('stale')
    expect(project().round_draft_pending_id).toBeNull()
  })
})

describe('draftRound: an unexpected throw', () => {
  it('reads the settled risks before the model call, so a throw there spends nothing', async () => {
    const throwing = prep()
    Object.defineProperty(throwing, 'notes', {
      get() {
        throw new Error('notes unreadable')
      },
    })
    buildPrepForProject.mockResolvedValue(throwing)
    const { client, stream } = answering(goodAnswer)
    await expect(run(client)).rejects.toThrow('notes unreadable')
    expect(stream).not.toHaveBeenCalled()
    expect(project().round_draft_running_until).toBeNull()
  })
  it('clears the running lock and rethrows', async () => {
    buildPrepForProject.mockRejectedValue(new Error('firestore unavailable'))
    await expect(run(answering(goodAnswer).client)).rejects.toThrow('firestore unavailable')
    expect(project().round_draft_running_until).toBeNull()
    expect(fake.all('round_drafts')).toHaveLength(0)
  })
})

// A Firestore error as the SDK throws it: a message and a numeric gRPC code.
const firestoreError = (message: string, code?: number) =>
  Object.assign(new Error(message), code === undefined ? {} : { code })

// Fails the store's transactions. Call 1 is the reservation and runs for real;
// calls 2, 3 and 4 are the store's attempts. `outcomes[i]` is what attempt i+1
// does: an Error to throw before writing, { landed: Error } to write and then
// throw (a commit whose answer was lost), or undefined to run for real.
function failStore(outcomes: Array<Error | { landed: Error } | undefined>) {
  const real = fake.db.runTransaction.bind(fake.db)
  let call = 0
  return vi.spyOn(fake.db, 'runTransaction').mockImplementation(((
    fn: Parameters<typeof real>[0]
  ) => {
    call++
    const outcome = call >= 2 ? outcomes[call - 2] : undefined
    if (outcome instanceof Error) return Promise.reject(outcome)
    if (outcome) {
      return real(fn).then(() => {
        throw outcome.landed
      })
    }
    return real(fn)
  }) as typeof fake.db.runTransaction)
}

describe('draftRound: storing the paid draft', () => {
  it('a store that fails once is retried after the pause and the draft is stored', async () => {
    failStore([firestoreError('14 UNAVAILABLE: first', 14)])
    const r = await run(answering(goodAnswer).client)

    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    const drafts = fake.all('round_drafts')
    expect(drafts).toHaveLength(1)
    expect(project().round_draft_pending_id).toBe(drafts[0].id)
    expect(project().round_draft_running_until).toBeNull()
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(1000)
    expect(events().filter((e) => e.event === 'round_draft_store_retried')).toEqual([
      { event: 'round_draft_store_retried', project_id: 'p1', draft_id: drafts[0].id, attempts: 2 },
    ])
    expect(events().filter((e) => e.event === 'round_draft_created')).toHaveLength(1)
    expect(events().filter((e) => e.event === 'round_draft_store_failed')).toHaveLength(0)
    expect(sendApprovalEmail).toHaveBeenCalledTimes(1)
  })

  it('a first attempt that landed but reported a failure leaves one draft, not two', async () => {
    failStore([{ landed: firestoreError('4 DEADLINE_EXCEEDED: lost answer', 4) }])
    const r = await run(answering(goodAnswer).client)

    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    const drafts = fake.all('round_drafts')
    expect(drafts).toHaveLength(1)
    expect(r.body.draft_id).toBe(drafts[0].id)
    expect(project().round_draft_pending_id).toBe(drafts[0].id)
    // The retry found the draft and wrote nothing, but it still reports itself.
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(events().filter((e) => e.event === 'round_draft_store_retried')).toEqual([
      { event: 'round_draft_store_retried', project_id: 'p1', draft_id: drafts[0].id, attempts: 2 },
    ])
  })

  it('a retry does not put back a draft that an owner dismissed after the first attempt landed', async () => {
    failStore([{ landed: firestoreError('4 DEADLINE_EXCEEDED: lost answer', 4) }])
    // The owner dismisses the draft during the pause before attempt 2.
    sleep.mockImplementationOnce(async () => {
      const { id, ...doc } = fake.all('round_drafts')[0]
      fake.seed('round_drafts', id, { ...doc, state: 'dismissed' })
    })
    await run(answering(goodAnswer).client)

    const drafts = fake.all('round_drafts')
    expect(drafts).toHaveLength(1)
    expect(drafts[0].state).toBe('dismissed')
    expect(events().filter((e) => e.event === 'round_draft_store_retried')).toHaveLength(1)
  })

  it('four failed attempts, with longer pauses each time, log round_draft_store_failed once and rethrow the last error', async () => {
    const spy = failStore([
      firestoreError('14 UNAVAILABLE: first', 14),
      firestoreError('second, with no code'),
      firestoreError('14 UNAVAILABLE: third', 14),
      firestoreError('4 DEADLINE_EXCEEDED: fourth', 4),
    ])
    const { client, stream } = answering(goodAnswer)
    await expect(run(client)).rejects.toThrow('4 DEADLINE_EXCEEDED: fourth')

    // The reservation, then exactly STORE_ATTEMPTS store attempts.
    expect(STORE_ATTEMPTS).toBe(4)
    expect(spy).toHaveBeenCalledTimes(1 + STORE_ATTEMPTS)
    // 1, 5 and 15 seconds: an outage of a few seconds no longer loses the draft.
    expect(STORE_RETRY_PAUSES_MS).toEqual([1000, 5000, 15000])
    expect(sleep.mock.calls).toEqual([[1000], [5000], [15000]])
    const failed = events().filter((e) => e.event === 'round_draft_store_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({
      project_id: 'p1',
      draft_id: expect.any(String),
      attempts: 4,
      error: '4 DEADLINE_EXCEEDED: fourth',
    })
    expect(failed[0].cost_usd).toBeGreaterThan(0)
    expect(Object.keys(failed[0]).sort()).toEqual(
      ['attempts', 'cost_usd', 'draft_id', 'error', 'event', 'project_id'].sort()
    )
    // Today's behaviour after the throw: no draft, the lock cleared, one model call.
    expect(fake.all('round_drafts')).toHaveLength(0)
    expect(project().round_draft_running_until).toBeNull()
    expect(project().round_draft_pending_id ?? null).toBeNull()
    expect(events().filter((e) => e.event === 'round_draft_created')).toHaveLength(0)
    expect(sendApprovalEmail).not.toHaveBeenCalled()
    expect(stream).toHaveBeenCalledTimes(1)
  })

  it('NOT_FOUND is not retried: one attempt, no pause', async () => {
    const spy = failStore([firestoreError('5 NOT_FOUND: no entity to update', 5)])
    await expect(run(answering(goodAnswer).client)).rejects.toThrow('5 NOT_FOUND')

    expect(spy).toHaveBeenCalledTimes(2)
    expect(sleep).not.toHaveBeenCalled()
    const failed = events().filter((e) => e.event === 'round_draft_store_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ project_id: 'p1', attempts: 1 })
  })

  it.each([3, 7, 9])('code %i is not retried either', async (code) => {
    const spy = failStore([firestoreError(`${code} refused`, code)])
    await expect(run(answering(goodAnswer).client)).rejects.toThrow('refused')
    expect(spy).toHaveBeenCalledTimes(2)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('a store that works the first time pauses never and logs no retry', async () => {
    await run(answering(goodAnswer).client)
    expect(sleep).not.toHaveBeenCalled()
    expect(events().filter((e) => e.event === 'round_draft_store_retried')).toHaveLength(0)
  })
})
