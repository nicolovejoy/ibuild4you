# Make a Failed Round Draft Legible Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One grep of the production log answers "how far over was the failed rewrite" and "was I told".

**Architecture:** The validator already computes the rewrite's size; it hands the three numbers back on its `rewrite_over_budget` verdict. `recordFailure` stores them on the failed draft, logs them, and passes them to the failure email. `sendFailureEmail` reports what happened to the mail, `draftRound` puts that in its answer, and the cron counts it.

**Tech Stack:** TypeScript, Next.js App Router, Firestore Admin SDK, vitest (fake Firestore in `lib/integration/__tests__/fake-firestore`).

**Spec:** `docs/superpowers/plans/2026-12-13-next-session-proposal.md`, track 2. Background: `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md`, `docs/superpowers/specs/2026-12-09-round-rewrite-over-budget-design.md`.

## What the code says (read 2026-12-13)

- `validateRewrite` (`lib/rounds/validate.ts`) computes `sizeAfter` and, on over budget, returns `{ ok: false, code, message }`. The size is only inside `message`. `size_before` is computed only on the success path.
- `recordFailure` (`lib/rounds/draft.ts:444`) logs `round_draft_failed` with `project_id`, `draft_id`, `code`, `cost_usd`. It does not know the mode: `mode` is a local of `makeDraft`, decided after the `no_brief` check.
- `sendFailureEmail` (`lib/rounds/draft.ts:484`) returns nothing and logs only `round_draft_failure_email_failed` (without `draft_id`). `sendRoundEmail` answers `'sent' | 'suppressed'`.
- The failure email's text is in `lib/copy.ts`, `copy.rounds.failure*` ("Builder side, English only"). No French twin.
- `round_cron_done` is logged by the route (`app/api/cron/round-drafts/route.ts`) by spreading `RoundCronSummary`, so a new summary field reaches the log with no route change.
- The only UI that shows a failed draft is `components/builder/RoundDraftLine.tsx`, which prints the answer's `message` sentence. That sentence already holds the size and is not changed.

## Global Constraints

- No behaviour change beyond the four items: no retry, no trimming, no budget change. The failure email goes on cron failures only. `round_draft_failed_key` is written exactly as now.
- The validator's `message` sentence is not reworded (the Brief tab shows it).
- Logs carry numbers, codes and ids only. Never a brief word, an email text or an address.
- A number that is not known is left out of the log line and of the document. Never `0`, `null` or `undefined` as a stand-in (Firestore refuses `undefined`).
- Exact names:
  - Type `RewriteFailSizes = { size_before: number; size_after: number; budget: number }` in `lib/rounds/types.ts`.
  - Draft field `error.sizes` (type `RewriteFailSizes`, optional).
  - Log `round_draft_failed`: `project_id`, `draft_id`, `code`, `cost_usd`, plus `mode` (`'patch' | 'rewrite'`) when the mode was decided, plus flat `size_before`, `size_after`, `budget` when the failure carries sizes.
  - Log `round_draft_failure_email_sent`: `project_id`, `draft_id`, `code`, `recipients` (a count).
  - Log `round_draft_failure_email_suppressed`: `project_id`, `draft_id`.
  - Log `round_draft_failure_email_failed` (existing): gains `draft_id`.
  - `draftRound` answer body, failed draft: `failure_emailed: true` only when the mail was really sent; the key is absent otherwise.
  - `RoundCronSummary.failure_emailed` (number), so `round_cron_done` carries `failure_emailed` beside `emailed`.
  - Copy `copy.rounds.failureRewriteSizes(before, after, budget)`.
- All reader-facing text is in `lib/copy.ts`. Plain statement, no praise, no exclamation mark (`lib/agent/outbound-rules.ts`). English only, as the rest of `copy.rounds`.
- TDD: the failing test first, in the existing files under `lib/rounds/__tests__/`. Test numbers are made up (22638, 21000, 20000). `lib/rounds/__tests__/fixtures/real-round.ts` is not touched.
- No `Project` or client-persisted shape changes, so `PERSIST_BUSTER` stays. No UI change.
- Never read `.env*` files (except `.tpl`), keys or credentials.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Do not push.

