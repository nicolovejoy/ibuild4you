// The one model call that drafts a round: the "curator" reads the prep (the
// same text a builder pastes into a chat) and answers by calling the
// `submit_round` tool. Nothing here touches Firestore except the usage log.
// Spec: docs/superpowers/specs/2026-12-03-round-draft-approve-design.md, section 4.
import Anthropic from '@anthropic-ai/sdk'
import { NEXT_CONVO_PROMPT_BODY } from '@/lib/agent/next-convo-prompt'
import { BRIEF_WARN_CHARS } from '@/lib/agent/brief-size'
import { logAnthropicCall, type LogAnthropicCallParams } from '@/lib/observability/anthropic'
import { calculateCostUsd, type AnthropicUsage } from '@/lib/observability/anthropic-pricing'
import type { BriefContent } from '@/lib/types'
import { rewriteSizeBlock } from './size-prompt'
import { MEMORY_NAMES, type MemoryName } from './types'

export const CURATOR_MODEL = 'claude-opus-5-5'
// Thinking counts toward max_tokens on this model, so this is well above the
// size of the answer itself.
export const CURATOR_MAX_TOKENS = 32000
// Shorter than the route's 300 s, so a slow call becomes `model_failed` here
// instead of Vercel killing the function with no draft and no log line.
export const CURATOR_TIMEOUT_MS = 240_000

// The preamble's paragraphs. Both modes share all of it but the last sentence
// of the third paragraph: patch mode says the whole brief cannot be sent, and
// rewrite mode says it must be.
const PREAMBLE_INTRO = `You are the comms agent for this project, working without the builder this time. Nobody will discuss this round with you: produce the round now by calling the submit_round tool once. Do not reply in prose.

The <memory> block at the end holds what you knew from past rounds about this maker and project. Treat it as context, never as a reason to change a locked decision.

Where the instructions below mention the builder telling you something in this chat, nothing was said: "live" means in shipped, or in the live list of a build report, only.`

const PREAMBLE_PATCH_SENTENCE = `Where they say to send the whole brief, you cannot: this tool takes brief_patch only.`

// The size target is the warn line, so the rounds after a rewrite have room.
const PREAMBLE_REWRITE_SENTENCE = `The <current_brief> block says the brief is over its size budget, so this round is a whole rewrite: send the whole brief in \`brief\`, every field, and no brief_patch. Fold the notes and the build reports into it as you rewrite. Trim it to at most ${BRIEF_WARN_CHARS.toLocaleString('en-US')} characters of compact JSON, so the rounds after this one have room: merge and drop as the curation guide says, the oldest shipped batches first. Never drop a decision still in force, an open risk that is not settled, or a queued item that has not shipped. Keep the topic text of every decision exactly as the brief has it. Copy each locked decision as it is; the app puts back any lock you change.`

const PREAMBLE_OUTRO = `summary_for_builder: in two to five plain sentences, what the maker asked for that is new this round. concerns: anything you were unsure of. memory_updates: the whole new text of a memory file you want to change, only when something worth carrying forward changed. removed_items: for each open risk or queued item this round takes out of the brief, its text as the brief has it and one plain sentence of at most 15 words on what happened to it (reworded, built on a date, merged into another item). The builder reads these; they never go into the brief.`

export const CURATOR_PREAMBLE = `${PREAMBLE_INTRO} ${PREAMBLE_PATCH_SENTENCE}\n\n${PREAMBLE_OUTRO}`

export const CURATOR_REWRITE_PREAMBLE = `${PREAMBLE_INTRO} ${PREAMBLE_REWRITE_SENTENCE}\n\n${PREAMBLE_OUTRO}`

// `patch`: the answer is a brief patch. `rewrite`: the brief is over its size
// budget and the answer is the whole brief, trimmed.
export type CuratorMode = 'patch' | 'rewrite'

const EMPTY_MEMORY = '(empty: nothing recorded yet)'

