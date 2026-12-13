# Rewrite size table and rewrite eval Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In a rewrite round the curator is told where the brief's characters are and how many to cut, and the owner has a paid eval that says whether a rewrite lands under the budget.

**Architecture:** A pure formatter turns `briefSizeTable` into a `<brief_size>` block. `curatorUserContent` (new, in `lib/rounds/curator.ts`) appends that block to the prep's user content in rewrite mode only; `makeDraft` and the eval both call it. The eval's logic (`lib/rounds/rewrite-eval.ts`) runs the real `buildNextConvoUserContent` → `callCurator` → `validateSubmission` on a synthetic over-budget brief; the script is a shell around it.

**Tech Stack:** TypeScript, vitest, `@anthropic-ai/sdk` (through the existing `CuratorClient`), vite-node for the script.

**Spec:** `docs/superpowers/plans/2026-12-13-next-session-proposal.md`, track 3, first and fourth bullets only. Background: `docs/superpowers/specs/2026-12-09-round-rewrite-over-budget-design.md`. Branch `rewrite-size-table`, stacked on `round-read-scripts` (base commit `9194b52`).

## Global Constraints

- Work only in `/Users/nico/src/ibuild4you/.worktrees/rewrite-size-table`. Absolute paths. Never the main checkout or another worktree.
- Out of scope, owner's decisions: changing the budget, a second try, a code-side trim. Touch none of `BRIEF_CHAR_BUDGET`, `BRIEF_WARN_CHARS`, `validateSubmission`, `recordFailure`, the failed-key rule.
- Patch-mode rounds do not change by one byte: same system prompt, same user content, same tool. The rewrite-mode system prompt does not change either; the rewrite-mode user message changes only by the appended `<brief_size>` block.
- `buildNextConvoUserContent`, `buildNextConvoPrompt` and `buildWhatsNewPrompt` (`lib/agent/next-convo-prompt.ts`) are not edited: they feed the Brief tab's by-hand prep, which is out of scope, and `lib/agent/__tests__/prep-server.test.ts` pins server content = browser content.
- The block holds numbers, the brief's own top-level key names and ISO dates only. Never an entry's text.
- No real maker word in any fixture, test or report. `lib/rounds/__tests__/fixtures/real-round.ts` is not edited. New fixture text is invented (the fixture's scouts-and-knots world) and generated in code.
- Never read `.env*` files (the `.tpl` ones are hook-blocked too), keys or credentials. Never run `op`, and never run the eval without `--dry-run`: a real run costs about $0.45 and is the owner's.
- TDD: the failing test first, then the code. Model new tests on `lib/rounds/__tests__/curator.test.ts`, `size-table.test.ts` and `inspect-report.test.ts`.
- Clear code, no clever abstractions, comments where it is not obvious. Prompt text stays beside the existing prompt text in `lib/rounds/`, not in `lib/copy.ts`.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Do not push.
- `docs/runbooks.md` line 81 ("Round drafts: a rewrite round") is one long paragraph that other branches of 2026-12-13 also edit. Add sentences at its end; do not reflow it.

## Decisions this plan makes

1. **Where the table goes: the user message, as its own `<brief_size>` block after `</prep_stamp>`.** Not inside `<current_brief>`: that block is built by `buildNextConvoUserContent`, shared with the by-hand prep. Not in the rewrite preamble: the system prompt is today the same text for every project and every round of a mode (preamble, `NEXT_CONVO_PROMPT_BODY`, then memory last), and a per-brief table at its head would make every later byte uncacheable.
2. **Caching.** The curator request carries no `cache_control` at all (`curator.test.ts` pins `not.toContain('cache_control')`), so there is no cache boundary to break today. The placement keeps one possible later: system prompt static, everything per-round in the one user message, the table last in it.
3. **Cost of the table.** About 14 lines plus one per shipped date. For a brief like L6's (some 20 shipped dates) that is about 35 lines, 800 characters, 300 to 450 tokens: under $0.002 a rewrite call at $4 per million input tokens, against 24,002 input tokens on 2026-12-13. Patch rounds pay nothing.
4. **A prompt formatter of its own, not `sizeTableLines`.** That one is headed "live brief:" with a budget verdict and pads columns for a terminal. The prompt needs the target and the cut, and no padding.
5. **The eval needs no Firestore.** `callCurator` gets an optional `logCall` (default `logAnthropicCall`, so every existing caller is unchanged); the eval passes a no-op, so `getAdminDb()` is never reached.
6. **`--runs` default 1, hard cap 5** (about $2.25). Above the cap is refused, not clamped.
7. **`--table off`** sends the user content without the block, which is byte for byte the prompt before this change. The proposal asks for three runs before and three after; this gives both from one checkout.
8. **`--dry-run`** builds the prompt and writes the report header with no model call and no key. It is how the implementer checks the script.
9. **Generated fixture text is not labelled "synthetic" in the entries themselves.** A label would tell the model the entry is filler and make the cut too easy. The numbering ("Drill 17: …") and the file header make it plain to a reader.
10. **The eval's limit, stated in the runbook:** invented entries are more uniform than a real brief, so a pass is necessary, not sufficient. The first real rewrite draft is still the proof.

## Review Focus

Each line has its test in the task named.

1. A brief at or under the target in rewrite mode (the mode is forced in tests, and a later budget change could do it): the block says `To cut: 0`, never a negative number. Task 1.
2. A shipped batch whose `date` is missing or is words: its row is `(no date)`; the date's text never reaches the block. Task 1.
3. A top-level key outside the nine: it gets a row, and the rows plus `other` still add up to the total. Task 1.
4. The model's answer in the eval is over budget, stops with `max_tokens`, or the call throws: the run is reported as failed with its code, the eval does not crash, and a call that never reached the model stops the remaining runs. Tasks 3 and 4.
5. `--runs 0`, `6`, `2.5`, `abc`; `--table maybe`; `--out` outside a `.superpowers` directory; no API key: each is refused before any model call. Tasks 3 and 4.

## File map

- Create `lib/rounds/size-prompt.ts`: `rewriteSizeBlock`. Test `lib/rounds/__tests__/size-prompt.test.ts`.
- Modify `lib/rounds/curator.ts`: `curatorUserContent`, `logCall`. Modify `lib/rounds/draft.ts` (one argument in `makeDraft`). Tests in `curator.test.ts`, `draft.test.ts`.
- Create `lib/rounds/__tests__/fixtures/grown-round.ts`: `growBrief`, `grownRoundInput`. Test `lib/rounds/__tests__/grown-round.test.ts`.
- Create `lib/rounds/rewrite-eval.ts`: the eval's logic and report lines. Test `lib/rounds/__tests__/rewrite-eval.test.ts`.
- Create `scripts/eval-round-rewrite.ts`. Modify `docs/runbooks.md`.

---

### Task 1: The `<brief_size>` block

**Files:**
- Create: `lib/rounds/size-prompt.ts`
- Test: `lib/rounds/__tests__/size-prompt.test.ts`

**Interfaces:**
- Consumes: `briefSizeTable(content: unknown): BriefSizeTable` from `@/lib/rounds/size-table` (`total`, `rows[{name, chars, count}]`, `shipped[{date, chars, items}]` newest first with `(no date)` last, `other`); `BRIEF_WARN_CHARS` from `@/lib/agent/brief-size`.
- Produces: `rewriteSizeBlock(brief: unknown): string`.

The exact text, for the brief in `size-table.test.ts` (copy that `brief` constant into the new test). `N` stands for a number the test computes with `JSON.stringify(...).length` or reads from `briefSizeTable(brief)`; numbers use `toLocaleString('en-US')`:

```
<brief_size>
Where the current brief's characters are: one line per field, the shipped list also by batch date (newest first). Counted as the size above is counted.
problem: 3
target_users: 3
features: 11 (2 entries)
constraints: 2
additional_context: 2
decisions: N (1 entries)
open_risks: N (2 entries)
shipped: N (4 batches, 5 items)
  2026-12-10: N (1 items)
  2026-12-01: N (3 items)
  (no date): N (1 items)
queued: 6 (1 entries)
other: N (key names and punctuation)
Total: N. Target: 16,000. To cut: 0.
</brief_size>
```

Rules the text shows: a text field has no note; a list has `(N entries)`; `shipped` has `(N batches, N items)` and its date rows indented two spaces directly under it; "entries" and "items" are not singularised; rows come in `table.rows` order; the target is `BRIEF_WARN_CHARS`; the cut is `Math.max(0, total - target)`.

- [ ] **Step 1: Write the failing tests** in `lib/rounds/__tests__/size-prompt.test.ts`:
  - `'gives the whole block for a small brief'`: `expect(rewriteSizeBlock(brief)).toBe(expected)` with `expected` built line by line as above.
  - `'gives the cut for a brief over the target'`: with `overBudgetBrief` from `./fixtures/over-budget`, the second-to-last line is `` `Total: ${t.toLocaleString('en-US')}. Target: 16,000. To cut: ${(t - 16000).toLocaleString('en-US')}.` `` where `t = briefSizeChars(overBudgetBrief)` (20,003 today, so `To cut: 4,003`).
  - `'never prints a date that is not an ISO date'` (Review Focus 2): a brief with `shipped: [{ date: 'the week Robin was away', items: ['x'] }]`; the block contains `  (no date): ` and does not contain `Robin`.
  - `'holds no entry text'`: for `overBudgetBrief`, the block contains none of `'Filler feature'`, `'Stripe'`, `'sticker'`.
  - `'gives an unknown key its own row and still adds up'` (Review Focus 3): `{ ...brief, extras: ['a'] }`; a line `extras: 5 (1 entries)` follows the `queued` line; the sum of the first numbers of every unindented row line (those from `problem:` through `other:`) equals the `Total`.
  - `'says zero to cut at or under the target'` (Review Focus 1): covered by the first test's last line; assert separately that the block does not contain `To cut: -`.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/size-prompt.test.ts`. Expected: FAIL, cannot find `../size-prompt`.
- [ ] **Step 3: Implement** `rewriteSizeBlock(brief: unknown): string` in `lib/rounds/size-prompt.ts`. Header comment: what the block is for, that it holds numbers, key names and dates only, and that it is appended to the curator's user message in rewrite mode (`curatorUserContent`). Lines joined with `\n`, no trailing newline.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/rounds/size-prompt.ts lib/rounds/__tests__/size-prompt.test.ts
git commit -m "feat: the size block a rewrite round's prompt carries"
```

---

### Task 2: The curator's user message carries the block in rewrite mode

**Files:**
- Modify: `lib/rounds/curator.ts` (new export after `buildCuratorSystemPrompt`; `callCurator` args)
- Modify: `lib/rounds/draft.ts` (`makeDraft`, the `callCurator` call, about line 252)
- Test: `lib/rounds/__tests__/curator.test.ts`, `lib/rounds/__tests__/draft.test.ts`

**Interfaces:**
- Consumes: `rewriteSizeBlock` (Task 1).
- Produces:
  - `curatorUserContent(args: { userContent: string; brief: BriefContent; mode: CuratorMode }): string`. Patch: returns `args.userContent` itself. Rewrite: `` `${args.userContent}\n\n${rewriteSizeBlock(args.brief)}` ``.
  - `callCurator` gains `logCall?: (params: LogAnthropicCallParams) => Promise<void>`, default `logAnthropicCall`. Nothing else in `callCurator` changes; it still takes `userContent` as given.

- [ ] **Step 1: Write the failing tests.** In `curator.test.ts`, a new `describe('the user message')`:
  - `'patch mode returns the prep text itself'`: `expect(curatorUserContent({ userContent: 'the prep text', brief: overBudgetBrief, mode: 'patch' })).toBe('the prep text')`.
  - `'rewrite mode appends the size block and changes nothing before it'`: result `toBe('the prep text\n\n' + rewriteSizeBlock(overBudgetBrief))`.
  - `'neither system prompt holds the block'`: `buildCuratorSystemPrompt(EMPTY, 'patch')` and `(EMPTY, 'rewrite')` do not contain `<brief_size>`; the rewrite one still equals `` `${CURATOR_REWRITE_PREAMBLE}\n\n${NEXT_CONVO_PROMPT_BODY}\n\n<memory>…` `` as the existing "system prompt" tests build it for empty memory.
  - In `describe('logging')`: `'uses the logger it is given, and not the default'`: pass `logCall: vi.fn(async () => {})`; it is called once with `{ route: 'round.curate', model: CURATOR_MODEL }` (`toMatchObject`) and the mocked `logAnthropicCall` is not called.

  In `draft.test.ts`:
  - In `'an over-budget brief is drafted as a rewrite'`: the first stream call's `messages[0].content` is `'prep text\n\n' + rewriteSizeBlock(brief)` (`brief` is that file's own live brief; widen the `stream` mock's parameter type to include `messages`).
  - In `'a brief under budget is drafted as a patch, with rewrite null'`: the first stream call's `messages[0].content` is exactly `'prep text'`, and `system` is `buildCuratorSystemPrompt(<the memory that test's readCuratorMemory returns>, 'patch')`.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/curator.test.ts lib/rounds/__tests__/draft.test.ts`. Expected: FAIL on the new tests only (`curatorUserContent` is not exported; the rewrite content has no block).
- [ ] **Step 3: Implement.** In `curator.ts` add `curatorUserContent` with a comment giving decision 1's reason in two lines, and the `logCall` argument (`const logCall = args.logCall ?? logAnthropicCall`). In `draft.ts` change only the `userContent` argument of the `callCurator` call to `curatorUserContent({ userContent: prep.userContent, brief: prep.currentBrief, mode })`. `prep.currentBrief` is non-null there (the `no_brief` return above it).
- [ ] **Step 4: Run** the same command, then `npx vitest run lib/rounds lib/agent`. Expected: PASS, no other test changed.
- [ ] **Step 5: Check the bytes against the base commit.** Write a scratch file outside the repo (the session scratchpad), run it with `npx vite-node --config vitest.config.ts <scratch file>` from the worktree, and do not commit it. It prints the sha256 of each string below; each must equal the value given, computed on `9194b52`. `EMPTY` is three empty memory files; `base` is `{ notes: [], stamp: realRoundStamp, projectTitle: 'Knots', sessionCount: 3, language: 'en' }`.
  - `buildCuratorSystemPrompt(EMPTY, 'patch')`: `f0bc5968cd48668c85faa88bd804d6553bd23070bd7c1d363b374cc69d4d592f`
  - `buildCuratorSystemPrompt(EMPTY, 'rewrite')`: `88679ce5c08b70e211cdf4d50b80f3709d80f4bc2ddb92f0ab02b740c6d5f159`
  - `buildNextConvoUserContent({ ...base, currentBrief: realRoundLiveBrief })`: `c2a03b075ef5a4cf690dee881f98ec8cb69d0f5f040eb3917b04f198995beedd`
  - `buildNextConvoUserContent({ ...base, currentBrief: overBudgetBrief })`: `6c25ef05499c87dff005baff01b78600400cf0fd6d73662dfb37bc3357a89ed0`
  - `buildNextConvoPrompt({ ...base, currentBrief: overBudgetBrief })`: `eea20b71e837e6c03088e7757a7ddea7284e18401d5c46a00b94d9106e925600`
  - `buildWhatsNewPrompt({ notes: [], stamp: realRoundStamp, projectTitle: 'Knots', currentBrief: overBudgetBrief })`: `8c71c369a513f763dbea959d2c7f0fecb0831d4ab56d5e92ee00858e9479115d`

  A mismatch means a prompt this plan must not touch has changed: stop and report it. (These are a one-time check, not a committed test: a hash in the suite would fail every later, intended prompt edit with no readable diff. The committed pins are the `toBe` tests of step 1.)
- [ ] **Step 6: Commit**

```bash
git add lib/rounds/curator.ts lib/rounds/draft.ts lib/rounds/__tests__/curator.test.ts lib/rounds/__tests__/draft.test.ts
git commit -m "feat: a rewrite round's prompt says where the brief's characters are"
```

---

### Task 3: The eval's input and logic

**Files:**
- Create: `lib/rounds/__tests__/fixtures/grown-round.ts`
- Create: `lib/rounds/rewrite-eval.ts`
- Test: `lib/rounds/__tests__/grown-round.test.ts`, `lib/rounds/__tests__/rewrite-eval.test.ts`

**Interfaces:**
- Consumes: `curatorUserContent`, `callCurator` with `logCall`, `CuratorClient`, `CURATOR_MODEL` (Task 2); `validateSubmission` (`mode: 'rewrite'`); `buildNextConvoUserContent`, `prepSizeMode`; `briefSizeChars`, `BRIEF_CHAR_BUDGET`, `BRIEF_WARN_CHARS`; `rewriteSizeBlock`; `realRoundLiveBrief`; `overBudgetBrief`, `rewrittenBrief` (tests only).
- Produces, from `lib/rounds/rewrite-eval.ts`:

```ts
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
  run: number                    // 1-based
  seconds: number                // whole seconds, rounded
  stopReason: string | null      // the message's stop_reason; null when the call threw
  usage: AnthropicUsage | null   // null when the call threw
  costUsd: number
  modelBriefChars: number | null // briefSizeChars of the brief the model sent; null when it sent no object
  validated: boolean
  sizeAfter: number | null       // rewrite.size_after, when validated
  counts: RewriteSummary['counts'] | null
  locksRestored: number
  failure: { code: string; message: string } | null
}
export function parseRuns(value: string | undefined): { ok: true; runs: number } | { ok: false; message: string }
export function parseTable(value: string | undefined): { ok: true; table: boolean } | { ok: false; message: string }
export function evalUserContent(input: RewriteEvalInput, table: boolean): string
export function recordStopReason(client: CuratorClient): { client: CuratorClient; stopReason: () => string | null }
export function runRewriteEval(args: { client: CuratorClient; input: RewriteEvalInput; table: boolean; run: number; clock?: () => number }): Promise<RewriteEvalRun>
export function headerLines(args: { input: RewriteEvalInput; table: boolean; at: string }): string[]
export function runLines(run: RewriteEvalRun): string[]
export function summaryLines(runs: RewriteEvalRun[]): string[]
```

- Produces, from `lib/rounds/__tests__/fixtures/grown-round.ts`: `GROWN_TARGET_CHARS = 22_638`; `growBrief(base: BriefContent, targetChars: number): BriefContent`; `grownRoundInput(targetChars?: number): RewriteEvalInput`.

**What each does (the parts the signatures leave open):**

- `growBrief`: returns a new brief (the base is not mutated) with invented entries added in whole cycles until `briefSizeChars` is above `targetChars`; a base already above it comes back with equal content. Cycle `n` (from 1) adds three decisions, one shipped batch, one feature, and on even `n` one open risk and one queued item:

```ts
const KNOTS = ['bowline', 'clove hitch', 'sheet bend', 'reef knot', 'figure eight', 'timber hitch', 'sheepshank', 'taut-line hitch']
const PARTS = ['the loop', 'the standing end', 'the working end', 'the bight', 'the turn', 'the crossing']
const pick = (list: string[], n: number) => list[n % list.length]

const decision = (n: number) => ({
  topic: `Drill ${n}: ${pick(KNOTS, n)}`,
  decision: `The ${pick(KNOTS, n)} drill shows ${pick(PARTS, n)} before ${pick(PARTS, n + 1)}, gives ${2 + (n % 4)} tries, and is scored at the end of the round.`,
})
const feature = (n: number) =>
  `Practice page ${n}: the ${pick(KNOTS, n)} on a step-by-step board, with Hide Board and a count of clean ties.`
const risk = (n: number) => ({
  text: `Drill ${n}: should ${pick(PARTS, n)} of the ${pick(KNOTS, n)} show in a second colour, or stay grey?`,
  owner: n % 3 === 0 ? ('builder' as const) : ('maker' as const),
})
const queued = (n: number) => `Printable card ${n} for the ${pick(KNOTS, n)}`
// Older each cycle: one week back from 2026-11-24.
const batchDate = (n: number) => new Date(Date.UTC(2026, 10, 24) - n * 7 * 86_400_000).toISOString().slice(0, 10)
const batch = (n: number) => ({
  date: batchDate(n),
  items: [1, 2, 3, 4].map((level) => `${pick(KNOTS, n + level)} drill Lv. ${level} (admins): tied on the board, scored at the end, round saved`),
})
```

  Cycle `n` adds decisions numbered `3n - 2`, `3n - 1`, `3n`. New entries go after the base's own in each list.
- `grownRoundInput`: `brief: growBrief(realRoundLiveBrief, targetChars)`; two invented unfolded notes; `stamp: { brief_version: 69, note_ids: [the two note ids], report_ids: [] }`; `projectTitle: 'Knot drills'`; `sessionCount: 35`; `currentMode: 'converge'`; `memory`: three empty strings. The notes (ids `fixtureEvalNote000001`, `fixtureEvalNote000002`, `session_id: 'fixtureEvalSession001'`, `created_at` `2026-12-12T18:00:00.000Z` and `2026-12-12T23:30:00.000Z`, `folded_at: null`, `lock_reversals: []`):
  - Note 1: `text: 'First sitting: scoring and the badge sheet.'`; decisions `{ topic: 'Scoring', decision: 'Scored at the end of a round, with a running count in the corner' }` (a revision of the base's own topic) and `{ topic: 'Badge sheet paper', decision: 'A4, one sheet per scout' }`; `risks_added: [{ text: 'Does the troop printer take card stock?', owner: 'maker' }]`; `risks_resolved: [{ text: 'Videos for the How to tie pages are not recorded yet.', resolution: 'The troop leader records them on a phone in January' }]` (the base's third risk, word for word).
  - Note 2: `text: 'Second sitting: drill order.'`; decisions `{ topic: 'Drill order', decision: 'Easiest knot first, the order fixed for the whole troop' }` and `{ topic: 'Round length', decision: 'Five knots a round' }`; `risks_added: [{ text: 'Should a scout be able to repeat a round straight away?', owner: 'maker' }]`; `risks_resolved: []`.
  - File header: every word is invented, generated in code, and why the entries carry no "synthetic" label (decision 9).
- `parseRuns`: `undefined` → 1; otherwise the value must match `/^\d+$/` and be 1 to `EVAL_MAX_RUNS`; message `--runs is a whole number from 1 to 5 (each run costs about $0.45).`
- `parseTable`: `undefined` or `'on'` → true; `'off'` → false; else message `--table is on or off.`
- `evalUserContent`: `buildNextConvoUserContent({ currentBrief: input.brief, notes: input.notes, stamp: input.stamp, reports: [], latestReportAt: null, projectTitle: input.projectTitle, sessionCount: input.sessionCount, language: 'en' })`, the call `buildPrepForProject` makes; then, when `table`, through `curatorUserContent({ userContent, brief: input.brief, mode: 'rewrite' })`.
- `recordStopReason`: a `CuratorClient` that passes `stream` through and keeps the `stop_reason` of the last message `finalMessage()` resolved with. `stopReason()` is null until then, and is reset to null at each `stream` call.
- `runRewriteEval`: wraps the client with `recordStopReason`; calls `callCurator({ client, projectId: 'eval-round-rewrite', memory: input.memory, userContent: evalUserContent(input, table), mode: 'rewrite', logCall: async () => {} })`; a failed call gives `failure: { code: 'model_failed', message }`. Otherwise `modelBriefChars` is `briefSizeChars(curated.input.brief)` when that is a non-array object, and `validateSubmission({ mode: 'rewrite', input: curated.input, stamp: input.stamp, liveBrief: input.brief, liveVersion: input.stamp.brief_version, currentMode: input.currentMode, memory: input.memory })` gives the rest, inside a `try` as `makeDraft` has it (a throw is `invalid_payload`, message `The answer could not be checked: …`). `clock` defaults to `Date.now`. Never throws.
- `headerLines` (exact):

```
eval-round-rewrite, <at>
model claude-opus-5-5, mode rewrite, size table <on|off>
input brief: <n> characters (budget 20,000, target 16,000), <n> decisions, <n> notes to fold
size table: <n> characters, about <n> tokens
```

  The fourth line is `size table: not sent` when `table` is false. Tokens: `Math.ceil(chars / 3)` (digits and punctuation run short of four characters a token). Sizes come from `briefSizeChars`, `BRIEF_CHAR_BUDGET`, `BRIEF_WARN_CHARS`, `rewriteSizeBlock(input.brief).length`.
- `runLines` (exact; usage numbers 0 when `usage` is null; `stop -` when null):

```
run 1: validated at 15,950 characters (the model's own brief 15,912); stop tool_use; 137 s; input 24,002, output 16,888, cache read 0, cache write 0; $0.43
  decisions 3 -> 2; features 220 -> 170; open_risks 1 -> 1; queued 1 -> 1; shipped_items 4 -> 4; locks restored 1
run 2: FAILED rewrite_over_budget: The rewrite is 20,003 characters, over the budget of 20,000. (the model's own brief 20,003); stop tool_use; 140 s; input 24,002, output 17,000, cache read 0, cache write 0; $0.44
run 3: FAILED model_failed: model stopped with max_tokens (no brief came back); stop max_tokens; 240 s; input 24,002, output 32,000, cache read 0, cache write 0; $0.74
```

  A validated run has the second, indented line; a failed run has one line.
- `summaryLines` (exact):

```
3 runs: 1 validated, 2 failed. Cost $1.61.
Validated sizes: 15,950 to 15,950. Over the 16,000 target: 0.
NOT GOOD: 2 of 3 runs did not validate.
```

  With every run validated the last line is `GOOD: every run validated at or under 20,000.` With none validated the second line is `Validated sizes: none.` With no runs at all (a dry run) the only line is `0 runs: dry run, no model call.`

- [ ] **Step 1: Write the failing fixture tests** in `grown-round.test.ts`:
  - `'grows past the target and not far past it'`: `const size = briefSizeChars(growBrief(realRoundLiveBrief, 22_638))`; `size > 22_638` and `size <= 22_638 + 1_500`.
  - `'is over budget by default'`: `prepSizeMode(grownRoundInput().brief)` is `'over_budget'`.
  - `'keeps every base entry, the lock included, and does not change the base'`: take `structuredClone(realRoundLiveBrief)` first; after growing, the base still deep-equals the clone; the grown `features.slice(0, 2)`, `decisions.slice(0, 2)`, `open_risks.slice(0, 3)`, `shipped[0]`, `queued.slice(0, 2)` equal the base's; `decisions[0].locked` is true.
  - `'is the same every time'`: two calls deep-equal.
  - `'gives every decision its own topic and every batch its own ISO date'`: `topicKey` (from `@/lib/api/brief-merge`) of each decision is unique; every `shipped[].date` matches `/^\d{4}-\d{2}-\d{2}$/` and is unique.
  - `'leaves a base already past the target as it is'`: `growBrief(realRoundLiveBrief, 100)` deep-equals `realRoundLiveBrief`.
  - `'stamps exactly the notes it carries, and settles a risk the brief holds'`: `stamp.note_ids` equals the notes' ids; note 1's resolved risk text is one of the brief's `open_risks` texts.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/grown-round.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `grown-round.ts`. The `RewriteEvalInput` type does not exist yet: create `lib/rounds/rewrite-eval.ts` with the two types and `EVAL_MAX_RUNS` only.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Write the failing logic tests** in `rewrite-eval.test.ts`. Mock `@/lib/observability/anthropic` as `curator.test.ts` does and copy its `message`, `toolUse` and `fakeClient` helpers. The input for every test: `{ brief: overBudgetBrief, notes: [], stamp: { brief_version: 4, note_ids: [], report_ids: [] }, projectTitle: 'Shapes game', sessionCount: 2, currentMode: 'discover', memory: EMPTY }`. A good answer: `{ brief: rewrittenBrief, welcome_message: 'Hi.', summary_for_builder: 'Trimmed.' }`.
  - `parseRuns`: `undefined` → `{ ok: true, runs: 1 }`; `'5'` → 5; `'0'`, `'6'`, `'2.5'`, `'abc'`, `''` → `ok: false` with the message above (Review Focus 5).
  - `parseTable`: `undefined`, `'on'` → true; `'off'` → false; `'maybe'` → `ok: false`.
  - `'the user content with the table off is the prep's own text'`: `evalUserContent(input, false)` `toBe` `buildNextConvoUserContent({...})` built in the test with the same arguments; with the table on it `toBe` that text + `'\n\n'` + `rewriteSizeBlock(overBudgetBrief)`.
  - `'sends the rewrite prompt and tool, and the content for the table setting'`: after `runRewriteEval` with a good answer, `calls[0].tools` equals `[SUBMIT_REWRITE_TOOL]`, `calls[0].system` is `buildCuratorSystemPrompt(EMPTY, 'rewrite')`, `calls[0].messages[0].content` is `evalUserContent(input, true)`.
  - `'a rewrite under budget validates'`: `validated: true`, `failure: null`, `stopReason: 'tool_use'`, `sizeAfter` equals `briefSizeChars` of the dry-run brief (assert `sizeAfter <= 20000` and `sizeAfter > modelBriefChars`, since the locked Payment decision is put back), `modelBriefChars` is `briefSizeChars(rewrittenBrief)`, `locksRestored: 1`, `counts.decisions` is `{ before: 3, after: 2 }`, `usage.input_tokens: 1000`, `costUsd` is `calculateCostUsd(CURATOR_MODEL, usage)`.
  - `'a rewrite still over budget is a failed run, with its size'` (Review Focus 4): answer `{ brief: overBudgetBrief, … }` → `validated: false`, `failure.code: 'rewrite_over_budget'`, `sizeAfter: null`, `modelBriefChars: briefSizeChars(overBudgetBrief)`.
  - `'a max_tokens stop is a failed run'`: `message({ stop_reason: 'max_tokens', content: [] })` → `failure: { code: 'model_failed', message: 'model stopped with max_tokens' }`, `stopReason: 'max_tokens'`, `modelBriefChars: null`, `usage` not null.
  - `'a call that throws is a failed run with no usage'`: `fakeClient(new Error('401'))` → `usage: null`, `stopReason: null`, `costUsd: 0`, `failure.code: 'model_failed'`; the promise resolves.
  - `'an answer with no welcome fails as it would in a draft'`: `failure.code: 'no_welcome'`.
  - `'never writes a usage row'`: after a good run the mocked `logAnthropicCall` was not called.
  - `'takes the seconds from the clock'`: `clock` returning 1_000 then 138_400 → `seconds: 137`.
  - `headerLines`, `runLines`, `summaryLines`: one test each per variant shown above, built from hand-made `RewriteEvalRun` objects, `toEqual` the exact lines. For `headerLines` use the input above and `at: '2026-12-13T20:00:00.000Z'`, with the numbers computed in the test.
- [ ] **Step 6: Run** `npx vitest run lib/rounds/__tests__/rewrite-eval.test.ts`. Expected: FAIL, functions not exported.
- [ ] **Step 7: Implement** the rest of `lib/rounds/rewrite-eval.ts`. Header comment: this is the logic of `scripts/eval-round-rewrite.ts`; it calls the model through the client it is given and touches no Firestore.
- [ ] **Step 8: Run** `npx vitest run lib/rounds`. Expected: PASS.
- [ ] **Step 9: Commit**

```bash
git add lib/rounds/rewrite-eval.ts lib/rounds/__tests__/rewrite-eval.test.ts lib/rounds/__tests__/fixtures/grown-round.ts lib/rounds/__tests__/grown-round.test.ts
git commit -m "feat: the rewrite eval's input and logic, on an invented over-budget brief"
```

---

### Task 4: The script, the runbook, the whole-branch check

**Files:**
- Create: `scripts/eval-round-rewrite.ts`
- Modify: `docs/runbooks.md` (the paragraph "Round drafts: a rewrite round", line 81)

**Interfaces:**
- Consumes: everything Task 3 produces; `newCuratorClient` from `@/lib/rounds/curator`; `flagValue` from `@/lib/ops/args`; `resolveOutFile` from `@/lib/ops/out-file`; `prepSizeMode`.
- Produces: the report file and one stdout line.

The script, in this order (model: `scripts/inspect-round-draft.ts` for the argument handling and the header comment):

1. Header comment: what it does; that it calls the model (about $0.45 a run) and touches no Firestore; the flags; the usage line (the first command at the end of this plan, without `--out`).
2. Arguments, all checked before anything else: `--runs` (`parseRuns`), `--table` (`parseTable`), `--out` (`resolveOutFile(arg('out'), 'eval-round-rewrite.txt', process.cwd())`), `--dry-run` (`process.argv.includes('--dry-run')`, it takes no value). A refusal prints the message and the usage to stderr and exits 1.
3. `const input = grownRoundInput()`. If `prepSizeMode(input.brief) !== 'over_budget'`: stderr `The eval's brief is not over budget; nothing to rewrite.`, exit 1.
4. Unless dry: if `process.env.EVAL_ANTHROPIC_API_KEY` is set, copy it to `process.env.ANTHROPIC_API_KEY` (the same rule and comment as `scripts/eval-prep-draft.ts`). If `ANTHROPIC_API_KEY` is then unset or empty: stderr `No ANTHROPIC_API_KEY (run through op run; see docs/runbooks.md, "Round drafts: a rewrite round").`, exit 1. The key's value is never printed.
5. Unless dry: `const client = newCuratorClient()`, then the runs one after another with `runRewriteEval`. After each run the report file is written again whole (header, every run so far, summary), so a killed eval keeps what it paid for. A run whose `usage` is null never reached the model: stop there.
6. Write the file (`mkdirSync(dirname, { recursive: true })`). Stdout, one line: `Wrote <path> (<first summary line>)`.

No `firebase-admin` import, no `process.exit(0)` needed.

- [ ] **Step 1: Write the script** as above.
- [ ] **Step 2: Check the refusals** (Review Focus 5), each from the worktree root, each must exit 1 with its message and write no file:

```bash
npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --dry-run --runs 6
npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --dry-run --table maybe
npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --dry-run --out /private/tmp/eval.txt
ANTHROPIC_API_KEY= EVAL_ANTHROPIC_API_KEY= npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --runs 1
```

The fourth has no key, so it stops at step 4 of the script before any call. Do not run the script without `--dry-run` in any other way.
- [ ] **Step 3: Dry run.** `npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --dry-run` prints `Wrote /Users/nico/src/ibuild4you/.worktrees/rewrite-size-table/.superpowers/eval-round-rewrite.txt (0 runs: dry run, no model call.)`. Read the file: four header lines, the brief between 22,639 and 24,138 characters, the size table's character and token counts. `git status --short` shows no new untracked file (`.superpowers/` is ignored). Put the header's four lines in the task report.
- [ ] **Step 4: Runbook.** At the end of the paragraph "Round drafts: a rewrite round" in `docs/runbooks.md`, before its closing "Spec:" sentence, add in plain sentences: in a rewrite round the curator's user message ends with a `<brief_size>` block (`lib/rounds/size-prompt.ts`, added by `curatorUserContent`): characters per field, the shipped list by batch date, the total, the 16,000 target and the characters to cut; numbers, key names and dates only; a patch round's prompt does not have it; it costs about 300 to 450 tokens. Then: `scripts/eval-round-rewrite.ts` runs the curator in rewrite mode on an invented over-budget brief (`lib/rounds/__tests__/fixtures/grown-round.ts`, about 22,600 characters, two notes to fold) through the real prompt and the real check, and writes per run the size reached, whether it validated, the stop reason, tokens and cost to `.superpowers/eval-round-rewrite.txt`; it reads and writes no Firestore; `--runs N` (default 1, at most 5, about $0.45 each), `--table off` for the prompt as it was before the table, `--dry-run` for no model call; good is every run validated at or under 20,000; the invented brief is more uniform than a real one, so a pass is necessary and not sufficient. After the paragraph, the command in a fenced block as the two read scripts below it have theirs: the first command at the end of this plan.
- [ ] **Step 5: Whole-branch verification**, from the worktree root, in this order (build before type-check: `.next/types` and `lib/build-info.json` come from the build):

```bash
export NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1
npm run build
npm run type-check
npm run lint
npm test
```

Expected: all four clean. A `next/font` error in `app/layout.tsx` during the build is a failed font fetch: run the build again.
- [ ] **Step 6: Commit**

```bash
git add scripts/eval-round-rewrite.ts docs/runbooks.md
git commit -m "feat: eval-round-rewrite, does a rewrite land under the budget"
```

---

## What the eval needs to run

- **Credentials: the Anthropic key only.** No Firestore read or write. The command below still goes through `scripts/with-prod-env-ro.mjs`, for one reason: no document in the repo names a 1Password reference for the Anthropic key (`docs/env-vars.md` says only "for the agent"), and the wrapper is the documented way a script gets the key (it lays the main checkout's local env file over the environment; `scripts/eval-prep-draft.ts` relies on that). The wrapper also puts the read-only Firestore key in the environment. The eval never uses it, and a write with it would be refused by Firestore anyway.
- The `.env.ops.tpl` template could not be read while planning (the secrets hook blocks `.tpl` files too), so the invocation is copied from the header of `scripts/inspect-round-draft.ts` and the runbook's two read-script commands.
- To use another key, put `EVAL_ANTHROPIC_API_KEY=` and its `op://` reference before `op run`, as the header of `scripts/eval-prep-draft.ts` shows.
- It runs from the main checkout, because the wrapper needs the local env file there. Before the branch is merged the script is not in the main checkout: use the second command.

## For the owner

Good: the report's last line reads `GOOD: every run validated at or under 20,000, none with fewer decisions.` Each `run N:` line says `validated at` a size, and the line under it shows decisions before and after: a rewrite that landed by dropping decisions in force is not good, whatever the size. Not good: any `FAILED` line. For the comparison the proposal asks for, run the same command with `--runs 3 --table off` (the prompt before this change) and with `--runs 3`, with a different `--out` name each.

================

Before the branch is merged (the script is read from the worktree):

```
cd /Users/nico/src/ibuild4you && op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config /Users/nico/src/ibuild4you/.worktrees/rewrite-size-table/vitest.config.ts /Users/nico/src/ibuild4you/.worktrees/rewrite-size-table/scripts/eval-round-rewrite.ts -- --runs 1 --out /Users/nico/src/ibuild4you/.superpowers/eval-round-rewrite.txt
```

================

After the merge, and the command the runbook carries:

```
cd /Users/nico/src/ibuild4you && op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/eval-round-rewrite.ts -- --runs 1 --out /Users/nico/src/ibuild4you/.superpowers/eval-round-rewrite.txt
```

================

## Changed during execution (2026-12-13)

The code differs from the task text above in these places. The code is right.

- The block's second line names the `Current size` line in `<current_brief>`; counts are singular for one.
- The block's last line states the hard limit: `Target: 16,000; over 20,000 the round fails. To cut: at least N, plus whatever the notes and build reports add.`
- The eval's verdict: a validated run that came back with fewer decisions makes the last line `NOT GOOD`; fewer open risks or queued items get a `CHECK:` line. The good line is `GOOD: every run validated at or under 20,000, none with fewer decisions.`
- A run with no usage reports `cost unknown` and stops the runs left. The loop is `runEvalLoop` in `lib/rounds/rewrite-eval.ts`.
- The report header has a `brief weight:` line. The script refuses unknown flags and the `--flag=value` form.

Known limits: the decisions check compares counts, not topics; the invented brief is about a third old shipped batches, so a pass with the table means little unless the run without it does worse.