## Review Focus

1. A `rewrite_over_budget` failure with no sizes (an old verdict shape, a mocked validator): the log line has no `size_*` or `budget` key, the stored `error` has no `sizes` key, and the email has no size paragraph and no "undefined" or "NaN". Tests in Tasks 2 and 3.
2. A rewrite-mode failure of another code (`model_failed`, `no_welcome`): `mode: 'rewrite'` and no size fields. Test in Task 2.
3. A manual press that fails over budget: sizes are stored and logged, no email, no `round_draft_failure_email_*` line, no `failure_emailed` in the answer. Test in Task 4.
4. A suppressed send (preview, or no Resend key): logged as suppressed, not as sent, and not counted. Tests in Task 4.
5. `no_brief`: no `mode` key at all (the mode was never decided). Test in Task 2.

---

### Task 1: The validator hands back the sizes

**Files:**
- Modify: `lib/rounds/types.ts`
- Modify: `lib/rounds/validate.ts` (the `RoundValidation` failure variant; `validateRewrite`, the over-budget return)
- Test: `lib/rounds/__tests__/validate.test.ts`

**Interfaces:**
- Produces: `RewriteFailSizes` (exported from `lib/rounds/types.ts`); `RoundValidation`'s `ok: false` variant gains `sizes?: RewriteFailSizes`, set only with code `rewrite_over_budget`.

- [ ] **Step 1: Write the failing tests**

In the rewrite `describe`, beside "refuses a rewrite that is still over budget" (import `BRIEF_CHAR_BUDGET` from `@/lib/agent/brief-size`):

```ts
it('an over-budget refusal carries both sizes and the budget as numbers', () => {
  const r = validateSubmission(base({ input: { ...base().input, brief: overBudgetBrief } }))
  if (r.ok) throw new Error('expected a refusal')
  expect(r.sizes).toEqual({
    size_before: briefSizeChars(overBudgetBrief),
    size_after: expect.any(Number),
    budget: BRIEF_CHAR_BUDGET,
  })
  expect(r.sizes!.size_after).toBeGreaterThan(BRIEF_CHAR_BUDGET)
  // The sentence is unchanged and agrees with the number.
  expect(r.message).toContain(r.sizes!.size_after.toLocaleString('en-US'))
})

it('a refusal for another reason carries no sizes', () => {
  const r = validateSubmission(base({ input: { welcome_message: 'Hi', summary_for_builder: 'S' } }))
  expect(r.ok).toBe(false)
  expect('sizes' in r).toBe(false)
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/validate.test.ts`
Expected: FAIL, `r.sizes` is undefined (and a type error on `sizes`).

- [ ] **Step 3: Implement**

`lib/rounds/types.ts`, after `RewriteSummary`:

```ts
// The numbers of a rewrite that was refused for its size. Characters, by
// briefSizeChars; `budget` is BRIEF_CHAR_BUDGET as it stood at the time.
export type RewriteFailSizes = { size_before: number; size_after: number; budget: number }
```

