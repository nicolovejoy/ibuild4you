import { describe, it, expect, vi, beforeEach } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'

const logAnthropicCall = vi.fn(async () => {})
vi.mock('@/lib/observability/anthropic', () => ({
  logAnthropicCall: (...a: unknown[]) => (logAnthropicCall as (...x: unknown[]) => Promise<void>)(...a),
}))

import {
  CURATOR_MAX_TOKENS,
  CURATOR_MODEL,
  CURATOR_PREAMBLE,
  CURATOR_REWRITE_PREAMBLE,
  SUBMIT_REWRITE_TOOL,
  SUBMIT_ROUND_TOOL,
  buildCuratorSystemPrompt,
  CURATOR_TIMEOUT_MS,
  callCurator,
  curatorUserContent,
  newCuratorClient,
  type CuratorClient,
  type CuratorStreamOptions,
} from '../curator'
import { NEXT_CONVO_DISCUSSION_CLOSING, NEXT_CONVO_PROMPT_BODY } from '@/lib/agent/next-convo-prompt'
import { BRIEF_WARN_CHARS } from '@/lib/agent/brief-size'
import type { MemoryName } from '../types'
import { rewriteSizeBlock } from '../size-prompt'
import { overBudgetBrief } from './fixtures/over-budget'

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

const args = (client: CuratorClient) => ({
  client,
  projectId: 'p1',
  memory: EMPTY,
  userContent: 'the prep text',
})

beforeEach(() => {
  logAnthropicCall.mockClear()
})

describe('the request', () => {
  it('has the model, effort, tool and one user message', async () => {
    const { client, calls } = fakeClient(message({ content: [toolUse({ brief_patch: {} })] }))
    await callCurator(args(client))
    const p = calls[0] as unknown as Record<string, unknown>
    expect(p.model).toBe('claude-opus-5-5')
    expect(p.max_tokens).toBe(32000)
    expect(CURATOR_MAX_TOKENS).toBe(32000)
    expect(p.output_config).toEqual({ effort: 'medium' })
    expect(p.tool_choice).toEqual({ type: 'auto' })
    expect(p.tools).toEqual([SUBMIT_ROUND_TOOL])
    expect('temperature' in p).toBe(false)
    expect(JSON.stringify(p)).not.toContain('cache_control')
    expect(p.messages).toEqual([{ role: 'user', content: 'the prep text' }])
  })
})

describe('the deadline', () => {
  // The client's own `timeout` stops timing once the response headers arrive,
  // which for a stream is almost at once. Only a signal bounds the whole read.
  it('passes an abort signal to the stream call', async () => {
    const { client, options } = fakeClient(message({ content: [toolUse({ brief_patch: {} })] }))
    await callCurator(args(client))
    expect(options[0]?.signal).toBeInstanceOf(AbortSignal)
    expect(options[0]?.signal?.aborted).toBe(false)
  })

  it('ends as a failure when the signal aborts the read', async () => {
    const client: CuratorClient = {
      messages: {
        stream: (_params, opts) => ({
          finalMessage: async () => {
            if (opts?.signal?.aborted) throw new Error('Request was aborted.')
            throw new Error('the signal should already have fired')
          },
        }),
      },
    }
    // A signal already aborted stands in for the 240 s deadline passing.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
    try {
      const r = await callCurator(args(client))
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.usage).toBeNull()
        expect(r.message).toContain('aborted')
      }
      expect(timeout).toHaveBeenCalledWith(CURATOR_TIMEOUT_MS)
    } finally {
      timeout.mockRestore()
    }
  })
})

describe('newCuratorClient', () => {
  it('is built with the 240 s timeout and no retries', () => {
    const client = newCuratorClient() as unknown as { timeout: number; maxRetries: number }
    expect(client.timeout).toBe(240_000)
    expect(client.maxRetries).toBe(0)
  })
})

