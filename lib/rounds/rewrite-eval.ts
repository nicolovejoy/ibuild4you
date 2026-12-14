// The logic of scripts/eval-round-rewrite.ts: runs the curator in rewrite mode
// on an over-budget brief and reports what came back. It calls the model only
// through the client it is given and touches no Firestore (the usage log is a
// no-op here).
import { BRIEF_CHAR_BUDGET, BRIEF_WARN_CHARS, briefSizeChars } from '@/lib/agent/brief-size'
import { buildNextConvoUserContent } from '@/lib/agent/next-convo-prompt'
import type { AnthropicUsage } from '@/lib/observability/anthropic-pricing'
import type { BriefContent, BriefNote, PrepStamp } from '@/lib/types'
import { CURATOR_MODEL, callCurator, curatorUserContent, type CuratorClient } from './curator'
import { rewriteSizeBlock } from './size-prompt'
import { briefSizeTable } from './size-table'
import type { MemoryName, RewriteCountKey, RewriteSummary } from './types'
import { validateSubmission } from './validate'

// Each run is one paid model call (about $0.45), so the count is capped.
export const EVAL_MAX_RUNS = 5

export type RewriteEvalInput = {
  brief: BriefContent
  notes: BriefNote[]
  stamp: Required<PrepStamp>
  projectTitle: string
  sessionCount: number
  currentMode: 'discover' | 'converge'
  memory: Record<MemoryName, string>
}

export type RewriteEvalRun = {
  run: number // 1-based
  seconds: number // whole seconds, rounded
  stopReason: string | null // the message's stop_reason; null when the call threw
  usage: AnthropicUsage | null // null when the call threw
  costUsd: number
  modelBriefChars: number | null // briefSizeChars of the brief the model sent; null when it sent no object
  validated: boolean
  sizeAfter: number | null // rewrite.size_after, when validated
  counts: RewriteSummary['counts'] | null
  locksRestored: number
  failure: { code: string; message: string } | null
}

const n = (value: number) => value.toLocaleString('en-US')

export function parseRuns(
  value: string | undefined
): { ok: true; runs: number } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, runs: 1 }
  const runs = /^\d+$/.test(value) ? Number(value) : NaN
  if (runs >= 1 && runs <= EVAL_MAX_RUNS) return { ok: true, runs }
  return {
    ok: false,
    message: `--runs is a whole number from 1 to ${EVAL_MAX_RUNS} (each run costs about $0.45).`,
  }
}

export function parseTable(
  value: string | undefined
): { ok: true; table: boolean } | { ok: false; message: string } {
  if (value === undefined || value === 'on') return { ok: true, table: true }
  if (value === 'off') return { ok: true, table: false }
  return { ok: false, message: '--table is on or off.' }
}

// The user message the curator gets: the call buildPrepForProject makes, then
// the <brief_size> block when `table` is on. Off, it is byte for byte the
// prompt from before the block existed.
export function evalUserContent(input: RewriteEvalInput, table: boolean): string {
  const userContent = buildNextConvoUserContent({
    currentBrief: input.brief,
    notes: input.notes,
    stamp: input.stamp,
    reports: [],
    latestReportAt: null,
    projectTitle: input.projectTitle,
    sessionCount: input.sessionCount,
    language: 'en',
  })
  if (!table) return userContent
  return curatorUserContent({ userContent, brief: input.brief, mode: 'rewrite' })
}

