import { describe, it, expect, vi, beforeEach } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'

const logAnthropicCall = vi.fn(async () => {})
vi.mock('@/lib/observability/anthropic', () => ({
  logAnthropicCall: (...a: unknown[]) =>
    (logAnthropicCall as (...x: unknown[]) => Promise<void>)(...a),
}))

import {
  CURATOR_MODEL,
  SUBMIT_REWRITE_TOOL,
  buildCuratorSystemPrompt,
  type CuratorClient,
  type CuratorStreamOptions,
} from '../curator'
import {
  evalUserContent,
  headerLines,
  parseRuns,
  parseTable,
  runLines,
  runEvalLoop,
  runRewriteEval,
  summaryLines,
  type RewriteEvalInput,
  type RewriteEvalRun,
} from '../rewrite-eval'
import { buildNextConvoUserContent } from '@/lib/agent/next-convo-prompt'
import { briefSizeChars } from '@/lib/agent/brief-size'
import { calculateCostUsd } from '@/lib/observability/anthropic-pricing'
import type { MemoryName } from '../types'
import { rewriteSizeBlock } from '../size-prompt'
import { briefSizeTable } from '../size-table'
import { overBudgetBrief, rewrittenBrief } from './fixtures/over-budget'

const EMPTY: Record<MemoryName, string> = { about: '', voice: '', promises: '' }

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

function toolUse(input: Record<string, unknown>, id = 'tu_1'): Anthropic.ContentBlock {
  return { type: 'tool_use', id, name: 'submit_round', input } as Anthropic.ContentBlock
}

function fakeClient(result: Anthropic.Message | Error): {
  client: CuratorClient
  calls: Anthropic.MessageStreamParams[]
  options: (CuratorStreamOptions | undefined)[]
} {
  const calls: Anthropic.MessageStreamParams[] = []
  const options: (CuratorStreamOptions | undefined)[] = []
  const client: CuratorClient = {
    messages: {
      stream(params, opts) {
        calls.push(params)
        options.push(opts)
        if (result instanceof Error) throw result
        return { finalMessage: async () => result }
      },
    },
  }
  return { client, calls, options }
}

const input: RewriteEvalInput = {
  brief: overBudgetBrief,
  notes: [],
  stamp: { brief_version: 4, note_ids: [], report_ids: [] },
  projectTitle: 'Shapes game',
  sessionCount: 2,
  currentMode: 'discover',
  memory: EMPTY,
}

const goodAnswer = {
  brief: rewrittenBrief,
  welcome_message: 'Hi.',
  summary_for_builder: 'Trimmed.',
}

const run = (client: CuratorClient) => runRewriteEval({ client, input, table: true, run: 1 })

beforeEach(() => {
  logAnthropicCall.mockClear()
})

describe('parseRuns', () => {
  const message = '--runs is a whole number from 1 to 5 (each run costs about $0.45).'

  it('defaults to one run and takes 1 to 5', () => {
    expect(parseRuns(undefined)).toEqual({ ok: true, runs: 1 })
    expect(parseRuns('5')).toEqual({ ok: true, runs: 5 })
  })

  it('refuses anything else', () => {
    for (const value of ['0', '6', '2.5', 'abc', '']) {
      expect(parseRuns(value)).toEqual({ ok: false, message })
    }
  })
})

describe('parseTable', () => {
  it('is on by default and takes on or off', () => {
    expect(parseTable(undefined)).toEqual({ ok: true, table: true })
    expect(parseTable('on')).toEqual({ ok: true, table: true })
    expect(parseTable('off')).toEqual({ ok: true, table: false })
  })

  it('refuses anything else', () => {
    expect(parseTable('maybe')).toEqual({ ok: false, message: '--table is on or off.' })
  })
})