describe('the system prompt', () => {
  it('starts with the preamble, holds the body and not the discussion closing', () => {
    const s = buildCuratorSystemPrompt(EMPTY)
    expect(s.startsWith(CURATOR_PREAMBLE)).toBe(true)
    expect(s).toContain(NEXT_CONVO_PROMPT_BODY)
    expect(s).not.toContain(NEXT_CONVO_DISCUSSION_CLOSING)
  })

  it('says three empty memory files are empty, not missing', () => {
    const s = buildCuratorSystemPrompt(EMPTY)
    expect(s.split('(empty: nothing recorded yet)')).toHaveLength(4)
    expect(s).toContain('<memory>')
    expect(s).toContain('<about>')
    expect(s).toContain('<voice>')
    expect(s).toContain('<promises>')
  })

  it('renders memory text where there is some', () => {
    const s = buildCuratorSystemPrompt({ ...EMPTY, voice: 'Danny writes short.' })
    expect(s).toContain('<voice>\nDanny writes short.\n</voice>')
    expect(s.split('(empty: nothing recorded yet)')).toHaveLength(3)
  })

  it('is what the request sends as system', async () => {
    const { client, calls } = fakeClient(message({ content: [toolUse({ brief_patch: {} })] }))
    await callCurator(args(client))
    expect(calls[0].system).toBe(buildCuratorSystemPrompt(EMPTY))
  })
})

describe('reading the answer', () => {
  it('takes a submit_round call after a text block', async () => {
    const input = { brief_patch: {}, welcome_message: 'Hi', summary_for_builder: 's' }
    const { client } = fakeClient(
      message({ content: [{ type: 'text', text: 'Here it is.' } as Anthropic.ContentBlock, toolUse(input)] })
    )
    const r = await callCurator(args(client))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.input).toEqual(input)
      expect(r.usage.input_tokens).toBe(1000)
      expect(r.costUsd).toBeGreaterThan(0)
    }
  })

  it('takes the first of two submit_round calls', async () => {
    const { client } = fakeClient(message({ content: [toolUse({ n: 1 }, 'a'), toolUse({ n: 2 }, 'b')] }))
    const r = await callCurator(args(client))
    expect(r.ok && r.input).toEqual({ n: 1 })
  })

  it('fails on text only', async () => {
    const { client } = fakeClient(
      message({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sure.' } as Anthropic.ContentBlock] })
    )
    expect((await callCurator(args(client))).ok).toBe(false)
  })

  it('fails on a tool_use stop whose only tool block has another name', async () => {
    const other = { type: 'tool_use', id: 'x', name: 'other', input: {} } as Anthropic.ContentBlock
    const { client } = fakeClient(message({ content: [other] }))
    expect((await callCurator(args(client))).ok).toBe(false)
  })

  it.each(['max_tokens', 'refusal', 'end_turn', 'pause_turn'] as const)(
    'fails on stop_reason %s even with a tool block',
    async (stop_reason) => {
      const { client } = fakeClient(message({ stop_reason, content: [toolUse({ brief_patch: {} })] }))
      const r = await callCurator(args(client))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.usage).not.toBeNull()
    }
  )

  it('fails with null usage when the stream throws', async () => {
    const { client } = fakeClient(new Error('timeout'))
    const r = await callCurator(args(client))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.usage).toBeNull()
      expect(r.costUsd).toBe(0)
      expect(r.message).toContain('timeout')
    }
    expect(logAnthropicCall).not.toHaveBeenCalled()
  })

  it('fails when finalMessage rejects', async () => {
    const client: CuratorClient = {
      messages: { stream: () => ({ finalMessage: async () => Promise.reject(new Error('aborted')) }) },
    }
    const r = await callCurator(args(client))
    expect(r.ok).toBe(false)
  })
})