`lib/rounds/validate.ts`: add `sizes?: RewriteFailSizes` to the `ok: false` variant, with a comment that only `rewrite_over_budget` sets it. In `validateRewrite`, the over-budget return adds `sizes: { size_before: briefSizeChars(liveBrief), size_after: sizeAfter, budget: BRIEF_CHAR_BUDGET }`. The `message` line stays as it is.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds/__tests__/validate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds/types.ts lib/rounds/validate.ts lib/rounds/__tests__/validate.test.ts
git commit -m "feat(rounds): an over-budget rewrite verdict carries its sizes"
```

---

### Task 2: The failed draft stores the sizes and the log line carries them

**Files:**
- Modify: `lib/rounds/types.ts` (`RoundDraft.error`)
- Modify: `lib/rounds/draft.ts` (`Failure`, the three `recordFailure` calls after the mode is decided, `recordFailure`)
- Modify: `docs/data-model.md` (the `round_drafts` line)
- Test: `lib/rounds/__tests__/draft.test.ts`

**Interfaces:**
- Consumes: `RewriteFailSizes`, `RoundValidation.sizes` (Task 1).
- Produces: `RoundDraft.error.sizes?: RewriteFailSizes`; the `Failure` type (private to `draft.ts`) gains `mode?: CuratorMode` and `sizes?: RewriteFailSizes`, which Tasks 3 and 4 read.

- [ ] **Step 1: Write the failing tests**

In `describe('draftRound: failures before the model')`. A helper at the top of the file, beside `events`:

```ts
const failedEvent = () => events().find((e) => e.event === 'round_draft_failed')!
const SIZES = { size_before: 22638, size_after: 21000, budget: 20000 }
```

```ts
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
```

Also one test in `describe('draftRound: failures after the model')` that an answer with no tool call in rewrite mode logs `{ code: 'model_failed', mode: 'rewrite' }` (copy the set-up of "an answer with no tool call is model_failed", with `prep({ sizeMode: 'over_budget' })`).

If `seedProject()` a second time does not reset the day's call count in this file's fake, split the last test in two.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/draft.test.ts`
Expected: FAIL, the event has no `mode` and the draft's `error` has no `sizes`.

- [ ] **Step 3: Implement**

- `lib/rounds/types.ts`: `error: { code: RoundFailCode; message: string; unmatched?: Record<string, string[]>; sizes?: RewriteFailSizes } | null`, with a comment: set only for `rewrite_over_budget`; a draft stored before 2026-12-13 has the size only in `message`.
- `lib/rounds/draft.ts`, `Failure`: add `mode?: CuratorMode` ("unset when the failure came before the mode was decided: `no_brief`") and `sizes?: RewriteFailSizes`.
- `makeDraft`: the `model_failed` call, the `invalid_payload` catch and the `!checked.ok` call each pass `mode`; the `!checked.ok` call also passes `sizes: checked.sizes`. The `no_brief` call is unchanged.
- `recordFailure`: `error` gains `...(failure.sizes ? { sizes: failure.sizes } : {})`, as `unmatched` is done. The log call becomes:

```ts
log('round_draft_failed', {
  project_id: projectId,
  draft_id: draftRef.id,
  code: failure.code,
  cost_usd: draft.cost_usd,
  // Left out when not known: a missing number must not read as zero.
  ...(failure.mode ? { mode: failure.mode } : {}),
  ...(failure.sizes ?? {}),
})
```

- `docs/data-model.md`, `round_drafts`: change `error { code, message, unmatched? }` to `error { code, message, unmatched?, sizes? }` and add after it: "`sizes { size_before, size_after, budget }` is set only with `rewrite_over_budget`: `briefSizeChars` of the live brief and of the refused rewrite, and the budget at the time; type `RewriteFailSizes`; a failed draft stored before 2026-12-13 has the size only in `message`". In the states sentence, leave the `rewrite_over_budget` wording.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds/__tests__/draft.test.ts`
Expected: PASS, the older tests included.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds/types.ts lib/rounds/draft.ts lib/rounds/__tests__/draft.test.ts docs/data-model.md
git commit -m "feat(rounds): a failed draft stores and logs its mode and sizes"
```

---

### Task 3: The failure email states both sizes and the budget

**Files:**
- Modify: `lib/copy.ts` (`copy.rounds`, after `failureReason`)
- Modify: `lib/rounds/failure-email.ts`
- Modify: `lib/rounds/draft.ts` (`sendFailureEmail`: one more argument to the builder)
- Test: `lib/rounds/__tests__/failure-email.test.ts`, `lib/rounds/__tests__/draft.test.ts`

**Interfaces:**
- Consumes: `RewriteFailSizes` (Task 1), `Failure.sizes` (Task 2).
- Produces: `RoundFailureEmailInput.sizes?: RewriteFailSizes`; `copy.rounds.failureRewriteSizes(before: number, after: number, budget: number): string`.

