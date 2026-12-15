// Does a rewrite round land under the budget? Runs the round curator in rewrite
// mode on an invented over-budget brief (lib/rounds/__tests__/fixtures/grown-round.ts,
// about 33,500 characters, two notes to fold) through the real prompt and the
// real check a draft goes through, and writes per run the size reached, whether
// it validated, the stop reason, tokens and cost to a git-ignored file.
//
// It calls the model: about $0.45 a run. It reads and writes no Firestore.
//
//   --runs N     how many runs, one after another, 1 to 5 (default 1)
//   --table T    on (default) or off: off sends the prompt as it was before
//                the <brief_size> block existed
//   --out PATH   where to write; must be inside a .superpowers directory
//                (default .superpowers/eval-round-rewrite.txt)
//   --dry-run    build the prompt and write the report's header; no model call, no key
// Any other argument starting with --, and the --flag=value form, is refused.
//
// Usage (run from the main checkout; vite-node resolves the @/ alias through vitest.config.ts):
//   cd /Users/nico/src/ibuild4you && op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --runs 1
//
// The key. The script reads two variables, in this order:
//   1. EVAL_ANTHROPIC_API_KEY, when set, is used (it is copied over ANTHROPIC_API_KEY).
//   2. Otherwise ANTHROPIC_API_KEY.
// Neither set: it stops before any model call. Through with-prod-env-ro.mjs,
// ANTHROPIC_API_KEY comes from the local env file, which the wrapper lays over the
// environment, so a key passed as ANTHROPIC_API_KEY loses to it. To give a key,
// put EVAL_ANTHROPIC_API_KEY= and its op:// reference in front of op run (op run
// resolves it; it is not in the local env file, so it survives the wrapper):
//   cd /Users/nico/src/ibuild4you && EVAL_ANTHROPIC_API_KEY=op://dev-secrets/ibuild4you-anthropic-eval/password op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --runs 1
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { prepSizeMode } from '@/lib/agent/next-convo-prompt'
import { flagValue, unknownFlag } from '@/lib/ops/args'
import { resolveOutFile } from '@/lib/ops/out-file'
import { newCuratorClient } from '@/lib/rounds/curator'
import {
  headerLines,
  parseRuns,
  parseTable,
  runEvalLoop,
  runLines,
  runRewriteEval,
  summaryLines,
  type RewriteEvalRun,
} from '@/lib/rounds/rewrite-eval'
import { grownRoundInput } from '@/lib/rounds/__tests__/fixtures/grown-round'

const USAGE = `Usage:
  eval-round-rewrite.ts [--runs N] [--table on|off] [--out PATH] [--dry-run]
  --runs is a whole number from 1 to 5 (default 1; each run costs about $0.45)
  --table is on or off (default on)
  --out must be inside a .superpowers directory (default .superpowers/eval-round-rewrite.txt)
  --dry-run makes no model call`

function usage(message?: string): never {
  if (message) console.error(message + '\n')
  console.error(USAGE)
  process.exit(1)
}

// Before anything else: a mistyped flag (--dry-runn) or --table=off would
// otherwise be ignored, and the eval would run, and be paid for, without it.
const badFlag = unknownFlag(process.argv.slice(2), ['runs', 'table', 'out', 'dry-run'])
if (badFlag) usage(badFlag)

// undefined when the flag is absent; a flag with no value is a usage error.
const arg = (name: string) => {
  const result = flagValue(process.argv, name)
  if (!result.ok) usage(result.message)
  return result.value
}

// Parse and check every argument before anything else.
const runsResult = parseRuns(arg('runs'))
if (!runsResult.ok) usage(runsResult.message)
const tableResult = parseTable(arg('table'))
if (!tableResult.ok) usage(tableResult.message)
const outFile = resolveOutFile(arg('out'), 'eval-round-rewrite.txt', process.cwd())
if (!outFile.ok) usage(outFile.message)
const dryRun = process.argv.includes('--dry-run')

const runCount = runsResult.runs
const table = tableResult.table
const outPath = outFile.path

const input = grownRoundInput()
if (prepSizeMode(input.brief) !== 'over_budget') {
  console.error("The eval's brief is not over budget; nothing to rewrite.")
  process.exit(1)
}

const header = headerLines({ input, table, at: new Date().toISOString() })

// The whole report, written again after each run so a killed eval keeps what
// it paid for.
function writeReport(runs: RewriteEvalRun[], stoppedNote: string | null) {
  const lines = [...header, '', ...runs.flatMap(runLines)]
  if (stoppedNote) lines.push(stoppedNote)
  if (runs.length > 0 || stoppedNote) lines.push('')
  lines.push(...summaryLines(runs))
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, lines.join('\n') + '\n')
}

let runs: RewriteEvalRun[] = []

if (!dryRun) {
  // The key's order is in the header: EVAL_ANTHROPIC_API_KEY, then ANTHROPIC_API_KEY.
  if (process.env.EVAL_ANTHROPIC_API_KEY)
    process.env.ANTHROPIC_API_KEY = process.env.EVAL_ANTHROPIC_API_KEY
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error(
      'No key: set EVAL_ANTHROPIC_API_KEY in front of the command (or ANTHROPIC_API_KEY). See the header of scripts/eval-round-rewrite.ts.'
    )
    process.exit(1)
  }

  const client = newCuratorClient()
  const result = await runEvalLoop({
    runCount,
    runOne: (run) => runRewriteEval({ client, input, table, run }),
    onRun: writeReport,
  })
  runs = result.runs
} else {
  writeReport(runs, null)
}

console.log(`Wrote ${outPath} (${summaryLines(runs)[0]})`)
