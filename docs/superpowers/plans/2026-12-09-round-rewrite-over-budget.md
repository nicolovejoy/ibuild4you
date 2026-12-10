# The Curator Rewrites an Over-Budget Brief: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a brief is over its 20,000-character budget, the app's round draft is a whole-brief rewrite the owner approves with one tap, instead of an `over_budget` failure and a compaction by hand.

**Architecture:** `draftRound` picks a mode from the prep's size mode. In `rewrite` mode the curator gets a tool with `brief` in place of `brief_patch`; code strips what only a builder may set, dry-runs the whole-brief paste against the live brief and stores that result as the payload. The approval email shows sizes, counts and the same change lists; approve passes the brief as `content` to the existing `applyBriefPaste`.

**Tech Stack:** Next.js App Router, TypeScript, vitest, Firebase Admin SDK, `@anthropic-ai/sdk` (streamed call, one tool, `tool_choice: auto`).

**Spec:** `docs/superpowers/specs/2026-12-09-round-rewrite-over-budget-design.md`. Parent spec: `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md`.

**Rulings:** Nico approved the plan on 2026-12-09 and accepted every recommendation in the spec's "Rulings asked of Nico". Execution: subagent-driven.

## Global Constraints

- Patch mode does not change: `CURATOR_PREAMBLE` and `SUBMIT_ROUND_TOOL` stay byte for byte, and every existing test in `lib/rounds/__tests__/` and `lib/brief/__tests__/` passes without an edit, except where a task names the edit.
- Model call: `claude-opus-5-5`, `output_config: { effort: 'medium' }`, `max_tokens` 32000, `CURATOR_TIMEOUT_MS` 240000, `tool_choice: { type: 'auto' }`, tool name `submit_round`. No forced tool choice, no cache marker.
- Budget numbers come from `lib/agent/brief-size.ts`: `BRIEF_CHAR_BUDGET` (20000) and `BRIEF_WARN_CHARS` (16000). Never a literal.
- Code stamps decision provenance and never trusts the model's. Only a builder locks a decision. A stamped paste cannot drop, reword or unlock a lock.
- Every reader-facing string goes in `lib/copy.ts` under `rounds`. This copy is builder-only, so English only.
- Test fixtures hold no word of a real brief (L6's method is IP-sensitive). Use the invented shapes game of `draft.test.ts` or filler text.
- One branch, one PR, in a worktree. In a worktree run both `npm run build` and `npm run type-check` before claiming clean (build first; it needs dummy `NEXT_PUBLIC_FIREBASE_*` values in the environment). Then `npm run lint` and `npm test`.
- Way of working: Opus plans and reviews, Sonnet implements, the session model briefs and gates. Browser checks run headless on Edge.

## Review Focus

1. The model's brief leaves out or rewords a locked decision: the stored payload and the saved brief hold the lock word for word, and the email names the topic. Test in Task 3.
2. The model sets `locked: true` on a decision that is not locked, or sends `decided_at`: neither reaches the payload. Test in Task 3.
3. The rewrite is still above 20,000 characters after the locks come back: the draft fails with `rewrite_over_budget`, keeps its cost, and nothing is pending. Tests in Tasks 3 and 5.
4. A draft stored before this change (no `rewrite`, no `asked_for.shipped_removed`) still builds its email and still approves as a patch. Tests in Tasks 4 and 6.
5. A rewrite merges `shipped` batches: an item that only moved to another date is in neither "Shipped" nor "Shipped items removed". Test in Task 1.

---

### Task 1: Compare two briefs, and list shipped items removed

**Files:**
- Modify: `lib/rounds/asked-for.ts`
- Modify: `lib/rounds/types.ts` (`AskedFor`)
- Modify: `lib/rounds/approval-email.ts` (`ASKED_ORDER`)
- Modify: `lib/copy.ts` (`rounds.approval.askedLabels`)
- Test: `lib/rounds/__tests__/asked-for.test.ts`

**Interfaces:**
- Produces: `diffBriefs(live: BriefContent, next: BriefContent): AskedFor`, exported from `lib/rounds/asked-for.ts`. `deriveAskedFor(live, patch)` keeps its signature and returns `diffBriefs(live, applyBriefPatch(live, patch).content)`.
- Produces: `AskedFor.shipped_removed: string[]`, entries `"DATE: item"` with the date the item had in `live`.

- [ ] **Step 1: Write the failing tests** in `asked-for.test.ts`

```ts
describe('diffBriefs', () => {
  const live: BriefContent = {
    problem: 'P', target_users: 'T', features: ['A', 'B'], constraints: '', additional_context: '',
    decisions: [{ topic: 'Levels', decision: 'Three levels' }],
    open_risks: [],
    shipped: [
      { date: '2026-10-01', items: ['Drag shapes', 'Old splash screen'] },
      { date: '2026-10-08', items: ['Sound on match'] },
    ],
  }
  it('lists an item gone from every batch, under its old date', () => {
    const next = { ...live, shipped: [{ date: '2026-10-08', items: ['Drag shapes', 'Sound on match'] }] }
    const d = diffBriefs(live, next)
    expect(d.shipped_removed).toEqual(['2026-10-01: Old splash screen'])
  })
  it('does not list an item that only moved to another date', () => {
    const next = { ...live, shipped: [{ date: '2026-10-08', items: ['Drag shapes', 'Old splash screen', 'Sound on match'] }] }
    const d = diffBriefs(live, next)
    expect(d.shipped_removed).toEqual([])
    expect(d.shipped_added).toEqual([])
  })
  it('gives the same lists as deriveAskedFor for a patched brief', () => {
    const patch = { features: ['C'], drop: { features: ['A'] } }
    expect(diffBriefs(live, applyBriefPatch(live, patch).content)).toEqual(deriveAskedFor(live, patch))
  })
  it('a patch never removes a shipped item', () => {
    expect(deriveAskedFor(live, { shipped: [{ date: '2026-10-09', items: ['New'] }] }).shipped_removed).toEqual([])
  })
})
```

- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/asked-for.test.ts`. Expected: FAIL, `diffBriefs` is not exported.

- [ ] **Step 3: Implement.** Move the body of `deriveAskedFor` after its first line into `diffBriefs(live, next)`. Change the shipped comparison to item text across all batches: `shipped_added` is each `next` item whose text is in no `live` batch, as `"${batch.date}: ${item}"`; `shipped_removed` is each `live` item whose text is in no `next` batch, with its `live` date. Add `shipped_removed` to `AskedFor` (comment: always empty for a patch), to `ASKED_ORDER` right after `shipped_added`, and `shipped_removed: 'Shipped items removed'` to `askedLabels`. Update the comment above `AskedFor` ("twelve lists") to say thirteen and what the new one is for.

- [ ] **Step 4: Run** `npx vitest run lib/rounds`. Expected: PASS. An existing test that spells out a whole `AskedFor` object gains `shipped_removed: []`; that is the only edit allowed to existing tests here.

- [ ] **Step 5: Commit** `git commit -m "rounds: diffBriefs compares two briefs; shipped items removed"`

---

### Task 2: The curator's rewrite mode

**Files:**
- Modify: `lib/rounds/curator.ts`
- Test: `lib/rounds/__tests__/curator.test.ts`

**Interfaces:**
- Produces: `export type CuratorMode = 'patch' | 'rewrite'`
- Produces: `export const CURATOR_REWRITE_PREAMBLE: string`, `export const SUBMIT_REWRITE_TOOL: Anthropic.Tool`
- Produces: `buildCuratorSystemPrompt(memory: Record<MemoryName, string>, mode: CuratorMode = 'patch'): string`
- Produces: `callCurator(args: { client; projectId; memory; userContent; mode?: CuratorMode })`, default `'patch'`. Return type unchanged.

- [ ] **Step 1: Write the failing tests** in `curator.test.ts`

```ts
describe('rewrite mode', () => {
  it('patch mode is unchanged', () => {
    expect(CURATOR_PREAMBLE).toContain('this tool takes brief_patch only.')
    expect(buildCuratorSystemPrompt(EMPTY)).toBe(buildCuratorSystemPrompt(EMPTY, 'patch'))
  })
  it('the rewrite preamble asks for the whole brief and names the target', () => {
    expect(CURATOR_REWRITE_PREAMBLE).not.toContain('brief_patch only')
    expect(CURATOR_REWRITE_PREAMBLE).toContain('send the whole brief in `brief`')
    expect(CURATOR_REWRITE_PREAMBLE).toContain(`${BRIEF_WARN_CHARS.toLocaleString('en-US')} characters`)
    expect(buildCuratorSystemPrompt(EMPTY, 'rewrite').startsWith(CURATOR_REWRITE_PREAMBLE)).toBe(true)
  })
  it('the rewrite tool is submit_round with brief and no brief_patch', () => {
    const schema = SUBMIT_REWRITE_TOOL.input_schema as { properties: Record<string, any>; required: string[] }
    expect(SUBMIT_REWRITE_TOOL.name).toBe('submit_round')
    expect(schema.properties.brief_patch).toBeUndefined()
    expect(schema.required).toEqual(['brief', 'welcome_message', 'summary_for_builder'])
    expect(schema.properties.brief.required).toEqual([
      'problem', 'target_users', 'features', 'constraints', 'additional_context', 'decisions', 'open_risks',
    ])
    expect(Object.keys(schema.properties.brief.properties)).toEqual([
      'problem', 'target_users', 'features', 'constraints', 'additional_context', 'decisions', 'open_risks', 'shipped', 'queued',
    ])
    expect(schema.properties.brief.properties.drop).toBeUndefined()
    // Everything but the brief is the patch tool's own.
    const patchProps = (SUBMIT_ROUND_TOOL.input_schema as { properties: Record<string, unknown> }).properties
    for (const key of Object.keys(patchProps).filter((k) => k !== 'brief_patch')) {
      expect(schema.properties[key]).toEqual(patchProps[key])
    }
  })
  it('a rewrite call sends the rewrite tool and prompt', async () => {
    const { client, calls } = fakeClient(/* a submit_round answer, as the other tests build one */)
    await callCurator({ ...args(client), mode: 'rewrite' })
    expect(calls[0].tools).toEqual([SUBMIT_REWRITE_TOOL])
    expect(calls[0].system).toBe(buildCuratorSystemPrompt(EMPTY, 'rewrite'))
  })
})
```

Use the file's existing fake-client helper in the last test; its name and shape are in the file.

- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/curator.test.ts`. Expected: FAIL on the missing exports.

- [ ] **Step 3: Implement.** Build both preambles from the same three paragraphs so the shared text exists once; only the last sentence of the third paragraph differs. `CURATOR_PREAMBLE` must come out exactly as it is today. The rewrite sentence, exact copy (the number is `BRIEF_WARN_CHARS.toLocaleString('en-US')`, interpolated):

```
The <current_brief> block says the brief is over its size budget, so this round is a whole rewrite: send the whole brief in `brief`, every field, and no brief_patch. Fold the notes and the build reports into it as you rewrite. Trim it to at most 16,000 characters of compact JSON, so the rounds after this one have room: merge and drop as the curation guide says, the oldest shipped batches first. Never drop a decision still in force, an open risk that is not settled, or a queued item that has not shipped. Keep the topic text of every decision exactly as the brief has it. Copy each locked decision as it is; the app puts back any lock you change.
```

`SUBMIT_REWRITE_TOOL`: same name; description "Submit this round for the project: the whole brief, rewritten to fit its size budget, the welcome message the maker will see, and a short summary for the builder. Call it once."; properties are `SUBMIT_ROUND_TOOL`'s without `brief_patch`, plus `brief` first. `brief` reuses the patch tool's sub-schemas for `features`, `decisions`, `open_risks`, `shipped` and `queued` (their descriptions reworded from "to add" to the whole list), the four text fields described as "The whole text of this field; an empty string when there is nothing", no `drop`, and the `required` list in the test. `callCurator` picks the tool and prompt by `mode`.

- [ ] **Step 4: Run** `npx vitest run lib/rounds/__tests__/curator.test.ts`. Expected: PASS, the existing tests untouched.

- [ ] **Step 5: Commit** `git commit -m "rounds: the curator's rewrite mode (tool and preamble)"`

---

### Task 3: Check a rewrite the way the paste will apply it

**Files:**
- Modify: `lib/brief/apply-paste.ts` (new export; `applyBriefPaste` itself is not changed)
- Modify: `lib/rounds/validate.ts`
- Modify: `lib/rounds/types.ts` (`RoundFailCode`, `RewriteSummary`, `RoundDraft.rewrite`)
- Modify: `lib/copy.ts` (`rounds.failureReason`)
- Modify: `scripts/e2e-round-draft.mjs` (`FAIL_CODES` gains `rewrite_over_budget`)
- Create: `lib/rounds/__tests__/fixtures/over-budget.ts`
- Test: `lib/rounds/__tests__/validate.test.ts`, `lib/brief/__tests__/apply-paste.test.ts`

**Interfaces:**
- Consumes: `diffBriefs` (Task 1), `CuratorMode` (Task 2).
- Produces, in `lib/brief/apply-paste.ts`:

```ts
// What a stamped whole-brief paste of `content` would save over `prev`, without
// provenance stamps: validate, normalize, restore locks, carry risk owners.
export function wholeBriefDryRun(
  prev: BriefContent,
  content: unknown
): { ok: true; content: BriefContent } | { ok: false; error: string }
```

- Produces, in `lib/rounds/types.ts`:

```ts
export type RewriteCountKey = 'decisions' | 'features' | 'open_risks' | 'queued' | 'shipped_items'
export type RewriteSummary = {
  size_before: number // briefSizeChars of the live brief
  size_after: number // briefSizeChars of the brief the paste will save
  counts: Record<RewriteCountKey, { before: number; after: number }>
  // Topics of locked decisions the model's brief left out or reworded. The paste keeps them as they were.
  locks_restored: string[]
}
// RoundFailCode gains 'rewrite_over_budget'.
// RoundDraft gains: rewrite?: RewriteSummary | null   (missing on a draft stored before this; read as null)
```

- Produces: `validateSubmission(args)` takes `mode?: CuratorMode` (default `'patch'`). Its `ok: true` result gains `rewrite: RewriteSummary | null` (null in patch mode). Its failure `code` union gains `'rewrite_over_budget'`.
- Produces: fixture exports `overBudgetBrief: BriefContent` (above `BRIEF_CHAR_BUDGET` by filler features; one locked decision `{ topic: 'Payment', decision: 'Stripe only', locked: true }`, two unlocked decisions `Levels` and `Sounds`, one risk with owner `maker`, three shipped batches) and `rewrittenBrief: Record<string, unknown>` (a model's answer: under 16,000, the `Payment` decision left out, `Levels` kept with the same text, `Sounds` dropped, shipped merged to one batch).

- [ ] **Step 1: Write the fixture and the failing tests.** In `validate.test.ts`, with `base` being the file's existing argument helper plus `mode: 'rewrite'`, `liveBrief: overBudgetBrief` and `input: { brief: rewrittenBrief, welcome_message: 'Hi', summary_for_builder: 'S' }`:

```ts
describe('a rewrite', () => {
  it('stores the brief the paste will save, lock included', () => {
    const r = validateSubmission(base())
    if (!r.ok) throw new Error(r.message)
    const payload = JSON.parse(r.payload)
    expect(payload.brief_patch).toBeUndefined()
    expect(payload._prep_stamp).toEqual(stamp)
    expect(payload.brief.decisions[0]).toEqual({ topic: 'Payment', decision: 'Stripe only', locked: true })
    const parsed = parseNextConvoPayload(r.payload)
    expect(parsed.ok && parsed.value.mode).toBe('multi')
  })
  it('summarizes sizes, counts and the lock it put back', () => {
    const r = validateSubmission(base())
    if (!r.ok) throw new Error(r.message)
    expect(r.rewrite?.size_before).toBe(briefSizeChars(overBudgetBrief))
    expect(r.rewrite?.size_after).toBe(briefSizeChars(JSON.parse(r.payload).brief))
    expect(r.rewrite?.size_after).toBeLessThanOrEqual(BRIEF_CHAR_BUDGET)
    expect(r.rewrite?.counts.decisions).toEqual({ before: 3, after: 2 })
    expect(r.rewrite?.locks_restored).toEqual(['Payment'])
    expect(r.locksTouched).toEqual(['Payment'])
    expect(r.askedFor.decisions_dropped).toEqual(['Sounds'])
  })
  it('a lock the model reworded is restored and named', () => {
    const brief = { ...rewrittenBrief, decisions: [{ topic: 'Payment', decision: 'Any card', locked: true }] }
    const r = validateSubmission(base({ input: { ...base().input, brief } }))
    if (!r.ok) throw new Error(r.message)
    expect(JSON.parse(r.payload).brief.decisions[0].decision).toBe('Stripe only')
    expect(r.rewrite?.locks_restored).toEqual(['Payment'])
  })
  it('a lock copied as it is is not named', () => {
    const brief = { ...rewrittenBrief, decisions: [{ topic: 'Payment', decision: 'Stripe only', locked: true }] }
    const r = validateSubmission(base({ input: { ...base().input, brief } }))
    expect(r.ok && r.rewrite?.locks_restored).toEqual([])
  })
  it('removes a lock and provenance the model added', () => {
    const brief = {
      ...rewrittenBrief,
      decisions: [{ topic: 'Levels', decision: 'Three levels', locked: true, decided_at: '2020-01-01T00:00:00.000Z', contested: { proposed: 'x', reason: 'y' } }],
    }
    const r = validateSubmission(base({ input: { ...base().input, brief } }))
    if (!r.ok) throw new Error(r.message)
    const levels = JSON.parse(r.payload).brief.decisions.find((d: { topic: string }) => d.topic === 'Levels')
    expect(levels).toEqual({ topic: 'Levels', decision: 'Three levels' })
  })
  it('refuses a rewrite that is still over budget', () => {
    const r = validateSubmission(base({ input: { ...base().input, brief: overBudgetBrief } }))
    expect(r).toMatchObject({ ok: false, code: 'rewrite_over_budget' })
  })
  it('refuses an answer with no brief, an empty brief, or a brief_patch', () => {
    for (const input of [
      { welcome_message: 'Hi', summary_for_builder: 'S' },
      { brief: { problem: '', features: [] }, welcome_message: 'Hi', summary_for_builder: 'S' },
      { brief_patch: {}, welcome_message: 'Hi', summary_for_builder: 'S' },
    ]) {
      expect(validateSubmission(base({ input }))).toMatchObject({ ok: false, code: 'invalid_payload' })
    }
  })
  it('refuses a blank welcome', () => {
    expect(validateSubmission(base({ input: { ...base().input, welcome_message: ' ' } }))).toMatchObject({ ok: false, code: 'no_welcome' })
  })
  it('patch mode ignores a brief the model sent', () => {
    const r = validateSubmission(base({ mode: 'patch', input: { brief: rewrittenBrief, brief_patch: {}, welcome_message: 'Hi', summary_for_builder: 'S' } }))
    expect(r.ok && r.rewrite).toBeNull()
    expect(r.ok && JSON.parse(r.payload).brief).toBeUndefined()
  })
  it('does not change the live brief or the input', () => {
    const before = JSON.stringify([overBudgetBrief, rewrittenBrief])
    validateSubmission(base())
    expect(JSON.stringify([overBudgetBrief, rewrittenBrief])).toBe(before)
  })
})
```

In `apply-paste.test.ts`, one test with the file's existing Firestore fake: seed `overBudgetBrief` as the live brief, call `applyBriefPaste` with `{ content: rewrittenBrief, prep_stamp }`, and expect `briefWithoutProvenance(saved content)` to equal `wholeBriefDryRun(overBudgetBrief, rewrittenBrief).content`. This pins the dry run to the paste.

- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/validate.test.ts lib/brief/__tests__/apply-paste.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `wholeBriefDryRun`** in `apply-paste.ts` from the file's own `validateBriefContent`, `normalizeWholeBrief`, `restoreLocksOnPaste(prev.decisions, …)` and `carryRiskOwners(normalizeRisks(prev.open_risks), …)`. Return through `briefWithoutProvenance`.

- [ ] **Step 4: Implement the rewrite branch of `validateSubmission`.** Order: `input.brief` must be a plain object, else `invalid_payload` ("The answer has no whole brief."); strip `locked`, `contested`, `contest_dismissed`, `decided_at`, `decided_in_session`, `revised_at`, `revised_in_session` from every decision; `wholeBriefDryRun(liveBrief, stripped)`, its error is `invalid_payload`; welcome check as today; `briefSizeChars(dry) > BRIEF_CHAR_BUDGET` is `rewrite_over_budget` with message `The rewrite is N characters, over the budget of 20,000.` (numbers by `toLocaleString('en-US')`). The payload is `{ _payload_type, _prep_stamp, brief: dry, welcome_message, …optional config }`, run through `parseNextConvoPayload` (mode must be `multi`). `locks_restored`: each locked live decision whose topic (by `topicKey`) is missing from the model's decisions or whose `decision` text differs there. `askedFor` is `diffBriefs(liveBrief, dry)`. `shipped_items` counts items over all batches; `open_risks` counts entries. `previewLines`, `warnings`, `memory` and `curatorNotes` as in patch mode. Add `rewrite_over_budget: 'the rewritten brief was still over the size budget'` to `copy.rounds.failureReason`, and change `over_budget` there to `'the brief is over its size budget'` (stored drafts only).

- [ ] **Step 5: Run** `npx vitest run lib/rounds lib/brief`. Expected: PASS. `npm run type-check` shows every `Record<RoundFailCode, …>` satisfied.

- [ ] **Step 6: Commit** `git commit -m "rounds: validate a whole-brief rewrite by a dry run of the paste"`

---

### Task 4: The approval email of a rewrite round

**Files:**
- Modify: `lib/rounds/approval-email.ts`
- Modify: `lib/copy.ts` (`rounds.approval`)
- Test: `lib/rounds/__tests__/approval-email.test.ts`

**Interfaces:**
- Consumes: `RoundDraft.rewrite`, `RewriteSummary`, `RewriteCountKey` (Task 3).
- Produces: `buildApprovalEmail` reads `draft.rewrite`; its signature does not change. New copy keys under `copy.rounds.approval`, exact text:

```ts
subjectRewrite: (title: string, n: number, name: string) =>
  `Round ready, brief rewritten: ${title}, conversation ${n} for ${name}`,
firstLineRewrite: (kind: 'start' | 'remind', n: number, name: string) =>
  kind === 'start'
    ? `Approve replaces the whole brief with a shorter rewrite, starts conversation ${n} and emails ${name} the invitation.`
    : `Approve replaces the whole brief with a shorter rewrite, imports this round into conversation ${n} and emails ${name} a reminder.`,
// Sizes are character counts; `budget` is BRIEF_CHAR_BUDGET.
rewriteSize: (before: number, after: number, budget: number) =>
  `The brief was over its size budget of ${budget.toLocaleString('en-US')} characters, so the curator rewrote all of it: ${before.toLocaleString('en-US')} characters before, ${after.toLocaleString('en-US')} after.`,
rewriteCountLabels: {
  decisions: 'decisions', features: 'features', open_risks: 'open risks', queued: 'queued items', shipped_items: 'shipped items',
} satisfies Record<RewriteCountKey, string>,
// `parts` is one "label N to M" per kind, in rewriteCountLabels order.
rewriteCounts: (parts: string[]) => `Entries before and after: ${parts.join(', ')}.`,
rewriteChanges: 'What the rewrite changes (a reworded entry shows as one dropped and one new):',
rewriteLocksRestored: (topics: string[]) =>
  `Locked decisions the rewrite left out or reworded, kept as they were: ${topics.join(', ')}`,
```

- [ ] **Step 1: Write the failing tests** in `approval-email.test.ts`, from the file's existing pending-draft helper with `rewrite` set to `{ size_before: 20412, size_after: 14870, counts: { decisions: { before: 3, after: 2 }, features: { before: 30, after: 22 }, open_risks: { before: 1, after: 1 }, queued: { before: 4, after: 4 }, shipped_items: { before: 9, after: 5 } }, locks_restored: ['Payment'] }` and a payload that carries `brief`:

```ts
it('a rewrite round says so in the subject and first line', () => {
  const { subject, text } = buildApprovalEmail(rewriteInput())
  expect(subject).toBe('Round ready, brief rewritten: Shapes, conversation 2 for Danny')
  expect(text.startsWith('Approve replaces the whole brief with a shorter rewrite, starts conversation 2 and emails Danny the invitation.')).toBe(true)
})
it('gives the sizes, the counts and the heading, in that order, before the lists', () => {
  const { text } = buildApprovalEmail(rewriteInput())
  const size = text.indexOf('rewrote all of it: 20,412 characters before, 14,870 after.')
  const counts = text.indexOf('Entries before and after: decisions 3 to 2, features 30 to 22, open risks 1 to 1, queued items 4 to 4, shipped items 9 to 5.')
  const heading = text.indexOf('What the rewrite changes (a reworded entry shows as one dropped and one new):')
  expect(size).toBeGreaterThan(0)
  expect(counts).toBeGreaterThan(size)
  expect(heading).toBeGreaterThan(counts)
  expect(text).not.toContain('New from Danny:')
})
it('names the locks put back, and leaves the line out when there are none', () => {
  expect(buildApprovalEmail(rewriteInput()).text).toContain('Locked decisions the rewrite left out or reworded, kept as they were: Payment')
  expect(buildApprovalEmail(rewriteInput({ locks_restored: [] })).text).not.toContain('kept as they were')
})
it('lists shipped items removed', () => {
  const { text } = buildApprovalEmail(rewriteInput({}, { shipped_removed: ['2026-10-01: Old splash screen'] }))
  expect(text).toContain('Shipped items removed\n\n- 2026-10-01: Old splash screen')
})
it('a draft with no rewrite field reads as a patch round', () => {
  const input = pendingInput()
  delete (input.draft as { rewrite?: unknown }).rewrite
  delete (input.draft.asked_for as { shipped_removed?: unknown }).shipped_removed
  const { subject, text } = buildApprovalEmail(input)
  expect(subject.startsWith('Round ready: ')).toBe(true)
  expect(text).toContain('New from Danny:')
})
```

Match the helper names, title and maker name to what the file already uses.

- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/approval-email.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** When `draft.rewrite` is set: subject and first line from the rewrite keys; after the first line push `rewriteSize(…, BRIEF_CHAR_BUDGET)` and `rewriteCounts`; `rewriteChanges` in place of `newFrom(name)`; `rewriteLocksRestored` in block 6 when the list is not empty. Everything else is the existing code path. `approvalPageText`, `approvalLinkLabels` and `approvalEmailHtml` are not touched.

- [ ] **Step 4: Run** `npx vitest run lib/rounds`. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "rounds: the approval email of a rewrite round"`

---

### Task 5: Drafting picks the mode

**Files:**
- Modify: `lib/rounds/draft.ts`
- Test: `lib/rounds/__tests__/draft.test.ts`

**Interfaces:**
- Consumes: `callCurator({ …, mode })` (Task 2), `validateSubmission({ …, mode })` and its `rewrite` (Task 3), the email (Task 4).
- Produces: a pending draft carries `rewrite: RewriteSummary | null`; `draftBase` sets `rewrite: null`. The `round_draft_created` log line gains `mode: 'patch' | 'rewrite'`.

- [ ] **Step 1: Change the existing over-budget test and add the new ones.** The existing test "over budget makes no model call" (find it by `over_budget`) is replaced; this is the one existing test this task may edit.

```ts
it('an over-budget brief is drafted as a rewrite', async () => {
  buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
  validateSubmission.mockReturnValue(okValidation({ rewrite: REWRITE }))
  const { client, calls } = fakeClient(rewriteAnswer)
  const res = await draftRound(db, 'p1', { trigger: 'manual', now: NOW, client })
  expect(res.body.state).toBe('pending')
  expect(calls[0].tools[0]).toBe(SUBMIT_REWRITE_TOOL)
  expect(validateSubmission.mock.calls[0][0].mode).toBe('rewrite')
  const draft = await storedDraft(res.body.draft_id)
  expect(draft.rewrite).toEqual(REWRITE)
  expect(draft.error).toBeNull()
})
it('a brief under budget is drafted as a patch, with rewrite null', async () => {
  // the file's default prep
  const res = await draftRound(db, 'p1', { trigger: 'manual', now: NOW, client: fakeClient(goodAnswer).client })
  expect(validateSubmission.mock.calls[0][0].mode).toBe('patch')
  expect((await storedDraft(res.body.draft_id)).rewrite).toBeNull()
})
it('a rewrite still over budget fails with its cost and leaves nothing pending', async () => {
  buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
  validateSubmission.mockReturnValue({ ok: false, code: 'rewrite_over_budget', message: 'The rewrite is 21,000 characters, over the budget of 20,000.' })
  const res = await draftRound(db, 'p1', { trigger: 'cron', now: NOW, client: fakeClient(rewriteAnswer).client })
  expect(res.body).toMatchObject({ state: 'failed', code: 'rewrite_over_budget' })
  const draft = await storedDraft(res.body.draft_id)
  expect(draft.cost_usd).toBeGreaterThan(0)
  expect((await project()).round_draft_pending_id ?? null).toBeNull()
  expect(sendRoundEmail).toHaveBeenCalledTimes(1) // the cron's failure email
})
it('no brief still stops before any model call', async () => {
  buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'no_brief', currentBrief: null }))
  const { client, calls } = fakeClient(goodAnswer)
  const res = await draftRound(db, 'p1', { trigger: 'manual', now: NOW, client })
  expect(res.body.code).toBe('no_brief')
  expect(calls).toHaveLength(0)
})
```

`okValidation`, `storedDraft`, `project` and `fakeClient` stand for the file's own helpers; use the names it has. `REWRITE` is the summary object of Task 4's tests.

- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/draft.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** In `makeDraft`: delete the `over_budget` failure; `const mode: CuratorMode = prep.sizeMode === 'over_budget' ? 'rewrite' : 'patch'`; pass it to `callCurator` and `validateSubmission`; set `rewrite: checked.rewrite` on the draft; add `mode` to the `round_draft_created` line. Update the comment at the two "stop before any model call" checks, and `prep-server.ts`'s comment on `sizeMode` ("'over_budget' makes the round a rewrite").

- [ ] **Step 4: Run** `npx vitest run lib/rounds`. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "rounds: an over-budget brief is drafted as a rewrite"`

