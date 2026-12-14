# Round Read Scripts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two read-only production inspection scripts: one prints a project's latest round drafts and the live brief's size per list (numbers only), the other writes one conversation and its notes to a git-ignored file.

**Architecture:** All logic (sizing, grouping, formatting, conversation lookup, the output-path check) is pure functions under `lib/`, written test-first. Each script is a thin shell: parse arguments, read Firestore with the read-only key, call the pure functions, write one file. Both scripts write their own output file and print one line to stdout.

**Tech Stack:** TypeScript, vitest, `firebase-admin`, `vite-node` (the runner `scripts/curator-memory.ts` already uses for `.ts` scripts that import `@/lib`).

**Spec:** `docs/superpowers/plans/2026-12-13-next-session-proposal.md`, tracks 1 and 6. Data shapes: `docs/data-model.md` (`round_drafts`, `briefs`, `messages`), `lib/rounds/types.ts`, `lib/types/index.ts`.

## Global Constraints

- Work only in the worktree `/Users/nico/src/ibuild4you/.worktrees/round-read-scripts` (branch `round-read-scripts`). Do not push.
- Read-only: neither script calls `.set(`, `.update(`, `.delete(`, `.add(`, `runTransaction` or `batch(`. Neither imports a lib function that writes.
- Never read `.env`, `.env.local` or any other env file, key or credential, and never run `op`. The implementer does not run either script against production; Nico does. Any command text that names an env file is rejected by a hook, so do not put one in a shell command.
- Authentication follows `scripts/curator-memory.ts` exactly: `process.env.FIREBASE_SERVICE_ACCOUNT`, set by `scripts/with-prod-env-ro.mjs`; arguments are parsed and checked before `firebase-admin` is imported.
- The script files are `.ts`, not `.mjs`: they import TypeScript from `@/lib`, and `npx vite-node --config vitest.config.ts` is the existing way to run that.
- Arguments are named flags read with `process.argv.indexOf`, as in `scripts/curator-memory.ts`. Script 1 takes `--slug S`, not a bare positional (under vite-node `process.argv` also holds vite-node's own arguments).
- Script 1 prints names, counts and numbers only, never the brief's words. That covers `error.unmatched`, `rewrite.locks_restored`, `warnings`, `payload`, `preview_lines`, `asked_for`, `curator_notes`, `memory_updates` and `email`: counts at most.
- Script 2's file holds maker words. Nothing from a message or a note goes to stdout or stderr.
- Both scripts write only to a path with a `.superpowers` directory in it (git-ignored by `.gitignore`), and refuse any other `--out`.
- A brief's size is `briefSizeChars` from `lib/agent/brief-size.ts` and the budget is `BRIEF_CHAR_BUDGET` from the same file. Do not re-derive either.
- A conversation's number is its place among the non-archived sessions in `created_at` order, first is 1 (`lib/sessions/start.ts`, `lib/sessions/active.ts`; the Brief tab counts the same way).
- Code style: clear and plain, no clever abstractions, a comment where it is not obvious. No new dependency.
- Every commit message ends with the line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. A brief with no `shipped`, `queued`, `decisions` or `open_risks`: every row still prints, with 0. Test in Task 1.
2. Two shipped batches with one date, and a batch with no usable date: the first two are one row, the other is under `(no date)`. Test in Task 1.
3. A draft stored before a later field existed (no `rewrite`, no `report_ids` in the stamp, no cache token fields): lines print with 0 or are left out, no crash. Test in Task 1.
4. A draft whose error can quote text (`invalid_payload`, `drop_unmatched` with `unmatched`): the message is withheld and only counts appear. Test in Task 1.
5. A conversation number that does not exist, with archived sessions in the list: the lookup answers null and the script says how many conversations there are. Test in Task 3.
6. An `--out` outside `.superpowers`: refused before any read. Test in Task 2.

## What a draft's `error.message` can contain (ruling)

Read from `lib/rounds/draft.ts`, `validate.ts` and `curator.ts`:

- `rewrite_over_budget`, `no_brief`, `no_welcome`, `drop_unmatched`: fixed sentences, with two numbers in the first. Printed whole. The size a failed rewrite reached is here.
- `model_failed`: `model call failed: <SDK error text>`, `model stopped with <stop reason>` or `model did not call submit_round`. No brief words. Printed whole.
- `over_budget` (drafts stored before rewrite rounds): printed whole.
- `invalid_payload`: a validator's sentence, or `The answer could not be checked: <thrown error>`. A JSON or validation error can quote the model's answer, so the message is withheld: the line gives the code and the message's length.
- `error.unmatched` (with `drop_unmatched`) holds the unmatched drop texts, which are brief words: only the count per list is printed.

A draft document has no `mode` field. The mode is derived (Task 1, `draftMode`).

---

### Task 1: Brief size table and draft report lines

**Files:**
- Create: `lib/rounds/size-table.ts`
- Create: `lib/rounds/inspect-report.ts`
- Test: `lib/rounds/__tests__/size-table.test.ts`
- Test: `lib/rounds/__tests__/inspect-report.test.ts`

**Interfaces:**
- Consumes: `briefSizeChars`, `BRIEF_CHAR_BUDGET` (`@/lib/agent/brief-size`), `briefWithoutProvenance` (`@/lib/api/brief-merge`), `pacificDay` (`@/lib/rounds/budget`), `RoundDraft` (`@/lib/rounds/types`).
- Produces:

```ts
// lib/rounds/size-table.ts
export type BriefSizeRow = { name: string; chars: number; count: number | null } // count: entries of a list, null for a text field
export type ShippedBatchSize = { date: string; chars: number; items: number }
export type BriefSizeTable = {
  total: number // briefSizeChars(content)
  budget: number // BRIEF_CHAR_BUDGET
  rows: BriefSizeRow[]
  shipped: ShippedBatchSize[] // one per date, newest first
  other: number // total minus the rows: key names, quotes, commas, braces
}
export function briefSizeTable(content: unknown): BriefSizeTable

// lib/rounds/inspect-report.ts
export type DraftMode = 'rewrite' | 'patch' | 'unknown'
export function draftMode(draft: Partial<RoundDraft>): DraftMode
export function draftReportLines(id: string, draft: Partial<RoundDraft>): string[]
export function sizeTableLines(table: BriefSizeTable): string[]
```

**Rules for `briefSizeTable`:**
- Measure the content after `briefWithoutProvenance`, the same object `briefSizeChars` measures. Content that is not an object reads as `{}`.
- A row's `chars` is `JSON.stringify(value).length` for that top-level field; a field that is absent has `chars` 0.
- Rows come in this fixed order, always all nine: `problem`, `target_users`, `features`, `constraints`, `additional_context`, `decisions`, `open_risks`, `shipped`, `queued`. Any other top-level key follows, in alphabetical order, under its own key name.
- `count` is the array length for `features`, `decisions`, `open_risks`, `shipped` (batches) and `queued` (0 when absent or not an array), and null for the four text fields and for an unknown key that is not an array.
- `shipped`: one entry per date. A batch's `chars` is `JSON.stringify(batch).length` and its `items` is the length of its `items` array (0 when not an array). Batches with the same date are added together. A batch with no string `date` goes under the date `(no date)`. Sorted by date descending, `(no date)` last.
- `other` is `total` minus the sum of the rows' `chars`.

**Rules for `draftMode`:** `rewrite` when `draft.rewrite` is set or `draft.error?.code` is `rewrite_over_budget`. Otherwise parse `draft.payload` when it is a non-empty string: an object with a `brief` key is `rewrite`, with a `brief_patch` key is `patch`. Anything else, an unparsable payload included, is `unknown` (a failed draft stores no payload).

**Rules for `draftReportLines`** (one draft; every number through `toLocaleString('en-US')` except the cost; a missing value prints as `-` for text and 0 for a number):

```
draft <id>
  created   <created_at> (Pacific day <pacificDay>)
  state     <state>   trigger <trigger>   mode <draftMode>
  error     <code>: <message>
  unmatched <list> <n>, <list> <n>
  model     <model>
  usage     input <n>, output <n>, cache read <n>, cache write <n>
  cost      $<cost_usd to 2 decimals>
  stamp     brief version <n>, notes <n>, reports <n>
  rewrite   size <size_before> -> <size_after>; decisions <b> -> <a>; features <b> -> <a>; open_risks <b> -> <a>; queued <b> -> <a>; shipped_items <b> -> <a>; locks restored <n>
  warnings  <n>
```

- The `error` line only when `error` is set. For `invalid_payload` it reads `  error     invalid_payload: (message withheld, <n> characters; it can quote the answer)`.
- The `unmatched` line only when `error.unmatched` has a list; counts only.
- The `rewrite` line only when `rewrite` is set. `locks restored` is the length of `locks_restored`.
- `Pacific day` is left out when `created_at` is missing or not a date.

**Rules for `sizeTableLines`:**

```
live brief: <total> characters (budget <budget>, over by <n>)
  problem              <chars>
  features             <chars>  (<count> entries)
  shipped              <chars>  (<count> batches, <items> items)
    <date>             <chars>  (<items> items)
  queued               <chars>  (<count> entries)
  other                <chars>  (key names and punctuation)
```

- The first line ends `under by <n>` when `total` is at or under the budget.
- Names are padded to one column width (`padEnd`), numbers right-aligned (`padStart`). Exact widths are the implementer's choice.
- The shipped date rows follow the `shipped` row, indented two more spaces. `<items>` on the `shipped` row is the sum over the batches.

- [ ] **Step 1: Write the failing tests for `briefSizeTable`**

`lib/rounds/__tests__/size-table.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { briefSizeChars, BRIEF_CHAR_BUDGET } from '@/lib/agent/brief-size'
import { briefSizeTable } from '@/lib/rounds/size-table'

const brief = {
  problem: 'P',
  target_users: 'T',
  features: ['f1', 'f2'],
  constraints: '',
  additional_context: '',
  decisions: [{ topic: 'A', decision: 'B', locked: true }],
  open_risks: ['r1', { text: 'r2', owner: 'maker' }],
  shipped: [
    { date: '2026-12-01', items: ['a', 'b'] },
    { date: '2026-12-10', items: ['c'] },
    { date: '2026-12-01', items: ['d'] },
    { items: ['e'] },
  ],
  queued: ['q1'],
}

describe('briefSizeTable', () => {
  it('measures the total as the budget code does', () => {
    const table = briefSizeTable(brief)
    expect(table.total).toBe(briefSizeChars(brief))
    expect(table.budget).toBe(BRIEF_CHAR_BUDGET)
  })

  it('gives every row its JSON length and the rest as other', () => {
    const table = briefSizeTable(brief)
    expect(table.rows.map((r) => r.name)).toEqual([
      'problem', 'target_users', 'features', 'constraints', 'additional_context',
      'decisions', 'open_risks', 'shipped', 'queued',
    ])
    const row = (name: string) => table.rows.find((r) => r.name === name)!
    expect(row('features')).toEqual({ name: 'features', chars: JSON.stringify(brief.features).length, count: 2 })
    expect(row('problem')).toEqual({ name: 'problem', chars: 3, count: null })
    expect(row('shipped').count).toBe(4)
    expect(table.other).toBe(table.total - table.rows.reduce((sum, r) => sum + r.chars, 0))
    expect(table.other).toBeGreaterThan(0)
  })

  it('groups shipped by date, newest first, with undated batches last', () => {
    const { shipped } = briefSizeTable(brief)
    expect(shipped.map((s) => s.date)).toEqual(['2026-12-10', '2026-12-01', '(no date)'])
    expect(shipped[1].items).toBe(3)
    expect(shipped[1].chars).toBe(
      JSON.stringify(brief.shipped[0]).length + JSON.stringify(brief.shipped[2]).length
    )
  })

  it('does not count decision provenance', () => {
    const stamped = { ...brief, decisions: [{ ...brief.decisions[0], decided_at: '2026-12-01T00:00:00.000Z', decided_in: 'conversation' }] }
    expect(briefSizeTable(stamped).total).toBe(briefSizeChars(stamped))
  })

  it('prints all nine rows for a brief with no optional lists', () => {
    const table = briefSizeTable({ problem: 'P', target_users: '', features: [], constraints: '', additional_context: '' })
    expect(table.rows).toHaveLength(9)
    expect(table.rows.find((r) => r.name === 'shipped')).toEqual({ name: 'shipped', chars: 0, count: 0 })
    expect(table.shipped).toEqual([])
  })

  it('adds an unknown key after the nine, and reads a non-object as empty', () => {
    expect(briefSizeTable({ ...brief, zebra: 'z' }).rows[9]).toEqual({ name: 'zebra', chars: 3, count: null })
    expect(briefSizeTable(null).total).toBe(2)
  })
})
```

Check the provenance field names against `stripDecisionProvenance` in `lib/api/brief-merge.ts` and use two it really strips; the assertion stays the same.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run lib/rounds/__tests__/size-table.test.ts`
Expected: FAIL, cannot resolve `@/lib/rounds/size-table`.

- [ ] **Step 3: Implement `briefSizeTable` in `lib/rounds/size-table.ts`** by the rules above.

- [ ] **Step 4: Run the tests and see them pass**

Run: `npx vitest run lib/rounds/__tests__/size-table.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Write the failing tests for the report lines**

`lib/rounds/__tests__/inspect-report.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { draftMode, draftReportLines, sizeTableLines } from '@/lib/rounds/inspect-report'
import { briefSizeTable } from '@/lib/rounds/size-table'
import type { RoundDraft } from '@/lib/rounds/types'

const failedRewrite: Partial<RoundDraft> = {
  state: 'failed',
  created_at: '2026-12-13T14:00:30.000Z',
  trigger: 'cron',
  stamp: { brief_version: 74, note_ids: ['n1', 'n2'], report_ids: [] },
  payload: '',
  rewrite: null,
  model: 'claude-x',
  usage: { input_tokens: 24002, output_tokens: 16888 },
  cost_usd: 0.4312,
  warnings: [],
  error: { code: 'rewrite_over_budget', message: 'The rewrite is 21,345 characters, over the budget of 20,000.' },
}

describe('draftMode', () => {
  it('reads the mode from the rewrite summary, the error code or the payload', () => {
    expect(draftMode(failedRewrite)).toBe('rewrite')
    expect(draftMode({ rewrite: { size_before: 1, size_after: 1, counts: {} as never, locks_restored: [] } })).toBe('rewrite')
    expect(draftMode({ payload: JSON.stringify({ brief: {} }) })).toBe('rewrite')
    expect(draftMode({ payload: JSON.stringify({ brief_patch: {} }) })).toBe('patch')
    expect(draftMode({ payload: '', error: { code: 'model_failed', message: 'x' } })).toBe('unknown')
    expect(draftMode({ payload: '{not json' })).toBe('unknown')
  })
})

describe('draftReportLines', () => {
  it('prints a failed rewrite with its message, usage, cost and stamp counts', () => {
    const text = draftReportLines('d1', failedRewrite).join('\n')
    expect(text).toContain('draft d1')
    expect(text).toContain('2026-12-13T14:00:30.000Z (Pacific day 2026-12-13)')
    expect(text).toMatch(/state\s+failed\s+trigger cron\s+mode rewrite/)
    expect(text).toContain('rewrite_over_budget: The rewrite is 21,345 characters, over the budget of 20,000.')
    expect(text).toContain('input 24,002, output 16,888, cache read 0, cache write 0')
    expect(text).toContain('$0.43')
    expect(text).toContain('brief version 74, notes 2, reports 0')
    expect(text).not.toMatch(/^\s+rewrite\s/m)
  })

  it('withholds a message that can quote the answer, and counts unmatched drops', () => {
    const invalid = draftReportLines('d2', {
      ...failedRewrite,
      error: { code: 'invalid_payload', message: 'Unexpected token in "the secret words"' },
    }).join('\n')
    expect(invalid).not.toContain('secret words')
    expect(invalid).toContain('invalid_payload: (message withheld, 38 characters')

    const unmatched = draftReportLines('d3', {
      ...failedRewrite,
      error: {
        code: 'drop_unmatched',
        message: 'A drop in the patch matches nothing in the live brief.',
        unmatched: { features: ['a private feature', 'another'] },
      },
    }).join('\n')
    expect(unmatched).not.toContain('private feature')
    expect(unmatched).toMatch(/unmatched\s+features 2/)
  })

  it('prints a rewrite summary as numbers and never a restored topic', () => {
    const pair = { before: 40, after: 38 }
    const text = draftReportLines('d4', {
      ...failedRewrite,
      state: 'pending',
      error: null,
      warnings: ['a warning with words'],
      rewrite: {
        size_before: 22638,
        size_after: 19000,
        counts: { decisions: pair, features: pair, open_risks: pair, queued: pair, shipped_items: pair },
        locks_restored: ['A private topic'],
      },
    }).join('\n')
    expect(text).toContain('size 22,638 -> 19,000; decisions 40 -> 38')
    expect(text).toContain('locks restored 1')
    expect(text).toMatch(/warnings\s+1/)
    expect(text).not.toContain('private topic')
    expect(text).not.toContain('with words')
    expect(text).not.toMatch(/^\s+error\s/m)
  })

  it('prints an old or empty draft without throwing', () => {
    const text = draftReportLines('d5', {}).join('\n')
    expect(text).toContain('draft d5')
    expect(text).toContain('brief version 0, notes 0, reports 0')
    expect(text).not.toContain('Pacific day')
  })
})

describe('sizeTableLines', () => {
  it('prints the total against the budget and one line per row and shipped date', () => {
    const table = briefSizeTable({
      problem: 'P', target_users: '', features: ['f'], constraints: '', additional_context: '',
      shipped: [{ date: '2026-12-10', items: ['a secret item', 'b'] }],
    })
    const lines = sizeTableLines(table)
    expect(lines[0]).toBe(`live brief: ${table.total} characters (budget 20,000, under by ${(20000 - table.total).toLocaleString('en-US')})`)
    const text = lines.join('\n')
    expect(text).toMatch(/shipped\s+\d+\s+\(1 batches, 2 items\)/)
    expect(text).toMatch(/2026-12-10\s+\d+\s+\(2 items\)/)
    expect(text).toMatch(/features\s+\d+\s+\(1 entries\)/)
    expect(text).toMatch(/other\s+\d+\s+\(key names and punctuation\)/)
    expect(text).not.toContain('secret item')
  })

  it('says over by how much', () => {
    const table = { total: 22638, budget: 20000, rows: [], shipped: [], other: 0 }
    expect(sizeTableLines(table)[0]).toBe('live brief: 22,638 characters (budget 20,000, over by 2,638)')
  })
})
```

- [ ] **Step 6: Run them and see them fail**

Run: `npx vitest run lib/rounds/__tests__/inspect-report.test.ts`
Expected: FAIL, cannot resolve `@/lib/rounds/inspect-report`.

- [ ] **Step 7: Implement `draftMode`, `draftReportLines` and `sizeTableLines` in `lib/rounds/inspect-report.ts`** by the rules above.

- [ ] **Step 8: Run both test files and see them pass**

Run: `npx vitest run lib/rounds/__tests__/size-table.test.ts lib/rounds/__tests__/inspect-report.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add lib/rounds/size-table.ts lib/rounds/inspect-report.ts lib/rounds/__tests__/size-table.test.ts lib/rounds/__tests__/inspect-report.test.ts
git commit -m "feat: brief size table and round draft report lines"
```

---

### Task 2: `scripts/inspect-round-draft.ts`

**Files:**
- Create: `lib/ops/out-file.ts`
- Test: `lib/ops/__tests__/out-file.test.ts`
- Create: `scripts/inspect-round-draft.ts`
- Modify: `docs/runbooks.md` (a new paragraph directly after the `**Prod diagnostics.**` paragraph)

**Interfaces:**
- Consumes: `briefSizeTable` (Task 1), `draftReportLines`, `sizeTableLines` (Task 1).
- Produces:

```ts
// lib/ops/out-file.ts
// Where a prod read script writes. `out` is the --out value or undefined; the
// default is <cwd>/.superpowers/<defaultName>. Refused unless one directory of
// the resolved path is named exactly `.superpowers`.
export function resolveOutFile(
  out: string | undefined,
  defaultName: string,
  cwd: string
): { ok: true; path: string } | { ok: false; message: string }
```

- [ ] **Step 1: Write the failing test for `resolveOutFile`**

`lib/ops/__tests__/out-file.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { resolveOutFile } from '@/lib/ops/out-file'

describe('resolveOutFile', () => {
  it('defaults to .superpowers under the working directory', () => {
    expect(resolveOutFile(undefined, 'a.txt', '/repo')).toEqual({ ok: true, path: '/repo/.superpowers/a.txt' })
  })
  it('takes an absolute or relative path inside a .superpowers directory', () => {
    expect(resolveOutFile('/repo/.superpowers/x/b.txt', 'a.txt', '/else')).toEqual({ ok: true, path: '/repo/.superpowers/x/b.txt' })
    expect(resolveOutFile('.superpowers/b.txt', 'a.txt', '/repo')).toEqual({ ok: true, path: '/repo/.superpowers/b.txt' })
  })
  it('refuses a path outside .superpowers', () => {
    for (const out of ['/repo/out.txt', '/repo/.superpowers-old/b.txt', '.superpowers/../b.txt', '/repo/.superpowers']) {
      const answer = resolveOutFile(out, 'a.txt', '/repo')
      expect(answer.ok).toBe(false)
    }
  })
})
```

- [ ] **Step 2: Run it and see it fail**

Run: `npx vitest run lib/ops/__tests__/out-file.test.ts`
Expected: FAIL, cannot resolve `@/lib/ops/out-file`.

- [ ] **Step 3: Implement `resolveOutFile`** with `path.resolve(cwd, out ?? path.join('.superpowers', defaultName))`, then check that a directory segment of the result (not the last segment) is `.superpowers`. The refusal message: `--out must be inside a .superpowers directory (git-ignored): <path>`.

- [ ] **Step 4: Run it and see it pass**

Run: `npx vitest run lib/ops/__tests__/out-file.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Write `scripts/inspect-round-draft.ts`**

Follow `scripts/curator-memory.ts` for the layout: a header comment with the usage line, `arg()` by `process.argv.indexOf`, a `usage()` that exits 1, arguments checked first, then the dynamic `firebase-admin` imports and the `FIREBASE_SERVICE_ACCOUNT` check.

Header comment, usage line (one line):

```
op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/inspect-round-draft.ts -- --slug l6-shapes-positions-game
```

Arguments: `--slug S` (required), `--limit N` (default 5; a whole number from 1 to 50, else usage), `--out PATH` (optional). Default file name: `round-draft-<slug>.txt`. Call `resolveOutFile(arg('out'), name, process.cwd())` before credentials; a refusal prints its message and exits 1.

Reads, in order:
1. `projects` where `slug == S`. Not exactly one: print `"<slug>": <n> projects with that slug.` and exit 1.
2. `round_drafts` where `project_id == <id>`, with no `orderBy` (no composite index exists for one). Sort in memory by `created_at` descending and keep the first N.
3. `briefs` where `project_id == <id>`. With several, take the one with the latest `updated_at`.

The file's lines:

```
READ-ONLY inspection, <ISO time now>
Firebase project: <project_id of the service account>
<slug>: round_drafts <total found>, showing the latest <shown>
round_autodraft <true|false>  round_draft_pending_id <set|none>  calls today <day> <count>

<draftReportLines for each draft, a blank line between>

brief <brief doc id>  version <version>  updated_at <updated_at>  (briefs found: <n>)
<sizeTableLines(briefSizeTable(content))>
```

With no brief document the last block is the one line `no brief document`. `calls today` prints `-` when `round_draft_calls_today` is absent. The project's title is not printed.

Write with `mkdirSync(dirname(path), { recursive: true })` and `writeFileSync`. Stdout gets one line: `Wrote <path> (<n> drafts).` Nothing else is printed on success.

- [ ] **Step 6: Check the argument failures run with no credentials**

Run: `npx vite-node --config vitest.config.ts scripts/inspect-round-draft.ts --`
Expected: the usage text on stderr, exit code 1.

Run: `npx vite-node --config vitest.config.ts scripts/inspect-round-draft.ts -- --slug x --out /private/tmp/x.txt`
Expected: `--out must be inside a .superpowers directory (git-ignored): /private/tmp/x.txt`, exit code 1.

Run: `npx vite-node --config vitest.config.ts scripts/inspect-round-draft.ts -- --slug x`
Expected: `No FIREBASE_SERVICE_ACCOUNT (run via with-prod-env-ro.mjs)`, exit code 1. If the variable happens to be set in the shell, skip this run; do not unset or print it.

- [ ] **Step 7: Check the script writes nothing to Firestore**

Run: `grep -nE '\.(set|update|delete|add)\(|runTransaction|batch\(' scripts/inspect-round-draft.ts`
Expected: no output.

- [ ] **Step 8: Add the runbook paragraph**

In `docs/runbooks.md`, directly after the paragraph that starts `**Prod diagnostics.**`, add a paragraph that starts `**Round drafts and conversations: two read scripts.**` It says, for this script: what it prints (the latest drafts with state, trigger, mode, error, usage, cost and stamp counts; the live brief's size per list with shipped by batch date), that it prints numbers and names only, that an `invalid_payload` message is withheld because it can quote the model's answer, that a draft has no stored mode so `unknown` means a failed draft that was not `rewrite_over_budget`, that it runs from the main checkout (the read-only wrapper needs the local env file there), and where the file lands. Give the full command from "Commands for Nico" below in a fenced block. Task 3 adds the second script to the same paragraph.

- [ ] **Step 9: Commit**

```bash
git add lib/ops/out-file.ts lib/ops/__tests__/out-file.test.ts scripts/inspect-round-draft.ts docs/runbooks.md
git commit -m "feat: inspect-round-draft, a read-only look at round drafts and brief size"
```

---

### Task 3: Conversation export and `scripts/read-conversation.ts`

**Files:**
- Create: `lib/sessions/conversation-export.ts`
- Test: `lib/sessions/__tests__/conversation-export.test.ts`
- Create: `scripts/read-conversation.ts`
- Modify: `docs/runbooks.md` (the paragraph Task 2 added)

**Interfaces:**
- Consumes: `resolveOutFile` (Task 2), `excludeArchived` (`@/lib/sessions/active`).
- Produces:

```ts
// lib/sessions/conversation-export.ts
export type ExportSession = { id: string; created_at: string; status?: string | null }
export type ExportMessage = {
  created_at: string
  role: string
  content: string
  kind?: string | null
  sender_side?: string | null
}
// A briefs/{id}/notes document with its id; other fields pass through.
export type ExportNote = { id: string; created_at: string; session_id?: string | null; [field: string]: unknown }

// Conversation n (1 is the first) among the non-archived sessions by created_at.
// `next` is the conversation after it, or null for the latest. Null when there
// is no conversation n.
export function conversationByNumber<T extends ExportSession>(
  sessions: T[],
  n: number
): { session: T; next: T | null; total: number } | null

// own: notes whose session_id is this conversation's. unattached: notes with no
// session_id (a stretch of email only) created from this conversation's start
// up to the next one's start. Both oldest first.
export function notesForConversation<T extends ExportNote>(
  notes: T[],
  session: ExportSession,
  next: ExportSession | null
): { own: T[]; unattached: T[] }

export function conversationFileText(input: {
  slug: string
  number: number
  total: number
  session: ExportSession
  messages: ExportMessage[]
  notes: { own: ExportNote[]; unattached: ExportNote[] }
}): string
```

**Rules for `conversationFileText`:** messages are sorted by `created_at` ascending inside the function. The text:

```
Conversation <number> of <total>, <slug>
session <id>  started <created_at>  status <status or ->
messages: <n>  notes: <own n>  email-only notes in this stretch: <unattached n>

--- <created_at>  <who>
<content>

=== note <id>  created <created_at>  folded <folded_at or ->  made from <made_from or ->
<text>
<the note's other fields as JSON>
```

- `<who>` is `maker` for role `user`, `Sam` for role `agent`, and the raw role otherwise; `Builder` for role `user` with `sender_side` `builder`, and `Sam (to builder)` for role `agent` with `sender_side` `builder`. A `kind` is added as `  kind=<kind>`.
- A note's "other fields" are `decisions`, `risks_added`, `risks_resolved`, `lock_reversals`, `thumbs_down` and `reports_decided`, each only when it is a non-empty array, as one `JSON.stringify(fields, null, 2)` block. No line when none is present.
- The unattached notes come after the own notes, under the line `Email-only notes written during this conversation:`; that line is left out when there are none.
- Sender addresses, `email_ids` and `email_sources` are not written.

- [ ] **Step 1: Write the failing tests**

`lib/sessions/__tests__/conversation-export.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { conversationByNumber, conversationFileText, notesForConversation } from '@/lib/sessions/conversation-export'

const sessions = [
  { id: 's3', created_at: '2026-12-03T00:00:00.000Z', status: 'active' },
  { id: 's1', created_at: '2026-12-01T00:00:00.000Z', status: 'completed' },
  { id: 'gone', created_at: '2026-12-02T00:00:00.000Z', status: 'archived' },
  { id: 's2', created_at: '2026-12-02T12:00:00.000Z' },
]

describe('conversationByNumber', () => {
  it('counts non-archived sessions in created order', () => {
    expect(conversationByNumber(sessions, 2)).toEqual({ session: sessions[3], next: sessions[0], total: 3 })
    expect(conversationByNumber(sessions, 3)).toEqual({ session: sessions[0], next: null, total: 3 })
  })
  it('answers null for a number that does not exist', () => {
    for (const n of [0, 4, -1, 1.5, Number.NaN]) expect(conversationByNumber(sessions, n)).toBeNull()
    expect(conversationByNumber([], 1)).toBeNull()
  })
})

describe('notesForConversation', () => {
  const notes = [
    { id: 'b', created_at: '2026-12-02T15:00:00.000Z', session_id: 's2' },
    { id: 'a', created_at: '2026-12-02T13:00:00.000Z', session_id: 's2' },
    { id: 'other', created_at: '2026-12-02T14:00:00.000Z', session_id: 's1' },
    { id: 'mail', created_at: '2026-12-02T16:00:00.000Z', session_id: null },
    { id: 'early', created_at: '2026-12-02T11:00:00.000Z' },
    { id: 'late', created_at: '2026-12-03T00:00:00.000Z', session_id: null },
  ]
  it('takes the notes of the session, and email-only notes inside its stretch', () => {
    const picked = notesForConversation(notes, sessions[3], sessions[0])
    expect(picked.own.map((n) => n.id)).toEqual(['a', 'b'])
    expect(picked.unattached.map((n) => n.id)).toEqual(['mail'])
  })
  it('has no upper bound for the latest conversation', () => {
    const picked = notesForConversation(notes, sessions[0], null)
    expect(picked.unattached.map((n) => n.id)).toEqual(['late'])
  })
})

describe('conversationFileText', () => {
  const text = conversationFileText({
    slug: 'a-slug',
    number: 2,
    total: 3,
    session: sessions[3],
    messages: [
      { created_at: '2026-12-02T12:02:00.000Z', role: 'user', content: 'Second line' },
      { created_at: '2026-12-02T12:01:00.000Z', role: 'agent', content: 'Welcome', kind: 'welcome' },
      { created_at: '2026-12-02T12:03:00.000Z', role: 'user', content: 'From the builder', sender_side: 'builder' },
    ],
    notes: {
      own: [{
        id: 'a', created_at: '2026-12-02T13:00:00.000Z', session_id: 's2', folded_at: null, made_from: 'chat',
        text: 'The note text', decisions: [{ topic: 'T', decision: 'D' }], risks_added: [],
        email_sources: [{ from_name: 'A Name', from_role: 'maker', received_at: 'x' }],
      }],
      unattached: [],
    },
  })

  it('heads the file and orders the messages by time', () => {
    expect(text.startsWith('Conversation 2 of 3, a-slug\n')).toBe(true)
    expect(text).toContain('session s2  started 2026-12-02T12:00:00.000Z  status -')
    expect(text).toContain('messages: 3  notes: 1  email-only notes in this stretch: 0')
    expect(text.indexOf('Welcome')).toBeLessThan(text.indexOf('Second line'))
    expect(text).toContain('--- 2026-12-02T12:01:00.000Z  Sam  kind=welcome\nWelcome')
    expect(text).toContain('--- 2026-12-02T12:02:00.000Z  maker\nSecond line')
    expect(text).toContain('--- 2026-12-02T12:03:00.000Z  Builder\nFrom the builder')
  })

  it('writes a note with its text and non-empty lists, and no names', () => {
    expect(text).toContain('=== note a  created 2026-12-02T13:00:00.000Z  folded -  made from chat\nThe note text')
    expect(text).toContain('"topic": "T"')
    expect(text).not.toContain('risks_added')
    expect(text).not.toContain('A Name')
    expect(text).not.toContain('Email-only notes written during this conversation:')
  })
})
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run lib/sessions/__tests__/conversation-export.test.ts`
Expected: FAIL, cannot resolve `@/lib/sessions/conversation-export`.

- [ ] **Step 3: Implement the three functions in `lib/sessions/conversation-export.ts`** by the Interfaces block and the rules above. `conversationByNumber` uses `excludeArchived`, sorts a copy by `created_at` ascending, and answers null unless `n` is a whole number from 1 to the count.

- [ ] **Step 4: Run them and see them pass**

Run: `npx vitest run lib/sessions/__tests__/conversation-export.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Write `scripts/read-conversation.ts`**

Same layout as `scripts/inspect-round-draft.ts`. Header comment: READ-ONLY; the file holds the maker's words, so it goes only to a git-ignored file and nothing from a message or note is printed. Usage line (one line):

```
op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/read-conversation.ts -- --project l6-shapes-positions-game --conversation 35
```

Arguments: `--project SLUG` (required), `--conversation N` (required, a whole number from 1 up, else usage), `--out PATH` (optional). Default file name: `conversation-<slug>-<n>.txt`. `resolveOutFile` runs before credentials.

Reads, in order:
1. `projects` where `slug == SLUG`; not exactly one: the same message as script 1, exit 1.
2. `sessions` where `project_id == <id>` (no `orderBy`). `conversationByNumber(sessions, n)`; null: print `No conversation <n>: this brief has <count of non-archived sessions> conversations.` and exit 1.
3. `messages` where `session_id == <session id>`.
4. `briefs` where `project_id == <id>`, then for each brief document its `notes` subcollection, all of them in one list with each note's document id as `id`. `notesForConversation(notes, session, next)`.

Write `conversationFileText(...)` to the file as script 1 does. Stdout gets one line: `Wrote <path>: <n> messages, <own n> notes, <unattached n> email-only notes.` A `catch` around the reads prints only `Read failed: <error name>` and exits 1, so no document text can reach the terminal through an error.

- [ ] **Step 6: Check the argument failures and the read-only rule**

Run: `npx vite-node --config vitest.config.ts scripts/read-conversation.ts -- --project x`
Expected: the usage text on stderr, exit code 1.

Run: `npx vite-node --config vitest.config.ts scripts/read-conversation.ts -- --project x --conversation 2 --out /private/tmp/x.txt`
Expected: the `--out must be inside a .superpowers directory` refusal, exit code 1.

Run: `grep -nE '\.(set|update|delete|add)\(|runTransaction|batch\(|console\.(log|error)\(.*(content|text)' scripts/read-conversation.ts`
Expected: no output.

- [ ] **Step 7: Finish the runbook paragraph**

In the paragraph Task 2 added to `docs/runbooks.md`, add for this script: what the file holds (one conversation's messages with who, time, kind and text; the notes whose `session_id` is that conversation; email-only notes written during it), how a conversation is numbered (non-archived sessions in created order, as the Brief tab counts), that the file holds the maker's words and stays in `.superpowers/`, and the full command from "Commands for Nico" in a fenced block.

- [ ] **Step 8: Commit**

```bash
git add lib/sessions/conversation-export.ts lib/sessions/__tests__/conversation-export.test.ts scripts/read-conversation.ts docs/runbooks.md
git commit -m "feat: read-conversation, one conversation and its notes to a git-ignored file"
```

---

## Final verification (after Task 3, in the worktree)

Run each, in this order, from `/Users/nico/src/ibuild4you/.worktrees/round-read-scripts`:

```bash
export NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1
npm run build
npm run type-check
npm run lint
npm test
```

Expected: the build completes; `type-check` and `lint` report no error; every test passes, the three new test files among them. `build` goes before `type-check` (it writes `lib/build-info.json` and `.next/types`).

Then: `git status --short` shows nothing, and `git log --oneline main..HEAD` shows the plan commit and three feature commits.

## Commands for Nico

Both run from the main checkout once the branch is merged (the read-only wrapper reads the local env file there; the worktree has none). Each writes its own file and prints one line.

Round drafts and brief size:

```
cd /Users/nico/src/ibuild4you && op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/inspect-round-draft.ts -- --slug l6-shapes-positions-game --out /Users/nico/src/ibuild4you/.superpowers/round-draft-l6-shapes-positions-game.txt
```

Conversation 35:

```
cd /Users/nico/src/ibuild4you && op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/read-conversation.ts -- --project l6-shapes-positions-game --conversation 35 --out /Users/nico/src/ibuild4you/.superpowers/conversation-l6-shapes-positions-game-35.txt
```