- [ ] **Step 1: Write the failing tests**

`failure-email.test.ts`:

```ts
it('gives both sizes and the budget for rewrite_over_budget', () => {
  const { text } = buildRoundFailureEmail({
    ...base,
    code: 'rewrite_over_budget',
    message: 'x',
    sizes: { size_before: 22638, size_after: 21400, budget: 20000 },
  })
  expect(text).toContain(
    'The brief was 22,638 characters before the rewrite and 21,400 after it. The budget is 20,000, so the rewrite is 1,400 over.'
  )
  // Reason first, sizes second, link last.
  const parts = text.split('\n\n')
  expect(parts).toHaveLength(3)
  expect(parts[0]).toContain('the rewritten brief was still over the size budget')
  expect(parts[2]).toBe('https://ibuild4you.com/projects/shapes-game?tab=brief')
})

it('says nothing about sizes when it has none, or for another code', () => {
  const none = buildRoundFailureEmail({ ...base, code: 'rewrite_over_budget', message: 'x' })
  const other = buildRoundFailureEmail({
    ...base,
    code: 'model_failed',
    message: 'x',
    sizes: { size_before: 1, size_after: 2, budget: 3 },
  })
  for (const { text } of [none, other]) {
    expect(text.split('\n\n')).toHaveLength(2)
    expect(text).not.toMatch(/undefined|NaN|characters/)
  }
})
```

Stub `NEXT_PUBLIC_APP_URL` to `''` in the first, as the file's first test does. Add `'rewrite_over_budget'` to the `codes` list of the last test in the file (it is missing there today).

`draft.test.ts`, in the over-budget test added in Task 2, after the run:

```ts
expect((sendRoundEmail.mock.calls[0] as unknown[])[1]).toMatchObject({
  text: expect.stringContaining('22,638 characters before the rewrite and 21,000 after it'),
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/failure-email.test.ts lib/rounds/__tests__/draft.test.ts`
Expected: FAIL, the text has two paragraphs and no sizes.

- [ ] **Step 3: Implement**

`lib/copy.ts`, in `rounds`, after `failureReason`:

```ts
// The second paragraph of a rewrite_over_budget failure email. Characters.
failureRewriteSizes: (before: number, after: number, budget: number) =>
  `The brief was ${before.toLocaleString('en-US')} characters before the rewrite and ${after.toLocaleString('en-US')} after it. The budget is ${budget.toLocaleString('en-US')}, so the rewrite is ${(after - budget).toLocaleString('en-US')} over.`,
```

`lib/rounds/failure-email.ts`: `sizes?: RewriteFailSizes` on the input ("for rewrite_over_budget: the sizes the check measured"); when `code === 'rewrite_over_budget' && sizes`, push `copy.rounds.failureRewriteSizes(sizes.size_before, sizes.size_after, sizes.budget)` after the reason paragraph and before the link.

