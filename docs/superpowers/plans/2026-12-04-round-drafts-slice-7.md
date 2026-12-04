# Round drafts, slice 7: the daily check and the switch — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Once a morning, for each brief with the switch on, the app drafts the next round when the maker has answered and something is new, and mails the approval email. The switch is a script, off by default.

**Architecture:** A pure function decides, from values already read, whether a brief gets a draft today and why not. A runner reads those values for each switched-on brief, closes a pending draft that no longer fits, mails an approval email that never went, and otherwise calls the existing `draftRound` with `trigger: 'cron'`. A thin cron route wraps the runner. `sendApprovalEmail` gets a claim so one draft is mailed at most once.

**Tech Stack:** TypeScript, Next.js App Router, vitest, Firebase Admin (fake Firestore in tests: `lib/integration/__tests__/fake-firestore`, which has `where ==`), Vercel cron.

**Spec:** `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md`, sections 3 (the six conditions), 7 (stops, cost breaker, the unsent email), 8 (the switch), 10 (preview) and "Build order" item 7. Read section 3 before Task 1.

## Global Constraints

- The cron drafts only for projects with `round_autodraft === true`. Absent or any other value is off.
- `round_autodraft` is set by the script only. It is not in `applyProjectConfig`'s allowed list and has no control in the app.
- The cron never applies a draft, never starts a conversation and never emails a maker. Its only mail goes to the brief's owners.
- At most one automatic curator call per project per Pacific day; `ROUND_DAILY_CALL_CAP` (3) still bounds all triggers. Days are Pacific, through `pacificDay` in `lib/rounds/budget.ts`. Never `toISOString().slice(0, 10)`.
- A failed input is not retried: the cron skips while `failedInputKey(...)` equals `projects.round_draft_failed_key`.
- A skip writes one log line, `round_draft_skipped`, with `project_id` and `reason`, and nothing else.
- One brief that throws must not stop the others.
- The route is `GET /api/cron/round-drafts`, guarded by `isAuthorizedCron` (fails closed), schedule `0 14 * * *`, `export const maxDuration = 300`.
- Log lines are one JSON object with `event` and ids, counts and codes only. No brief text, no addresses.
- Before claiming clean, in the worktree: `npm run build` (with dummy `NEXT_PUBLIC_FIREBASE_*` values), then `npm run type-check`, `npm run lint`, `npm test`. Never run two shell commands with `cd` in one response.

## Calls beyond the spec (for Nico)