describe('evalUserContent', () => {
  it("the user content with the table off is the prep's own text", () => {
    const prep = buildNextConvoUserContent({
      currentBrief: overBudgetBrief,
      notes: [],
      stamp: input.stamp,
      reports: [],
      latestReportAt: null,
      projectTitle: 'Shapes game',
      sessionCount: 2,
      language: 'en',
    })
    expect(evalUserContent(input, false)).toBe(prep)
    expect(evalUserContent(input, true)).toBe(prep + '\n\n' + rewriteSizeBlock(overBudgetBrief))
  })
})

describe('runRewriteEval', () => {
  it('sends the rewrite prompt and tool, and the content for the table setting', async () => {
    const { client, calls } = fakeClient(message({ content: [toolUse(goodAnswer)] }))
    await run(client)
    expect(calls[0].tools).toEqual([SUBMIT_REWRITE_TOOL])
    expect(calls[0].system).toBe(buildCuratorSystemPrompt(EMPTY, 'rewrite'))
    expect(calls[0].messages[0].content).toBe(evalUserContent(input, true))
  })

  it('a rewrite under budget validates', async () => {
    const { client } = fakeClient(message({ content: [toolUse(goodAnswer)] }))
    const result = await run(client)
    expect(result.validated).toBe(true)
    expect(result.failure).toBeNull()
    expect(result.stopReason).toBe('tool_use')
    expect(result.modelBriefChars).toBe(briefSizeChars(rewrittenBrief))
    // The locked Payment decision is put back, so the saved brief is larger.
    expect(result.sizeAfter).not.toBeNull()
    expect(result.sizeAfter!).toBeLessThanOrEqual(20000)
    expect(result.sizeAfter!).toBeGreaterThan(result.modelBriefChars!)
    expect(result.locksRestored).toBe(1)
    expect(result.counts!.decisions).toEqual({ before: 3, after: 2 })
    expect(result.usage!.input_tokens).toBe(1000)
    expect(result.costUsd).toBe(calculateCostUsd(CURATOR_MODEL, result.usage!))
    expect(result.run).toBe(1)
  })

  it('a rewrite still over budget is a failed run, with its size', async () => {
    const answer = { ...goodAnswer, brief: overBudgetBrief }
    const { client } = fakeClient(message({ content: [toolUse(answer)] }))
    const result = await run(client)
    expect(result.validated).toBe(false)
    expect(result.failure!.code).toBe('rewrite_over_budget')
    expect(result.sizeAfter).toBeNull()
    expect(result.counts).toBeNull()
    expect(result.modelBriefChars).toBe(briefSizeChars(overBudgetBrief))
  })

  it('a max_tokens stop is a failed run', async () => {
    const { client } = fakeClient(message({ stop_reason: 'max_tokens', content: [] }))
    const result = await run(client)
    expect(result.validated).toBe(false)
    expect(result.failure).toEqual({
      code: 'model_failed',
      message: 'model stopped with max_tokens',
    })
    expect(result.stopReason).toBe('max_tokens')
    expect(result.modelBriefChars).toBeNull()
    expect(result.usage).not.toBeNull()
  })

  it('a call that throws is a failed run with no usage', async () => {
    const { client } = fakeClient(new Error('401'))
    const result = await run(client)
    expect(result.usage).toBeNull()
    expect(result.stopReason).toBeNull()
    expect(result.costUsd).toBe(0)
    expect(result.failure!.code).toBe('model_failed')
    expect(result.validated).toBe(false)
  })

  it('an answer with no welcome fails as it would in a draft', async () => {
    const answer = { brief: rewrittenBrief, summary_for_builder: 'Trimmed.' }
    const { client } = fakeClient(message({ content: [toolUse(answer)] }))
    const result = await run(client)
    expect(result.failure!.code).toBe('no_welcome')
  })

  it('never writes a usage row', async () => {
    const { client } = fakeClient(message({ content: [toolUse(goodAnswer)] }))
    await run(client)
    expect(logAnthropicCall).not.toHaveBeenCalled()
  })

  it('takes the seconds from the clock', async () => {
    const { client } = fakeClient(message({ content: [toolUse(goodAnswer)] }))
    const times = [1_000, 138_400]
    const result = await runRewriteEval({
      client,
      input,
      table: true,
      run: 2,
      clock: () => times.shift()!,
    })
    expect(result.seconds).toBe(137)
    expect(result.run).toBe(2)
  })
})