// The system prompt: preamble, the prep prompt without its "let's discuss"
// closing, then the memory files. An empty file says so, so the model does not
// read a missing file as an error.
export function buildCuratorSystemPrompt(memory: Record<MemoryName, string>, mode: CuratorMode = 'patch'): string {
  const files = MEMORY_NAMES.map((name) => {
    const text = memory[name].trim()
    return `<${name}>\n${text || EMPTY_MEMORY}\n</${name}>`
  }).join('\n')
  const preamble = mode === 'rewrite' ? CURATOR_REWRITE_PREAMBLE : CURATOR_PREAMBLE
  return `${preamble}\n\n${NEXT_CONVO_PROMPT_BODY}\n\n<memory>\n${files}\n</memory>`
}

// The user message: the prep text, and in rewrite mode the <brief_size> block
// after it. The block is per brief, so it goes here and not in the system
// prompt, which stays the same text for every project and round of a mode.
export function curatorUserContent(args: {
  userContent: string
  brief: BriefContent
  mode: CuratorMode
}): string {
  if (args.mode !== 'rewrite') return args.userContent
  return `${args.userContent}\n\n${rewriteSizeBlock(args.brief)}`
}

// The tool the curator answers with. Property descriptions follow the prep
// schema in lib/agent/next-convo-prompt.ts. This tool does not offer, on
// purpose: a whole `brief` (the over-budget round has its own tool,
// SUBMIT_REWRITE_TOOL), `_prep_stamp` (code adds its own), `identity` and
// `nudge_message` (the invitation is written elsewhere).
// `removed_items` is display text for the builder; validate.ts matches it to the
// app's own list and never copies it into the payload.
export const SUBMIT_ROUND_TOOL: Anthropic.Tool = {
  name: 'submit_round',
  description:
    'Submit this round for the project: what the brief changes by, the welcome message the maker will see, and a short summary for the builder. Call it once.',
  input_schema: {
    type: 'object',
    properties: {
      brief_patch: {
        type: 'object',
        description:
          'What this round changes in the brief. Every key is optional and anything left out stays as it is. {} when the round changed nothing in the brief.',
        properties: {
          problem: {
            type: 'string',
            description: 'Optional. The whole new text of this field, only if this round changed it',
          },
          target_users: {
            type: 'string',
            description: 'Optional. The whole new text of this field, only if this round changed it',
          },
          features: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional. A feature to add',
          },
          constraints: {
            type: 'string',
            description: 'Optional. The whole new text of this field, only if this round changed it',
          },
          additional_context: {
            type: 'string',
            description: 'Optional. The whole new text of this field, only if this round changed it',
          },
          decisions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                topic: {
                  type: 'string',
                  description: 'The exact topic of a decision in the brief, or a new short label',
                },
                decision: { type: 'string', description: 'The decision as it now stands, whole' },
              },
              required: ['topic', 'decision'],
            },
          },
          open_risks: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: {
                  type: 'string',
                  description: 'A new open risk: something unresolved, unclear, or risky',
                },
                owner: { type: 'string', enum: ['maker', 'builder'] },
              },
              required: ['text'],
            },
          },
          shipped: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: { type: 'string', description: 'YYYY-MM-DD' },
                items: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Something built and available to the maker',
                },
              },
              required: ['date', 'items'],
            },
          },
          queued: {
            type: 'array',
            items: { type: 'string' },
            description: 'Something newly planned but not built yet',
          },
          drop: {
            type: 'object',
            properties: {
              decisions: {
                type: 'array',
                items: { type: 'string' },
                description: 'Topic of a decision no longer in force, copied from the brief',
              },
              features: {
                type: 'array',
                items: { type: 'string' },
                description: 'Text of a feature to remove, copied from the brief',
              },
              open_risks: {
                type: 'array',
                items: { type: 'string' },
                description: 'Text of a settled risk, copied from the brief',
              },
              queued: {
                type: 'array',
                items: { type: 'string' },
                description: 'Text of a queued item that shipped, copied from the brief',
              },
            },
          },
        },
      },
      welcome_message: {
        type: 'string',
        description:
          "Posted word for word as the agent's first message when the maker opens the next session, so include any link or step they need. In the maker's language.",
      },
      summary_for_builder: {
        type: 'string',
        description:
          'Two to five plain sentences: what the maker asked for that is new this round. Written for the builder, not the maker.',
      },
      session_mode: {
        type: 'string',
        enum: ['discover', 'converge'],
        description: 'discover (broad exploration) or converge (narrow toward decisions)',
      },
      seed_questions: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Questions the agent should weave into the early part of the next session. Used only in discover mode.',
      },
      builder_directives: {
        type: 'array',
        items: { type: 'string' },
        description:
          "Instructions injected into the agent's system prompt to steer the conversation. Used only in converge mode; ignored in discover mode. Guardrails that must hold in every session belong in context.",
      },
      context: {
        type: 'string',
        description:
          'Optional. Background the agent uses to skip basic discovery questions. Update only if new background surfaced.',
      },
      memory_updates: {
        type: 'array',
        description:
          'Optional. The whole new text of a memory file, only when something worth carrying forward changed.',
        items: {
          type: 'object',
          properties: {
            file: { type: 'string', enum: ['about', 'voice', 'promises'] },
            text: { type: 'string', description: 'The whole new text of the file' },
          },
          required: ['file', 'text'],
        },
      },
      concerns: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional. Anything you were unsure of.',
      },
      removed_items: {
        type: 'array',
        description:
          'Optional. For each open risk or queued item this round takes out of the brief: its text as the brief has it, and one plain sentence of at most 15 words on what happened to it. Shown to the builder only; never part of the brief.',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The open risk or queued item, copied from the brief' },
            reason: {
              type: 'string',
              description:
                'At most 15 words: what happened to it, such as "Reworded as the new risk on chord shapes." or "Built on 12/15."',
            },
          },
          required: ['text', 'reason'],
        },
      },
    },
    required: ['brief_patch', 'welcome_message', 'summary_for_builder'],
  },
}