1. **A pending draft that no longer fits is closed even when no new draft follows.** The spec says a stale draft is "marked stale and rebuilt". When the rebuild is not due (no call left today, say), the old draft is still marked `stale` or `expired` and the Brief tab's line goes away, instead of offering a draft whose Approve would refuse.
2. **An approval email is mailed at most once.** The send takes a claim on the draft first. If the mail went but recording it failed, it is not mailed again. If the process died between the claim and the send, it is also not mailed again: the Brief tab's line still shows the draft. The log line `round_draft_email_stuck` names it. The other choice, a retry after a wait, can mail you the same round twice. **Replaced by Nico's ruling, 2026-12-04:** a claim older than 15 minutes with no `sent_at` is mailed once more and marked (`email.resend_claimed_at`), so two mails at most, ever; only after that resend is it reported as stuck.
3. **The cron stops starting new drafts 45 seconds into a run** (200 in the first build; lowered in the fix wave after the final review, since a curator call can run 240 seconds inside the route's 300) and leaves the rest for the next morning (`round_cron_deferred`). One brief uses it today; this keeps a second brief from being cut off mid-call.
4. **The switch script prints the brief's active owners** and refuses `on` with more than one unless `--allow-owners` is passed. This is the "you are the only owner" check, done where the switch is.
5. **No preview run of the cron itself.** Vercel runs crons on production only. The check is unit tests, the existing preview script (it covers the changed email send), and the first production morning with no brief switched on.

## Review Focus

1. Vercel delivers the same cron event twice: one curator call, one draft, one approval email. Owned by Task 3 (the second run finds the running lock or the fresh pending draft) and Task 2 (the send claim).
2. A brief with the switch on that has no brief document, or no maker activity at all: skipped with a reason, no throw, no failure email. Owned by Tasks 1 and 3.
3. Danny answers by email only (no chat message): the answered and caught-up checks read the email times too. Owned by Task 1.
4. An owner approves at the minute the cron runs: the draft is `applying`, the cron leaves it alone and drafts nothing. Owned by Tasks 1 and 3.
5. A manual press earlier the same Pacific day: the cron does not spend a second call. Owned by Task 1.

---

### Task 1: the decision, and closing a draft that no longer fits

**Files:**
- Create: `lib/rounds/trigger.ts`
- Modify: `lib/rounds/pending.ts`, `lib/rounds/draft.ts` (use the shared close rule; no behaviour change), `lib/types/index.ts`
- Test: `lib/rounds/__tests__/trigger.test.ts`, `lib/rounds/__tests__/pending.test.ts`

**Interfaces:**
- Produces, in `lib/rounds/trigger.ts`:

```ts
export type CronSkipReason =
  | 'pending_fresh'      // a draft already waits and still fits
  | 'approve_running'    // an approve holds its claim
  | 'maker_not_answered' // no answer since the last import
  | 'notes_behind'       // the note writer has not caught up
  | 'nothing_new'        // no unfolded note and no unfolded report
  | 'called_today'       // a curator call was already made this Pacific day
  | 'same_failed_input'  // same input as the last failed attempt

export interface CronDecisionInput {
  // From closeUnfitPending: what the project's pending draft is now.
  pending: 'none' | 'fresh' | 'applying'
  project: {
    payload_pasted_at?: string | null
    last_maker_message_at?: string | null
    last_maker_email_at?: string | null
    last_email_at?: string | null
    notes_through_at?: string | null
    round_draft_calls_today?: { day: string; count: number } | null
    round_draft_failed_key?: string | null
  }
  // The prep's stamp: the live brief version, unfolded note ids, unfolded report ids.
  stamp: { brief_version: number; note_ids: string[]; report_ids: string[] }
}

// The spec's six conditions, checked in the order of CronSkipReason.
export function cronDecision(input: CronDecisionInput, now: Date): { draft: true } | { draft: false; reason: CronSkipReason }
```

- Produces, in `lib/rounds/pending.ts`:

```ts
// What the project's pending draft is now. A pending draft that is stale or
// expired is closed (that state, pointer cleared) in one transaction, and an
// `applying` draft past its claim is closed as interrupted, as draftRound does.
// 'applying' means an approve still holds its claim. Never throws for a
// missing project or draft: both read as 'none'.
export async function closeUnfitPending(
  db: Firestore,
  projectId: string,
  live: { briefVersion: number; unfoldedNoteIds: string[]; payloadPastedAt: string | null },
  now: Date
): Promise<'none' | 'fresh' | 'applying' | 'stale' | 'expired' | 'interrupted'>
```

- Produces, in `lib/types/index.ts` on `Project`: `round_autodraft?: boolean`.

- [ ] **Step 1: Write the failing tests for `cronDecision`** in `trigger.test.ts`. A base input that drafts: `pending: 'none'`, `payload_pasted_at: '2026-12-01T10:00:00.000Z'`, `last_maker_message_at: '2026-12-02T10:00:00.000Z'`, `notes_through_at: '2026-12-02T10:00:00.000Z'`, stamp `{ brief_version: 5, note_ids: ['n1'], report_ids: [] }`, `now` `2026-12-03T14:00:00.000Z`. One test each:
  - the base input gives `{ draft: true }`;
  - `pending: 'fresh'` gives `pending_fresh`; `pending: 'applying'` gives `approve_running`;
  - `last_maker_message_at` before `payload_pasted_at` and no email gives `maker_not_answered`; with no times at all it gives `maker_not_answered`; with no `payload_pasted_at` and one answer it drafts;
  - an answer by email only (`last_maker_email_at` after the paste, no chat time) drafts when `notes_through_at` is at or after `last_email_at`;
  - `notes_through_at` before `last_maker_message_at` gives `notes_behind`; `notes_through_at` before a later `last_email_at` gives `notes_behind`; `notes_through_at` null with an answer gives `notes_behind`;
  - empty `note_ids` and `report_ids` gives `nothing_new`; a report alone (`report_ids: ['r1']`, no notes) drafts;
  - `round_draft_calls_today: { day: '2026-12-03', count: 1 }` gives `called_today`; the same count with `day: '2026-12-02'` drafts; at `now` `2026-12-04T03:00:00.000Z` (still 3 December in Pacific) a count stored for `'2026-12-03'` gives `called_today`;
  - `round_draft_failed_key` equal to `failedInputKey({ briefVersion: 5, noteIds: ['n1'], reportIds: [], makerAnsweredAt: '2026-12-02T10:00:00.000Z', payloadPastedAt: '2026-12-01T10:00:00.000Z' })` gives `same_failed_input`; any other key drafts.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/trigger.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `cronDecision`.** "Answered" is `makerAnsweredAt(project)` strictly after `payload_pasted_at` (any answer when there was no paste). "Caught up" is `notes_through_at` at or after the later of `last_maker_message_at` and `last_email_at`. "Called today" is `callsToday(project, now) > 0`.
- [ ] **Step 4: Write the failing tests for `closeUnfitPending`** in `pending.test.ts`, on the fake Firestore:
  - no pointer gives `'none'`; a pointer to a missing draft gives `'none'` and clears the pointer;
  - a pending draft that fits gives `'fresh'` and writes nothing;
  - a live brief version above the draft's stamp gives `'stale'`: the draft is `stale` and `round_draft_pending_id` is null;
  - a draft created 8 days before `now` gives `'expired'`, same writes;
  - an `applying` draft whose `applying_at` is 30 seconds old gives `'applying'` and writes nothing; one 121 seconds old gives `'interrupted'`, the draft carries `interruptedClose()` and the pointer is null.
- [ ] **Step 5: Run** `npx vitest run lib/rounds/__tests__/pending.test.ts`. Expected: FAIL, `closeUnfitPending` is not exported.
- [ ] **Step 6: Implement `closeUnfitPending`** with `draftFreshness`, `claimExpired` and `interruptedClose`. Log `round_approve_failed` with code `interrupted` after the transaction, as `reserveCall` does.
- [ ] **Step 7: Run** `npx vitest run lib/rounds`. Expected: PASS, including the unchanged `draft.test.ts`.
- [ ] **Step 8: Commit** `Round drafts: the daily check's decision; a draft that no longer fits is closed`.

### Task 2: an approval email is mailed at most once

**Files:**
- Modify: `lib/rounds/send-approval.ts`, `lib/rounds/types.ts`
- Test: `lib/rounds/__tests__/send-approval.test.ts`

**Interfaces:**
- Produces, on `RoundDraft['email']`: `send_claimed_at?: string | null`.
- `sendApprovalEmail(db, draftId, now)` keeps its signature and return values. New behaviour: it claims the send in a transaction (the draft is `pending`, has an email, `sent_at` is null and `send_claimed_at` is not set; it writes `email.send_claimed_at`), and a call that does not get the claim returns `'skipped'`. On `'suppressed'` or a send that throws, the claim is cleared. On a sent mail whose `sent_at` write throws, the claim stays, the line `round_draft_email_sent_unrecorded` is logged, and the answer is `'sent'`.

- [ ] **Step 1: Write the failing tests:**
  - `'two calls at once mail once'`: `Promise.all` of two calls gives one `'sent'` and one `'skipped'`, and the mocked `sendRoundEmail` was called once;
  - `'a claimed draft is skipped'`: a draft with `email.send_claimed_at` set and `sent_at` null returns `'skipped'`, no send;
  - `'a suppressed send releases the claim'`: after `'suppressed'`, `email.send_claimed_at` is null and a second call reaches `sendRoundEmail` again;
  - `'a send that throws releases the claim'`: returns `'failed'`, `send_claimed_at` null;
  - `'a sent mail that cannot be recorded keeps the claim'`: `sendRoundEmail` resolves `'sent'` and the `sent_at` update rejects; the answer is `'sent'`, `send_claimed_at` is still set, and a second call returns `'skipped'` with no second send.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/send-approval.test.ts`. Expected: the five new tests FAIL.
- [ ] **Step 3: Implement the claim.** The existing tests in the file must pass unchanged.
- [ ] **Step 4: Run** `npx vitest run lib/rounds`. Expected: PASS.
- [ ] **Step 5: Commit** `Round drafts: the approval email takes a claim and is mailed once`.

### Task 3: the runner, the cron route and the schedule

**Files:**
- Create: `lib/rounds/cron.ts`, `app/api/cron/round-drafts/route.ts`
- Modify: `vercel.json`
- Test: `lib/rounds/__tests__/cron.test.ts`, `app/api/cron/round-drafts/__tests__/route.test.ts`, `lib/projects/__tests__/apply-config.test.ts`

**Interfaces:**
- Consumes: `cronDecision`, `CronSkipReason`, `closeUnfitPending` (Task 1); `sendApprovalEmail` (Task 2); `draftRound`, `buildPrepForProject`, `CuratorClient`, `newCuratorClient`.
- Produces, in `lib/rounds/cron.ts`:

```ts
export const CRON_BUDGET_MS = 45 * 1000 // 200 in the first build; see call 3

export interface RoundCronSummary {
  checked: number   // briefs with the switch on
  drafted: number   // draftRound answered with a pending draft that is not reused
  failed: number    // draftRound stored a failed draft
  skipped: number
  emailed: number   // approval emails that had never gone and went now
  errors: number    // briefs whose check threw
  deferred: number  // briefs not reached within CRON_BUDGET_MS
}

// One brief at a time, in the order the query returns them.
export async function runRoundDraftsCron(
  db: Firestore,
  opts: { now: Date; client: CuratorClient; elapsedMs?: () => number }
): Promise<RoundCronSummary>
```

- For one brief, in this order: `buildPrepForProject` (its stamp is the live state); `closeUnfitPending` with that stamp and the project's `payload_pasted_at`; when the answer is `'fresh'`, read the draft, and if it has an email with `sent_at` null and no `send_claimed_at`, call `sendApprovalEmail`, and if it has a `send_claimed_at` with `sent_at` null, log `round_draft_email_stuck`; then `cronDecision` (with `'stale'`, `'expired'` and `'interrupted'` passed on as `'none'`); then `draftRound(db, id, { trigger: 'cron', now, client })` or the `round_draft_skipped` line.
- The route: `GET`, 401 without `isAuthorizedCron`, calls `runRoundDraftsCron(getAdminDb(), { now: new Date(), client: newCuratorClient() })`, logs `round_cron_done` with the summary and answers it as JSON with 200.

- [ ] **Step 1: Write the failing runner tests** in `cron.test.ts`, on the fake Firestore with `draftRound`, `buildPrepForProject` and `sendApprovalEmail` mocked:
  - `'a brief with the switch off is not read'`: two projects, one with `round_autodraft: true`, one with `false`, one without the field; `checked` is 1 and `buildPrepForProject` was called once;
  - `'drafts when the conditions hold'`: `draftRound` called once with `trigger: 'cron'`; `drafted` is 1;
  - `'a skip logs its reason and calls nothing'`: a project with nothing new; `draftRound` not called, one `round_draft_skipped` line with `reason: 'nothing_new'`, `skipped` is 1;
  - `'a failed draft is counted, not thrown'`: `draftRound` resolves `{ status: 200, body: { state: 'failed', code: 'over_budget' } }`; `failed` is 1;
  - `'a fresh pending draft with an unsent email is mailed and not redrafted'`: `sendApprovalEmail` called with the draft id, `draftRound` not called, `emailed` is 1 when it resolves `'sent'`;
  - `'a fresh pending draft whose email went is left alone'`: neither is called; reason `pending_fresh`;
  - `'a claimed, unsent email is reported, not mailed'`: one `round_draft_email_stuck` line, `sendApprovalEmail` not called;
  - `'a stale pending draft is closed and a new one drafted'`: the old draft is `stale`, `draftRound` called once;
  - `'a stale pending draft is closed when no draft is due'`: stale, and `round_draft_calls_today` for today; the old draft is `stale`, the pointer null, `draftRound` not called, reason `called_today`;
  - `'an approve in flight is left alone'`: the draft stays `applying`, `draftRound` not called, reason `approve_running`;
  - `'a brief that throws does not stop the next'`: `buildPrepForProject` rejects for the first of two briefs; one `round_cron_project_failed` line with the first id, `errors` is 1, the second is drafted;
  - `'a brief with no brief document is skipped'`: a prep with `sizeMode: 'no_brief'` and an empty stamp is skipped (`maker_not_answered` or `nothing_new`, whichever comes first for the fixture), `draftRound` is not called and no failure email is built;
  - `'stops starting drafts past the budget'`: `elapsedMs` returns 0 then `CRON_BUDGET_MS + 1`; the second brief is not read, `deferred` is 1, one `round_cron_deferred` line;
  - `'a second run the same morning drafts nothing'`: run twice with a `draftRound` mock that writes `round_draft_calls_today` for today on the project; `draftRound` was called once in total.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/cron.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `runRoundDraftsCron`.** The query is `db.collection('projects').where('round_autodraft', '==', true)`. Each brief runs inside its own try/catch.
- [ ] **Step 4: Write the failing route tests** in `route.test.ts`, modelled on `app/api/cron/maker-reminders/__tests__`: no `Authorization` header gives 401 and the runner is not called; a wrong secret gives 401; `CRON_SECRET` unset gives 401 even with a header; the right secret gives 200 with the runner's summary as the body.
- [ ] **Step 5: Add to `apply-config.test.ts`:** `'round_autodraft is not a config field'`: `applyProjectConfig` with `{ round_autodraft: true, title: 'T' }` writes `title` and leaves `round_autodraft` unset on the project.
- [ ] **Step 6: Implement the route and add the cron to `vercel.json`:** `{ "path": "/api/cron/round-drafts", "schedule": "0 14 * * *" }`.
- [ ] **Step 7: Run** `npm run build`, then `npm run type-check`, `npm run lint`, `npm test`. Expected: all clean (the build checks the route's exports).
- [ ] **Step 8: Commit** `Round drafts: the daily check, as a cron at 14:00 UTC`.

### Task 4: the switch script and the docs

**Files:**
- Create: `scripts/set-round-autodraft.mjs`
- Modify: `docs/runbooks.md`, `docs/data-model.md`, `docs/changelog.md`, `CLAUDE.md`, `scripts/e2e-round-draft.mjs`

**Interfaces:**
- Consumes: the field `projects.round_autodraft`.
- Produces: `node scripts/set-round-autodraft.mjs <slug> on|off [--apply] [--allow-owners]`, modelled on `scripts/set-member-brief-role.mjs` (same credentials, dry run by default). It prints the current value, the new value and the number of active owner rows (`project_members`, `role: 'owner'`, no `removed_at`), never an address. `on` with a count other than 1 exits 1 with "Expected one owner, found N" unless `--allow-owners` is passed. `off` never refuses.

- [ ] **Step 1: Write the script.** `on` writes `round_autodraft: true`; `off` writes `false`.
- [ ] **Step 2: Run it dry against preview's project** with the preview key, for a slug that does not exist. Expected: "Expected one project with slug …, found 0", exit 1.
- [ ] **Step 3: `docs/runbooks.md`**, beside "Round drafts: approve", a paragraph "Round drafts: the daily check" with: the schedule and what it reads; the seven skip reasons, one line each; the events `round_draft_skipped`, `round_cron_done`, `round_cron_deferred`, `round_cron_project_failed`, `round_draft_email_stuck`, `round_draft_email_sent_unrecorded`; the switch script with both commands; and the emergency stop (switch off). Beside "Note-writer cost runaway", the cost entry the spec names: `api_usage` route `round.curate` and `node scripts/api-usage-by-project.mjs --route round.curate --days 3`.
- [ ] **Step 4: `docs/data-model.md`:** `projects.round_autodraft` and `round_drafts.email.send_claimed_at`, one line each.
- [ ] **Step 5: `scripts/e2e-round-draft.mjs`:** in step 3, grade that the stored email's `send_claimed_at` is null or missing (preview suppresses, so the claim must have been released).
- [ ] **Step 6: `CLAUDE.md` Next Steps and `docs/changelog.md`:** slice 7 done; what is left is the list under "Before the switch goes on" below.
- [ ] **Step 7: Commit** `Round drafts: the switch script; runbook, data model, changelog`.

## Verification

1. In the worktree: `npm run build`, `npm run type-check`, `npm run lint`, `npm test`, all clean.
2. On preview, `node scripts/e2e-round-draft.mjs`, headless: every step passes, including the new `send_claimed_at` check. If three checks fail with "1 unfolded note (got 0)", the note writer wrote no note for the test message (`brief.note_empty`): run it again.
3. On production the morning after the merge, with no brief switched on: `vercel logs` shows one `round_cron_done` line with `checked: 0`, and `api_usage` has no new `round.curate` row.

## Before the switch goes on for L6 (Nico, not this slice)

1. One real round by hand, and its payload saved as the curator test fixture.
2. The curator's memory seeded with `scripts/curator-memory.ts` (the spec's section 2 has the prompt).
3. One real approval email and an approve from it: press Draft the round now on L6's Brief tab.
4. `node scripts/set-round-autodraft.mjs l6-shapes-positions-game on`, read the owner count, then again with `--apply`.
5. The spec's "Production watch" list, the morning after Danny next answers.