const n = (value: number) => value.toLocaleString('en-US')

describe('headerLines', () => {
  const at = '2026-12-13T20:00:00.000Z'
  const size = briefSizeChars(overBudgetBrief)
  // How much of the invented brief is old shipped batches, which a rewrite may drop.
  const sizes = briefSizeTable(overBudgetBrief)
  const chars = (name: string) => sizes.rows.find((r) => r.name === name)!.chars
  const pct = (part: number) => Math.round((part / sizes.total) * 100)
  const weight = `brief weight: shipped ${n(chars('shipped'))} characters (${pct(chars('shipped'))}%), decisions ${n(chars('decisions'))} (${pct(chars('decisions'))}%), total ${n(sizes.total)}`

  it('with the table on', () => {
    const table = rewriteSizeBlock(overBudgetBrief).length
    expect(headerLines({ input, table: true, at })).toEqual([
      `eval-round-rewrite, ${at}`,
      'model claude-opus-5-5, mode rewrite, size table on',
      `input brief: ${n(size)} characters (budget 20,000, target 16,000), 3 decisions, 0 notes to fold`,
      weight,
      `size table: ${n(table)} characters, about ${n(Math.ceil(table / 3))} tokens`,
    ])
  })

  it('with the table off', () => {
    expect(headerLines({ input, table: false, at })).toEqual([
      `eval-round-rewrite, ${at}`,
      'model claude-opus-5-5, mode rewrite, size table off',
      `input brief: ${n(size)} characters (budget 20,000, target 16,000), 3 decisions, 0 notes to fold`,
      weight,
      'size table: not sent',
    ])
  })
})

const usage = (output: number) => ({
  input_tokens: 24_002,
  output_tokens: output,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
})

const validatedRun: RewriteEvalRun = {
  run: 1,
  seconds: 137,
  stopReason: 'tool_use',
  usage: usage(16_888),
  costUsd: 0.43,
  modelBriefChars: 15_912,
  validated: true,
  sizeAfter: 15_950,
  counts: {
    decisions: { before: 3, after: 3 },
    features: { before: 220, after: 170 },
    open_risks: { before: 1, after: 1 },
    queued: { before: 1, after: 1 },
    shipped_items: { before: 4, after: 4 },
  },
  locksRestored: 1,
  failure: null,
}

const overBudgetRun: RewriteEvalRun = {
  run: 2,
  seconds: 140,
  stopReason: 'tool_use',
  usage: usage(17_000),
  costUsd: 0.44,
  modelBriefChars: 20_003,
  validated: false,
  sizeAfter: null,
  counts: null,
  locksRestored: 0,
  failure: {
    code: 'rewrite_over_budget',
    message: 'The rewrite is 20,003 characters, over the budget of 20,000.',
  },
}

const maxTokensRun: RewriteEvalRun = {
  run: 3,
  seconds: 240,
  stopReason: 'max_tokens',
  usage: usage(32_000),
  costUsd: 0.74,
  modelBriefChars: null,
  validated: false,
  sizeAfter: null,
  counts: null,
  locksRestored: 0,
  failure: { code: 'model_failed', message: 'model stopped with max_tokens' },
}