`lib/rounds/draft.ts`, `sendFailureEmail`: pass `sizes: failure.sizes` to `buildRoundFailureEmail`.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds/__tests__/failure-email.test.ts lib/rounds/__tests__/draft.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/copy.ts lib/rounds/failure-email.ts lib/rounds/draft.ts lib/rounds/__tests__/failure-email.test.ts lib/rounds/__tests__/draft.test.ts
git commit -m "feat(rounds): the over-budget failure email states both sizes and the budget"
```

---

### Task 4: Say whether the failure email went, and count it in the run

**Files:**
- Modify: `lib/rounds/draft.ts` (`recordFailure`, `sendFailureEmail`)
- Modify: `lib/rounds/cron.ts` (`RoundCronSummary`, the initial summary, the failed branch of `checkProject`)
- Test: `lib/rounds/__tests__/draft.test.ts`, `lib/rounds/__tests__/cron.test.ts`, `app/api/cron/round-drafts/__tests__/route.test.ts`

**Interfaces:**
- Consumes: `Failure` (Task 2).
- Produces: `sendFailureEmail(db, projectId, draftId, project, failure): Promise<'sent' | 'suppressed' | 'failed'>` (private); the failed answer body's optional `failure_emailed: true`; `RoundCronSummary.failure_emailed: number`.

- [ ] **Step 1: Write the failing tests**

`draft.test.ts` (`eventsNamed` as in `cron.test.ts`: `(name) => events().filter((e) => e.event === name)`):

```ts
describe('draftRound: the failure email is accounted for', () => {
  const overBudget = () => {
    buildPrepForProject.mockResolvedValue(prep({ sizeMode: 'over_budget' }))
    validateSubmission.mockReturnValue({ ok: false, code: 'rewrite_over_budget', message: 'x', sizes: SIZES })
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
      { event: 'round_draft_failure_email_suppressed', project_id: 'p1', draft_id: r.body.draft_id },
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
    expect(events().filter((e) => String(e.event).startsWith('round_draft_failure_email_'))).toEqual([])
    expect(failedEvent()).toMatchObject(SIZES)
  })

  it('no log line of a failed draft holds an address', async () => {
    overBudget()
    await run(answering(rewriteAnswer).client, 'cron')
    expect(logs.join('\n')).not.toContain('@')
  })
})
```

`cron.test.ts`:

```ts
it('counts a failure email that went, apart from approval emails', async () => {
  seedProject('p1')
  mockDraftRound.mockResolvedValue({
    status: 200,
    body: { state: 'failed', code: 'rewrite_over_budget', failure_emailed: true },
  })
  const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
  expect(summary).toMatchObject({ failed: 1, failure_emailed: 1, emailed: 0 })
})

it('a failed draft whose email did not go is not counted as told', async () => {
  seedProject('p1')
  mockDraftRound.mockResolvedValue({ status: 200, body: { state: 'failed', code: 'model_failed' } })
  const summary = await runRoundDraftsCron(fake.db, { now: NOW, client })
  expect(summary).toMatchObject({ failed: 1, failure_emailed: 0 })
})
```

Add `failure_emailed: 0` to the `toEqual` summary in "drafts when the conditions hold", and to `SUMMARY` in `app/api/cron/round-drafts/__tests__/route.test.ts`. In the route test, where the 200 case is checked, add an assertion that the logged `round_cron_done` line (the `console.log` spy's argument, parsed) has `failure_emailed: 0` and `emailed: 0`; if that file has no such spy read today, read `vi.mocked(console.log).mock.calls`.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/draft.test.ts lib/rounds/__tests__/cron.test.ts app/api/cron/round-drafts/__tests__/route.test.ts`
Expected: FAIL, no `round_draft_failure_email_sent` event and no `failure_emailed`.

- [ ] **Step 3: Implement**

`lib/rounds/draft.ts`:
- `sendFailureEmail` takes `draftId` and returns `'sent' | 'suppressed' | 'failed'`. After `sendRoundEmail` answers `'sent'` it logs `round_draft_failure_email_sent` with `project_id`, `draft_id`, `code: failure.code`, `recipients: to.length`; on `'suppressed'` it logs `round_draft_failure_email_suppressed` with `project_id`, `draft_id`. The catch adds `draft_id` to the existing line and returns `'failed'`. Its `error` text stays as it is (`sendRoundEmail` already keeps addresses out of what it throws).
- `recordFailure`: `const mailed = ctx.trigger === 'cron' && (await sendFailureEmail(...)) === 'sent'`; the body gains `...(mailed ? { failure_emailed: true } : {})`. Nothing else in the answer changes.

`lib/rounds/cron.ts`:
- `RoundCronSummary`: `failure_emailed: number // failure emails that really went (draftRound sends them); not in \`emailed\``. Reword the `emailed` comment to say "approval emails only".
- Initial summary: `failure_emailed: 0`.
- In the `state === 'failed'` branch: `if (result.body.failure_emailed === true) summary.failure_emailed++`.