describe('logging', () => {
  it('logs one round.curate call on success', async () => {
    const { client } = fakeClient(message({ content: [toolUse({ brief_patch: {} })] }))
    await callCurator(args(client))
    expect(logAnthropicCall).toHaveBeenCalledTimes(1)
    expect(logAnthropicCall).toHaveBeenCalledWith(
      expect.objectContaining({
        project_id: 'p1',
        route: 'round.curate',
        model: 'claude-opus-5-5',
        usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 200 }),
      })
    )
  })

  it('logs when the answer is a failure but a message came back', async () => {
    const { client } = fakeClient(message({ stop_reason: 'max_tokens', content: [] }))
    await callCurator(args(client))
    expect(logAnthropicCall).toHaveBeenCalledTimes(1)
  })

  it('uses the logger it is given, and not the default', async () => {
    const { client } = fakeClient(message({ content: [toolUse({ brief_patch: {} })] }))
    const logCall = vi.fn(async () => {})
    await callCurator({ ...args(client), logCall })
    expect(logCall).toHaveBeenCalledTimes(1)
    expect(logCall).toHaveBeenCalledWith(
      expect.objectContaining({ route: 'round.curate', model: CURATOR_MODEL })
    )
    expect(logAnthropicCall).not.toHaveBeenCalled()
  })
})

describe('the user message', () => {
  it('patch mode returns the prep text itself', () => {
    expect(
      curatorUserContent({ userContent: 'the prep text', brief: overBudgetBrief, mode: 'patch' })
    ).toBe('the prep text')
  })

  it('rewrite mode appends the size block and changes nothing before it', () => {
    expect(
      curatorUserContent({ userContent: 'the prep text', brief: overBudgetBrief, mode: 'rewrite' })
    ).toBe('the prep text\n\n' + rewriteSizeBlock(overBudgetBrief))
  })

  it('neither system prompt holds the block', () => {
    const patch = buildCuratorSystemPrompt(EMPTY, 'patch')
    const rewrite = buildCuratorSystemPrompt(EMPTY, 'rewrite')
    expect(patch).not.toContain('<brief_size>')
    expect(rewrite).not.toContain('<brief_size>')
    const emptyMemory = ['about', 'voice', 'promises']
      .map((name) => `<${name}>\n(empty: nothing recorded yet)\n</${name}>`)
      .join('\n')
    expect(rewrite).toBe(
      `${CURATOR_REWRITE_PREAMBLE}\n\n${NEXT_CONVO_PROMPT_BODY}\n\n<memory>\n${emptyMemory}\n</memory>`
    )
  })
})

describe('SUBMIT_ROUND_TOOL', () => {
  const schema = SUBMIT_ROUND_TOOL.input_schema as {
    properties: Record<string, unknown>
    required: string[]
  }

  it('is named submit_round', () => {
    expect(SUBMIT_ROUND_TOOL.name).toBe('submit_round')
  })

  it('offers neither a whole brief nor the fields code owns', () => {
    for (const k of ['brief', '_prep_stamp', 'identity', 'nudge_message']) {
      expect(schema.properties).not.toHaveProperty(k)
    }
  })

  it('offers the spec properties', () => {
    for (const k of [
      'brief_patch',
      'welcome_message',
      'summary_for_builder',
      'session_mode',
      'seed_questions',
      'builder_directives',
      'context',
      'memory_updates',
      'concerns',
      'removed_items',
    ]) {
      expect(schema.properties).toHaveProperty(k)
    }
  })

  it('offers removed_items: text and reason per item, optional', () => {
    const p = schema.properties.removed_items as {
      type: string
      items: { properties: Record<string, { type: string }>; required: string[] }
    }
    expect(p.type).toBe('array')
    expect(Object.keys(p.items.properties)).toEqual(['text', 'reason'])
    expect(p.items.required).toEqual(['text', 'reason'])
    expect(schema.required).not.toContain('removed_items')
  })

  it('requires brief_patch, welcome_message and summary_for_builder', () => {
    expect(schema.required).toEqual(['brief_patch', 'welcome_message', 'summary_for_builder'])
  })
})