describe('runLines', () => {
  it('a validated run', () => {
    expect(runLines(validatedRun)).toEqual([
      "run 1: validated at 15,950 characters (the model's own brief 15,912); stop tool_use; 137 s; input 24,002, output 16,888, cache read 0, cache write 0; $0.43",
      '  decisions 3 -> 3; features 220 -> 170; open_risks 1 -> 1; queued 1 -> 1; shipped_items 4 -> 4; locks restored 1',
    ])
  })

  it('a run over budget', () => {
    expect(runLines(overBudgetRun)).toEqual([
      "run 2: FAILED rewrite_over_budget: The rewrite is 20,003 characters, over the budget of 20,000. (the model's own brief 20,003); stop tool_use; 140 s; input 24,002, output 17,000, cache read 0, cache write 0; $0.44",
    ])
  })

  it('a run that stopped with max_tokens', () => {
    expect(runLines(maxTokensRun)).toEqual([
      'run 3: FAILED model_failed: model stopped with max_tokens (no brief came back); stop max_tokens; 240 s; input 24,002, output 32,000, cache read 0, cache write 0; $0.74',
    ])
  })

  it('a call that threw', () => {
    const threw: RewriteEvalRun = {
      ...maxTokensRun,
      run: 4,
      seconds: 1,
      stopReason: null,
      usage: null,
      costUsd: 0,
      failure: { code: 'model_failed', message: 'model call failed: 401' },
    }
    expect(runLines(threw)).toEqual([
      'run 4: FAILED model_failed: model call failed: 401 (no brief came back); stop -; 1 s; input 0, output 0, cache read 0, cache write 0; cost unknown',
    ])
  })
})

describe('summaryLines', () => {
  it('some runs failed', () => {
    expect(summaryLines([validatedRun, overBudgetRun, maxTokensRun])).toEqual([
      '3 runs: 1 validated, 2 failed. Cost $1.61.',
      'Validated sizes: 15,950 to 15,950. Over the 16,000 target: 0.',
      'NOT GOOD: 2 of 3 runs did not validate.',
    ])
  })

  it('every run validated', () => {
    const second = { ...validatedRun, run: 2, sizeAfter: 16_400, costUsd: 0.45 }
    expect(summaryLines([validatedRun, second])).toEqual([
      '2 runs: 2 validated, 0 failed. Cost $0.88.',
      'Validated sizes: 15,950 to 16,400. Over the 16,000 target: 1.',
      'GOOD: every run validated at or under 20,000, none with fewer decisions.',
    ])
  })

  it('one run is "1 run"', () => {
    expect(summaryLines([validatedRun])[0]).toBe('1 run: 1 validated, 0 failed. Cost $0.43.')
  })

  // Decisions in force may not be dropped: a rewrite that lands by losing
  // some is not good, whatever its size.
  it('a validated run with fewer decisions is not good', () => {
    const lost = {
      ...validatedRun,
      run: 2,
      counts: { ...validatedRun.counts!, decisions: { before: 65, after: 40 } },
    }
    expect(summaryLines([validatedRun, lost])).toEqual([
      '2 runs: 2 validated, 0 failed. Cost $0.86.',
      'Validated sizes: 15,950 to 15,950. Over the 16,000 target: 0.',
      'NOT GOOD: run 2 came back with fewer decisions (65 -> 40).',
    ])
  })

  it('names both the failed runs and the runs with fewer decisions', () => {
    const lost = {
      ...validatedRun,
      counts: { ...validatedRun.counts!, decisions: { before: 65, after: 40 } },
    }
    expect(summaryLines([lost, overBudgetRun]).at(-1)).toBe(
      'NOT GOOD: 1 of 2 runs did not validate; run 1 came back with fewer decisions (65 -> 40).'
    )
  })

  // Open risks and queued items can leave for good reasons (a settled risk, a
  // shipped item): a line to read, not a failed verdict.
  it('fewer open risks or queued items is a CHECK line, and the verdict stays', () => {
    const fewer = {
      ...validatedRun,
      counts: {
        ...validatedRun.counts!,
        open_risks: { before: 5, after: 3 },
        queued: { before: 4, after: 2 },
      },
    }
    expect(summaryLines([fewer])).toEqual([
      '1 run: 1 validated, 0 failed. Cost $0.43.',
      'Validated sizes: 15,950 to 15,950. Over the 16,000 target: 0.',
      'CHECK: run 1 came back with fewer open_risks (5 -> 3).',
      'CHECK: run 1 came back with fewer queued (4 -> 2).',
      'GOOD: every run validated at or under 20,000, none with fewer decisions.',
    ])
  })

  it('no run validated', () => {
    expect(summaryLines([overBudgetRun, maxTokensRun])).toEqual([
      '2 runs: 0 validated, 2 failed. Cost $1.18.',
      'Validated sizes: none.',
      'NOT GOOD: 2 of 2 runs did not validate.',
    ])
  })

  it('a dry run', () => {
    expect(summaryLines([])).toEqual(['0 runs: dry run, no model call.'])
  })

  // A call that threw has no usage, and a timeout mid-stream may still have
  // been paid: such a run is never counted as free.
  it('a run with no usage is an unknown cost, not a free one', () => {
    const threw: RewriteEvalRun = {
      ...maxTokensRun,
      run: 2,
      stopReason: null,
      usage: null,
      costUsd: 0,
      failure: { code: 'model_failed', message: 'model call failed: timeout' },
    }
    expect(summaryLines([validatedRun, threw])).toEqual([
      '2 runs: 1 validated, 1 failed. Cost $0.43, and 1 run of unknown cost (no usage came back; it may have been paid).',
      'Validated sizes: 15,950 to 15,950. Over the 16,000 target: 0.',
      'NOT GOOD: 1 of 2 runs did not validate.',
    ])
  })

  it('two runs with no usage', () => {
    const threw = (run: number): RewriteEvalRun => ({
      ...maxTokensRun,
      run,
      stopReason: null,
      usage: null,
      costUsd: 0,
      failure: { code: 'model_failed', message: 'model call failed: timeout' },
    })
    expect(summaryLines([threw(1), threw(2)])[0]).toBe(
      '2 runs: 0 validated, 2 failed. Cost $0.00, and 2 runs of unknown cost (no usage came back; they may have been paid).'
    )
  })
})