The route needs no change: it spreads the summary into `round_cron_done`.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds app/api/cron/round-drafts app/api/rounds`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds/draft.ts lib/rounds/cron.ts lib/rounds/__tests__/draft.test.ts lib/rounds/__tests__/cron.test.ts app/api/cron/round-drafts/__tests__/route.test.ts
git commit -m "feat(rounds): log a sent failure email and count it in round_cron_done"
```

---

### Task 5: Runbook, then the whole check

**Files:**
- Modify: `docs/runbooks.md` ("Round drafts: the daily check", the event list; "Round drafts: a rewrite round")

- [ ] **Step 1: The event list ("Other events")**

- `round_cron_done`: add `failure_emailed` to the field list, and one sentence: "`emailed` counts approval emails only; `failure_emailed` counts failure emails that really went."
- New lines, in the list's style:
  - `round_draft_failed` (both triggers): a failed draft was stored. Carries `project_id`, `draft_id`, `code`, `cost_usd`; `mode` (`patch` or `rewrite`) unless the code is `no_brief`; and for `rewrite_over_budget`, `size_before`, `size_after` and `budget` in characters. A missing field means not known, never zero. The same three numbers are on the draft as `error.sizes`.
  - `round_draft_failure_email_sent` (cron only): the failure email went. Carries `project_id`, `draft_id`, `code` and `recipients`, a count.
  - `round_draft_failure_email_suppressed`: nothing was sent because `FEEDBACK_NOTIFY_SUPPRESS` is on (preview) or there is no Resend key. On production it means the key is missing.
  - `round_draft_failure_email_failed`: looking up the owners or the send threw. Carries `project_id`, `draft_id` and the error name.
- A short paragraph after the list, "A failed draft: how far over, and was I told", with one command in the form "Prod diagnostics" already uses (a named window around the 14:00 UTC run; no backslash, no `<`):

```
vercel logs -e production --since 2026-12-13T13:55:00Z --until 2026-12-13T14:15:00Z -n 500 | grep -E 'round_draft_failed|round_draft_failure_email_|round_cron_done'
```

  and how to read it: `size_after` minus `budget` is how far over; a `round_draft_failure_email_sent` line with the same `draft_id` (and `failure_emailed: 1` in `round_cron_done`) means the mail went; a manual press sends no failure email, so it has no email line.

- [ ] **Step 2: "Round drafts: a rewrite round"**

Replace "(the failure email says the rewritten brief was still over the size budget)" with "(the failure email gives the size before, the size the rewrite reached and the budget; the log line and the draft's `error.sizes` hold the same numbers)". Add after the `round_draft_created` sentence: "`round_draft_failed` carries `mode` too." Add the rule the paragraph lacks: "The daily check does not draft again for the same input after a failure (`same_failed_input`); a press of Draft the round now still does."

- [ ] **Step 3: The whole check, in this worktree**

Run, in order:

```bash
export NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1
npm run build
npm run type-check
npm run lint
npm test
```

Expected: each ends clean. Build before type-check (a fresh worktree has no `.next/types`; build skips test files). A `next/font` error in `app/layout.tsx` is a failed font fetch: run the build again.

- [ ] **Step 4: Check the names**

Run: `grep -rnE "round_draft_failure_email_(sent|suppressed|failed)|failure_emailed|size_after" lib/rounds/draft.ts lib/rounds/cron.ts docs/runbooks.md docs/data-model.md`
Expected: every name in Global Constraints appears in the code and in the runbook, spelled the same.

- [ ] **Step 5: Commit**

```bash
git add docs/runbooks.md
git commit -m "docs: runbook for reading a failed round draft from the log"
```

## Left out, on purpose

- The Brief tab's failed line (`RoundDraftLine`) keeps showing the validator's sentence, which already has the size. No UI change.
- `size_before` for rewrite failures other than `rewrite_over_budget`. The three numbers travel together or not at all.
- `CLAUDE.md` Next Steps and `docs/changelog.md`: session-end housekeeping (proposal track 7).
- A draft that failed before this ships keeps its size only in `error.message`. No backfill.