---

### Task 6: Approve applies a whole brief

**Files:**
- Modify: `lib/rounds/approve.ts` (`readAndParse`, `saveBrief`, the call between them)
- Test: `lib/rounds/__tests__/approve.test.ts`

**Interfaces:**
- Consumes: a draft payload of mode `multi` (Task 3).
- Produces: `readAndParse`'s ready result is `{ kind: 'ready'; brief: { patch: Record<string, unknown> } | { content: BriefContent }; projectUpdate }`. `saveBrief(ctx, draft, brief)` spreads `brief` into the `applyBriefPaste` input beside `prep_stamp: draft.stamp, force: false`.

- [ ] **Step 1: Write the failing tests** in `approve.test.ts`, with the file's own draft and mock helpers. If the file mocks `applyBriefPaste`, assert on its argument; if it runs the real one, assert on the saved brief.

```ts
it('a rewrite draft is pasted as a whole brief with the draft stamp', async () => {
  const draftId = await seedPending({ payload: rewritePayload })   // { _payload_type, _prep_stamp, brief: {...}, welcome_message }
  const res = await approveRound(db, draftId, opts)
  expect(res.body.state).toBe('applied')
  const input = applyBriefPaste.mock.calls[0][2]
  expect(input.content).toEqual(JSON.parse(rewritePayload).brief)
  expect(input.patch).toBeUndefined()
  expect(input.prep_stamp).toEqual(stamp)
  expect(input.force).toBe(false)
})
it('a patch draft is still pasted as a patch', async () => {
  const draftId = await seedPending({})
  await approveRound(db, draftId, opts)
  const input = applyBriefPaste.mock.calls[0][2]
  expect(input.patch).toBeDefined()
  expect(input.content).toBeUndefined()
})
it('a stale whole-brief paste closes the draft as stale', async () => {
  applyBriefPaste.mockResolvedValueOnce({ ok: false, status: 409, body: { error: 'stale_prep' } })
  const res = await approveRound(db, await seedPending({ payload: rewritePayload }), opts)
  expect(res.status).toBe(409)
  expect(res.body.error ?? res.body.state).toBe('stale')
})
it('a bare brief with no payload type is still refused', async () => {
  const res = await approveRound(db, await seedPending({ payload: JSON.stringify({ problem: 'P' }) }), opts)
  expect(res.body.state).toBe('apply_failed')
})
```