describe('runEvalLoop', () => {
  const threw = (run: number): RewriteEvalRun => ({
    ...maxTokensRun,
    run,
    stopReason: null,
    usage: null,
    costUsd: 0,
    failure: { code: 'model_failed', message: 'model call failed: 401' },
  })

  it('runs exactly N, calling back after each run', async () => {
    const made: number[] = []
    const seen: number[] = []
    const result = await runEvalLoop({
      runCount: 3,
      runOne: async (run) => {
        made.push(run)
        return { ...validatedRun, run }
      },
      onRun: (runs, stoppedNote) => {
        seen.push(runs.length)
        expect(stoppedNote).toBeNull()
      },
    })
    expect(made).toEqual([1, 2, 3])
    expect(seen).toEqual([1, 2, 3])
    expect(result.runs.map((r) => r.run)).toEqual([1, 2, 3])
    expect(result.notRun).toBe(0)
    expect(result.stoppedNote).toBeNull()
  })

  it('stops after a run with no usage and says how many were not run', async () => {
    const made: number[] = []
    const notes: (string | null)[] = []
    const result = await runEvalLoop({
      runCount: 4,
      runOne: async (run) => {
        made.push(run)
        return run === 2 ? threw(run) : { ...validatedRun, run }
      },
      onRun: (_runs, stoppedNote) => notes.push(stoppedNote),
    })
    expect(made).toEqual([1, 2])
    expect(result.notRun).toBe(2)
    expect(result.stoppedNote).toBe(
      'Stopped after run 2 of 4: the call came back with no usage, so the remaining 2 runs were not made.'
    )
    // The report written after the stopping run already carries the note.
    expect(notes).toEqual([null, result.stoppedNote])
  })

  it('a last run with no usage stops nothing', async () => {
    const result = await runEvalLoop({
      runCount: 2,
      runOne: async (run) => (run === 2 ? threw(run) : { ...validatedRun, run }),
      onRun: () => {},
    })
    expect(result.runs).toHaveLength(2)
    expect(result.notRun).toBe(0)
    expect(result.stoppedNote).toBeNull()
  })
})