// The tool for a rewrite round: the same answer as SUBMIT_ROUND_TOOL, but the
// brief comes back whole in `brief`, with no `brief_patch` and no `drop`.
// Everything but the brief is the patch tool's own, and the brief's list
// fields reuse its sub-schemas.
type SchemaObject = {
  properties: Record<string, Record<string, unknown>>
  required: string[]
}
const patchSchema = SUBMIT_ROUND_TOOL.input_schema as unknown as SchemaObject
const patchBrief = patchSchema.properties.brief_patch as unknown as SchemaObject
const WHOLE_TEXT = 'The whole text of this field; an empty string when there is nothing'
const answerOutsideBrief = Object.fromEntries(
  Object.entries(patchSchema.properties).filter(([key]) => key !== 'brief_patch')
)

export const SUBMIT_REWRITE_TOOL: Anthropic.Tool = {
  name: 'submit_round',
  description:
    'Submit this round for the project: the whole brief, rewritten to fit its size budget, the welcome message the maker will see, and a short summary for the builder. Call it once.',
  input_schema: {
    type: 'object',
    properties: {
      brief: {
        type: 'object',
        description:
          'The whole brief as it stands after this round, every field, within the size budget. Nothing left out here is kept.',
        properties: {
          problem: { type: 'string', description: WHOLE_TEXT },
          target_users: { type: 'string', description: WHOLE_TEXT },
          features: {
            ...patchBrief.properties.features,
            description: 'The whole list of features',
          },
          constraints: { type: 'string', description: WHOLE_TEXT },
          additional_context: { type: 'string', description: WHOLE_TEXT },
          decisions: {
            ...patchBrief.properties.decisions,
            description: 'Every decision still in force',
          },
          open_risks: {
            ...patchBrief.properties.open_risks,
            description: 'Every open risk that is not settled',
            items: {
              ...(patchBrief.properties.open_risks.items as object),
              properties: {
                text: {
                  type: 'string',
                  description: 'An open risk: something unresolved, unclear, or risky',
                },
                owner: { type: 'string', enum: ['maker', 'builder'] },
              },
            },
          },
          shipped: {
            ...patchBrief.properties.shipped,
            description: 'The shipped batches that stay in the brief',
          },
          queued: {
            ...patchBrief.properties.queued,
            description: 'Every queued item that has not shipped',
          },
        },
        required: [
          'problem',
          'target_users',
          'features',
          'constraints',
          'additional_context',
          'decisions',
          'open_risks',
        ],
      },
      ...answerOutsideBrief,
    },
    required: ['brief', 'welcome_message', 'summary_for_builder'],
  },
}