Read the last two expectations against how the file's existing stale and invalid tests assert, and match them.

- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/approve.test.ts`. Expected: FAIL (a `multi` payload is refused as `invalid_payload`).

- [ ] **Step 3: Implement.** `readAndParse` accepts `patch` and `multi`; `brief-only` stays invalid with the existing message shape. `saveBrief` takes the union. Nothing after the save changes.

- [ ] **Step 4: Run** `npx vitest run lib/rounds`. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "rounds: approve applies a rewrite as a whole-brief paste"`

---

### Task 7: The preview check, the docs, and the gates

**Files:**
- Create: `scripts/e2e-round-rewrite.mjs`
- Modify: `docs/runbooks.md` ("Round drafts: the daily check"), `docs/data-model.md` (`round_drafts`: the `rewrite` field and the new fail code), `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md` (one dated line under "What is not in scope" pointing at the new spec), `docs/changelog.md` (prepend), `CLAUDE.md` (Next Steps: one Watch line)

**Interfaces:**
- Consumes: everything above, through `POST /api/rounds`, `GET /api/rounds/[id]` and the `/rounds/[id]?approve=1` page.

- [ ] **Step 1: Write `scripts/e2e-round-rewrite.mjs`**, modelled on `scripts/e2e-round-draft.mjs` (same login helper, same test-cast speaker, same cleanup in `finally`, same PASS, WARN, FAIL and SKIP printing, a header comment in the same style with the cost: one curator call). Steps and grades:
  1. Create a throwaway brief by Import JSON: maker at an example.com address, and a whole brief built in the script that is above 20,000 characters by `JSON.stringify(brief).length`: about 90 filler features with near-duplicates, eight dated shipped batches, six queued items, two unlocked decisions and one `{ topic: 'Payment', decision: 'Stripe only', locked: true }`. Grade: the live brief from `GET /api/briefs` is above 20,000. The script counts size as the app does (`briefSizeChars`): compact `JSON.stringify` of the content after removing `decided_at`, `decided_in_session`, `revised_at` and `revised_in_session` from every decision. Step 5 counts the same way.
  2. One chat message from the speaker that asks for one new thing ("Please add a mute button"), then `POST /api/briefs/notes`. SKIP the rest when the note writer writes no note.
  3. `POST /api/rounds`. Grade: 200, `state: 'pending'`. A `failed` draft prints its code and message and FAILs.
  4. `GET /api/rounds/<id>`. Grades: the payload parses, has `brief` and no `brief_patch`; `rewrite.size_before` above 20,000; `rewrite.size_after` at or under 20,000 (WARN when above 16,000); the payload's `Payment` decision is `Stripe only` with `locked: true`; the email subject starts "Round ready, brief rewritten:" and its text holds "characters before"; print the email text and `rewrite`.
  5. Open `/rounds/<id>?approve=1` in the logged-in page. Grades: the draft is `applied`; the live brief is one version up; its compact size is at or under 20,000; the `Payment` lock is word for word and locked; the note is folded; `result.step` is `start` with conversation 2 (`none` passes with a WARN, as in the model script); the maker email was suppressed.
  6. Open the link again: the same result, no conversation 3.
  7. Delete the brief.