describe('rewrite mode', () => {
  it('patch mode is unchanged', () => {
    expect(CURATOR_PREAMBLE).toContain('this tool takes brief_patch only.')
    expect(buildCuratorSystemPrompt(EMPTY)).toBe(buildCuratorSystemPrompt(EMPTY, 'patch'))
  })

  it('both preambles ask for one short reason per removed item, and the rewrite tool offers the list', () => {
    const sentence =
      'removed_items: for each open risk or queued item this round takes out of the brief, its text as the brief has it and one plain sentence of at most 15 words on what happened to it (reworded, built on a date, merged into another item). The builder reads these; they never go into the brief.'
    expect(CURATOR_PREAMBLE.endsWith(sentence)).toBe(true)
    expect(CURATOR_REWRITE_PREAMBLE.endsWith(sentence)).toBe(true)
    const rewrite = SUBMIT_REWRITE_TOOL.input_schema as { properties: Record<string, unknown> }
    expect(rewrite.properties.removed_items).toEqual(
      (SUBMIT_ROUND_TOOL.input_schema as { properties: Record<string, unknown> }).properties.removed_items
    )
  })

  it('the rewrite preamble asks for the whole brief and names the target', () => {
    expect(CURATOR_REWRITE_PREAMBLE).not.toContain('brief_patch only')
    expect(CURATOR_REWRITE_PREAMBLE).toContain('send the whole brief in `brief`')
    expect(CURATOR_REWRITE_PREAMBLE).toContain(
      `${BRIEF_WARN_CHARS.toLocaleString('en-US')} characters`
    )
    expect(buildCuratorSystemPrompt(EMPTY, 'rewrite').startsWith(CURATOR_REWRITE_PREAMBLE)).toBe(
      true
    )
  })

  it('the rewrite tool is submit_round with brief and no brief_patch', () => {
    const schema = SUBMIT_REWRITE_TOOL.input_schema as {
      properties: Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
      required: string[]
    }
    expect(SUBMIT_REWRITE_TOOL.name).toBe('submit_round')
    expect(schema.properties.brief_patch).toBeUndefined()
    expect(schema.required).toEqual(['brief', 'welcome_message', 'summary_for_builder'])
    expect(schema.properties.brief.required).toEqual([
      'problem',
      'target_users',
      'features',
      'constraints',
      'additional_context',
      'decisions',
      'open_risks',
    ])
    expect(Object.keys(schema.properties.brief.properties)).toEqual([
      'problem',
      'target_users',
      'features',
      'constraints',
      'additional_context',
      'decisions',
      'open_risks',
      'shipped',
      'queued',
    ])
    expect(schema.properties.brief.properties.drop).toBeUndefined()
    // Everything but the brief is the patch tool's own.
    const patchProps = (SUBMIT_ROUND_TOOL.input_schema as { properties: Record<string, unknown> })
      .properties
    for (const key of Object.keys(patchProps).filter((k) => k !== 'brief_patch')) {
      expect(schema.properties[key]).toEqual(patchProps[key])
    }
  })

  it('a rewrite call sends the rewrite tool and prompt', async () => {
    const { client, calls } = fakeClient(message({ content: [toolUse({ brief: {} })] }))
    await callCurator({ ...args(client), mode: 'rewrite' })
    expect(calls[0].tools).toEqual([SUBMIT_REWRITE_TOOL])
    expect(calls[0].system).toBe(buildCuratorSystemPrompt(EMPTY, 'rewrite'))
  })

  it('a call with no mode still sends the patch tool and prompt', async () => {
    const { client, calls } = fakeClient(message({ content: [toolUse({ brief_patch: {} })] }))
    await callCurator(args(client))
    expect(calls[0].tools).toEqual([SUBMIT_ROUND_TOOL])
    expect(calls[0].system).toBe(buildCuratorSystemPrompt(EMPTY, 'patch'))
  })
})