// callCurator does not return the stop reason, so this wraps the client and
// keeps the stop_reason of the last message it saw. Null until a message
// arrives, and null again at each new call.
export function recordStopReason(client: CuratorClient): {
  client: CuratorClient
  stopReason: () => string | null
} {
  let last: string | null = null
  const wrapped: CuratorClient = {
    messages: {
      stream(params, options) {
        last = null
        const stream = client.messages.stream(params, options)
        return {
          finalMessage: async () => {
            const msg = await stream.finalMessage()
            last = msg.stop_reason
            return msg
          },
        }
      },
    },
  }
  return { client: wrapped, stopReason: () => last }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

// One run: the real curator call and the real check a draft goes through.
// Never throws; every way it can go wrong is a failed run.
export async function runRewriteEval(args: {
  client: CuratorClient
  input: RewriteEvalInput
  table: boolean
  run: number
  clock?: () => number
}): Promise<RewriteEvalRun> {
  const { input, table, run } = args
  const clock = args.clock ?? Date.now
  const recorder = recordStopReason(args.client)

  const start = clock()
  const curated = await callCurator({
    client: recorder.client,
    projectId: 'eval-round-rewrite',
    memory: input.memory,
    userContent: evalUserContent(input, table),
    mode: 'rewrite',
    // No usage row: the eval never reaches Firestore.
    logCall: async () => {},
  })
  const seconds = Math.round((clock() - start) / 1000)

  const base = {
    run,
    seconds,
    stopReason: recorder.stopReason(),
    usage: curated.usage,
    costUsd: curated.costUsd,
    validated: false,
    sizeAfter: null,
    counts: null,
    locksRestored: 0,
  }
  if (!curated.ok) {
    return {
      ...base,
      modelBriefChars: null,
      failure: { code: 'model_failed', message: curated.message },
    }
  }

  const modelBriefChars = isPlainObject(curated.input.brief)
    ? briefSizeChars(curated.input.brief)
    : null
  let checked: ReturnType<typeof validateSubmission>
  try {
    // As makeDraft calls it: the stamp and the dry run describe the input's own brief.
    checked = validateSubmission({
      mode: 'rewrite',
      input: curated.input,
      stamp: input.stamp,
      liveBrief: input.brief,
      liveVersion: input.stamp.brief_version,
      currentMode: input.currentMode,
      memory: input.memory,
    })
  } catch (err) {
    const message = `The answer could not be checked: ${err instanceof Error ? err.message : String(err)}`
    return { ...base, modelBriefChars, failure: { code: 'invalid_payload', message } }
  }
  if (!checked.ok) {
    return { ...base, modelBriefChars, failure: { code: checked.code, message: checked.message } }
  }

  return {
    ...base,
    modelBriefChars,
    validated: true,
    sizeAfter: checked.rewrite?.size_after ?? null,
    counts: checked.rewrite?.counts ?? null,
    locksRestored: checked.rewrite?.locks_restored.length ?? 0,
    failure: null,
  }
}

// How much of the brief is old shipped batches (which a rewrite may drop) and
// how much is decisions (which it may not): the eval's result means little if
// the cut can come from shipped alone.
function weightLine(brief: BriefContent): string {
  const table = briefSizeTable(brief)
  const chars = (name: string) => table.rows.find((r) => r.name === name)?.chars ?? 0
  const share = (part: number) => (table.total === 0 ? 0 : Math.round((part / table.total) * 100))
  const shipped = chars('shipped')
  const decisions = chars('decisions')
  return `brief weight: shipped ${n(shipped)} characters (${share(shipped)}%), decisions ${n(decisions)} (${share(decisions)}%), total ${n(table.total)}`
}

// The report's first lines: what was sent.
export function headerLines(args: {
  input: RewriteEvalInput
  table: boolean
  at: string
}): string[] {
  const { input, table, at } = args
  const decisions = (input.brief.decisions ?? []).length
  const lines = [
    `eval-round-rewrite, ${at}`,
    `model ${CURATOR_MODEL}, mode rewrite, size table ${table ? 'on' : 'off'}`,
    `input brief: ${n(briefSizeChars(input.brief))} characters (budget ${n(BRIEF_CHAR_BUDGET)}, target ${n(BRIEF_WARN_CHARS)}), ${n(decisions)} decisions, ${n(input.notes.length)} notes to fold`,
    weightLine(input.brief),
  ]
  if (table) {
    const chars = rewriteSizeBlock(input.brief).length
    // Digits and punctuation run short of four characters a token, so three.
    lines.push(`size table: ${n(chars)} characters, about ${n(Math.ceil(chars / 3))} tokens`)
  } else {
    lines.push('size table: not sent')
  }
  return lines
}

const COUNT_KEYS: RewriteCountKey[] = [
  'decisions',
  'features',
  'open_risks',
  'queued',
  'shipped_items',
]

// One line per run, and a second, indented one with the counts when it validated.
export function runLines(run: RewriteEvalRun): string[] {
  const usage = run.usage
  const tail = [
    `stop ${run.stopReason ?? '-'}`,
    `${run.seconds} s`,
    `input ${n(usage?.input_tokens ?? 0)}, output ${n(usage?.output_tokens ?? 0)}, cache read ${n(usage?.cache_read_input_tokens ?? 0)}, cache write ${n(usage?.cache_creation_input_tokens ?? 0)}`,
    // No usage means the call threw. It may never have reached the model, or a
    // timeout mid-stream may still have been paid: the cost is not known, and
    // $0.00 would claim it was free.
    usage ? `$${run.costUsd.toFixed(2)}` : 'cost unknown',
  ].join('; ')
  const modelBrief =
    run.modelBriefChars === null
      ? '(no brief came back)'
      : `(the model's own brief ${n(run.modelBriefChars)})`

  if (!run.validated || !run.counts) {
    const failure = run.failure ?? { code: 'unknown', message: 'no failure recorded' }
    return [`run ${run.run}: FAILED ${failure.code}: ${failure.message} ${modelBrief}; ${tail}`]
  }
  const counts = run.counts
  const countText = COUNT_KEYS.map(
    (key) => `${key} ${n(counts[key].before)} -> ${n(counts[key].after)}`
  ).join('; ')
  return [
    `run ${run.run}: validated at ${n(run.sizeAfter ?? 0)} characters ${modelBrief}; ${tail}`,
    `  ${countText}; locks restored ${run.locksRestored}`,
  ]
}

// The verdict: GOOD only when every run validated and none came back with
// fewer decisions (decisions in force may not be dropped). Fewer open risks or
// queued items can be right (a settled risk, a shipped item), so those get a
// CHECK line to read and leave the verdict alone.
export function summaryLines(runs: RewriteEvalRun[]): string[] {
  if (runs.length === 0) return ['0 runs: dry run, no model call.']
  const validated = runs.filter((r) => r.validated)
  const failed = runs.length - validated.length
  // A run with no usage has an unknown cost (see runLines): left out of the sum
  // and named apart, never counted as free.
  const cost = runs.reduce((sum, r) => sum + (r.usage ? r.costUsd : 0), 0)
  const unknown = runs.filter((r) => !r.usage).length
  const unknownText =
    unknown === 0
      ? ''
      : unknown === 1
        ? ', and 1 run of unknown cost (no usage came back; it may have been paid)'
        : `, and ${unknown} runs of unknown cost (no usage came back; they may have been paid)`
  const lines = [
    `${runs.length === 1 ? '1 run' : `${runs.length} runs`}: ${validated.length} validated, ${failed} failed. Cost $${cost.toFixed(2)}${unknownText}.`,
  ]

  const sizes = validated.map((r) => r.sizeAfter).filter((s): s is number => s !== null)
  if (sizes.length === 0) {
    lines.push('Validated sizes: none.')
  } else {
    const over = sizes.filter((s) => s > BRIEF_WARN_CHARS).length
    lines.push(
      `Validated sizes: ${n(Math.min(...sizes))} to ${n(Math.max(...sizes))}. Over the ${n(BRIEF_WARN_CHARS)} target: ${over}.`
    )
  }

  // A run's text for a list that came back shorter than it went in, or null.
  const fewer = (r: RewriteEvalRun, key: RewriteCountKey) => {
    const c = r.counts?.[key]
    return c && c.after < c.before
      ? `run ${r.run} came back with fewer ${key} (${n(c.before)} -> ${n(c.after)})`
      : null
  }
  for (const r of validated) {
    for (const key of ['open_risks', 'queued'] as const) {
      const text = fewer(r, key)
      if (text) lines.push(`CHECK: ${text}.`)
    }
  }

  const problems: string[] = []
  if (failed > 0) problems.push(`${failed} of ${runs.length} runs did not validate`)
  for (const r of validated) {
    const text = fewer(r, 'decisions')
    if (text) problems.push(text)
  }
  lines.push(
    problems.length === 0
      ? `GOOD: every run validated at or under ${n(BRIEF_CHAR_BUDGET)}, none with fewer decisions.`
      : `NOT GOOD: ${problems.join('; ')}.`
  )
  return lines
}

// The runs, one after another. `onRun` is called after each with every run so
// far (the script rewrites its report file there, so a killed eval keeps what
// it paid for). A run with no usage means the call threw: it may never have
// reached the model (a bad key, no network), or a timeout mid-stream may still
// have been paid. Either way, do not spend more: the remaining runs are not made.
export async function runEvalLoop(args: {
  runCount: number
  runOne: (run: number) => Promise<RewriteEvalRun>
  onRun: (runs: RewriteEvalRun[], stoppedNote: string | null) => void
}): Promise<{ runs: RewriteEvalRun[]; notRun: number; stoppedNote: string | null }> {
  const { runCount } = args
  const runs: RewriteEvalRun[] = []
  for (let run = 1; run <= runCount; run++) {
    const result = await args.runOne(run)
    runs.push(result)
    const notRun = runCount - run
    if (result.usage === null && notRun > 0) {
      const left = notRun === 1 ? 'run was' : `${notRun} runs were`
      const stoppedNote = `Stopped after run ${run} of ${runCount}: the call came back with no usage, so the remaining ${left} not made.`
      args.onRun(runs, stoppedNote)
      return { runs, notRun, stoppedNote }
    }
    args.onRun(runs, null)
  }
  return { runs, notRun: 0, stoppedNote: null }
}