- [ ] **Step 2: Write the docs.** Runbook: what a rewrite round is, that `rewrite_over_budget` means the curator did not trim enough (press "Draft the round now" once; if it fails again, a compaction by hand through the full prep still works), and that `round_draft_created` now carries `mode`. CLAUDE.md Watch line: "Rewrite round (PR N): the first L6 draft after the brief passes 20,000 is a rewrite, not a failure email; read its counts and the Decisions dropped list before approving. Spec: `docs/superpowers/specs/2026-12-09-round-rewrite-over-budget-design.md`." Remove from Next Steps the remark that the next round "may need a compaction".

- [ ] **Step 3: Run the gates** in the worktree, in this order: `npm run build`, `npm run type-check`, `npm run lint`, `npm test`. Expected: all four clean. Also `node --check scripts/e2e-round-rewrite.mjs`.

- [ ] **Step 4: Commit, push, open the PR**, then put the branch on preview: `git push origin HEAD:preview --force`.

- [ ] **Step 5: Preview pass.** The script needs `op run`, so Nico runs it. Give him one command that writes its output to a git-ignored file, per the repo's convention, and read the file. Expected: ALL PASS. Read the `round.curate` duration in the preview logs against the 240-second deadline and record it in the PR.

- [ ] **Step 6: After the last fix,** a whole-branch review on Opus, then merge on Nico's word.