// The one request option the call passes (the SDK's own RequestOptions is not
// exported from its public paths).
export type CuratorStreamOptions = { signal?: AbortSignal }

// The part of the SDK client the call uses, so a test can pass a fake.
export type CuratorClient = {
  messages: {
    stream(
      params: Anthropic.MessageStreamParams,
      options?: CuratorStreamOptions
    ): { finalMessage(): Promise<Anthropic.Message> }
  }
}

// One client for the route and the cron. No retries: a retry would double the
// wait, and the daily call cap counts attempts. The `timeout` here only covers
// the wait for the response headers (the SDK clears its timer when `fetch`
// resolves, which for a stream is early), so `callCurator` also passes a
// deadline signal that bounds the whole read.
export function newCuratorClient(): CuratorClient {
  return new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    timeout: CURATOR_TIMEOUT_MS,
    maxRetries: 0,
  })
}

export type CuratorResult =
  | { ok: true; input: Record<string, unknown>; usage: AnthropicUsage; costUsd: number }
  | { ok: false; message: string; usage: AnthropicUsage | null; costUsd: number }

// Makes the call and reads the answer. Never throws. Only a `tool_use` stop
// with a `submit_round` block is a success: any other stop (`max_tokens` may
// have cut the tool's JSON short) is a failure, however complete the block
// looks.
export async function callCurator(args: {
  client: CuratorClient
  projectId: string
  memory: Record<MemoryName, string>
  userContent: string
  mode?: CuratorMode
  // The usage logger; the eval passes a no-op so Firestore is never reached.
  logCall?: (params: LogAnthropicCallParams) => Promise<void>
}): Promise<CuratorResult> {
  const mode = args.mode ?? 'patch'
  const logCall = args.logCall ?? logAnthropicCall
  const start = Date.now()
  let msg: Anthropic.Message
  try {
    const stream = args.client.messages.stream(
      {
        model: CURATOR_MODEL,
        max_tokens: CURATOR_MAX_TOKENS,
        output_config: { effort: 'medium' },
        system: buildCuratorSystemPrompt(args.memory, mode),
        messages: [{ role: 'user', content: args.userContent }],
        tools: [mode === 'rewrite' ? SUBMIT_REWRITE_TOOL : SUBMIT_ROUND_TOOL],
        tool_choice: { type: 'auto' },
      },
      // The deadline for the whole stream; an abort throws like any stream error.
      { signal: AbortSignal.timeout(CURATOR_TIMEOUT_MS) }
    )
    msg = await stream.finalMessage()
  } catch (err) {
    return {
      ok: false,
      message: `model call failed: ${err instanceof Error ? err.message : String(err)}`,
      usage: null,
      costUsd: 0,
    }
  }

  const usage: AnthropicUsage = {
    input_tokens: msg.usage.input_tokens,
    output_tokens: msg.usage.output_tokens,
    cache_read_input_tokens: msg.usage.cache_read_input_tokens ?? 0,
    cache_creation_input_tokens: msg.usage.cache_creation_input_tokens ?? 0,
  }
  const costUsd = calculateCostUsd(CURATOR_MODEL, usage)
  await logCall({
    project_id: args.projectId,
    route: 'round.curate',
    model: CURATOR_MODEL,
    usage,
    duration_ms: Date.now() - start,
  })

  if (msg.stop_reason !== 'tool_use') {
    return { ok: false, message: `model stopped with ${msg.stop_reason ?? 'no stop reason'}`, usage, costUsd }
  }
  const block = msg.content.find((b) => b.type === 'tool_use' && b.name === 'submit_round')
  if (!block || block.type !== 'tool_use') {
    return { ok: false, message: 'model did not call submit_round', usage, costUsd }
  }
  return { ok: true, input: (block.input ?? {}) as Record<string, unknown>, usage, costUsd }
}
