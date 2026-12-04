# Round drafts, slice 6: approve — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner opens the approval link and the pending round is applied: the brief is patched, the conversation settings are imported, the maker's next conversation starts and the maker is emailed. The Brief tab shows a pending draft and has a "Draft the round now" button.

**Architecture:** One lib function, `approveRound`, claims the draft in a transaction and then calls the functions slices 2 and 3 extracted (`applyBriefPaste`, `applyProjectConfig`, `refreshPrepNudge`, `startSession`, `emailMakers`) in the order the browser's one-press import calls their routes. Thin routes wrap it. A client page, `/rounds/[id]`, makes one POST on arrival when the link carries `approve=1`, after the Loop precedent (`components/admin/MakeIssueOnArrival.tsx`). The Brief tab gets one small component for the pending line and the button.

**Tech Stack:** TypeScript, Next.js App Router, vitest, Firebase Admin (fake Firestore in tests: `lib/integration/__tests__/fake-firestore`), React Query, Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md`, sections 1, 2, 3 (the last two paragraphs), 5 ("The link…"), 6, 8 (last sentence), 10, and "Build order" item 6. Read section 6 before Task 2.

## Global Constraints

- Nothing is copied from a route: the approve path calls the same lib functions the routes call.
- Owner only, and the role is read for the draft's own project, never for one the caller names (as `GET /api/rounds/[id]` does).
- Opening the page changes nothing. Only the Bearer POST does.
- The claim window is 120 seconds. The approve route sets `export const maxDuration = 100`, below it.
- Memory files are written only when the brief was saved by this approve. A draft that is stale, dismissed, superseded, expired or failed writes none.
- Reply-To and BCC of the maker email are the approving owner's address (`auth.email`), passed as `sender`.
- A paste by hand wins: it marks a pending draft `superseded`.
- `projects.round_draft_pending_id` is cleared in the same write that takes a draft out of `pending` for good (`applied`, `apply_failed`, `stale`, `expired`, `dismissed`, `superseded`). It stays set while the draft is `applying`.
- Every reader-facing string goes in `lib/copy.ts` under `copy.rounds.page` or `copy.rounds.desk`. English only (builder side).
- Log lines are one JSON object with `event`, `project_id`, `draft_id`: `round_approve_applied`, `round_approve_stale`, `round_approve_failed`, `round_followup_failed`, `round_memory_write_failed`, `round_draft_superseded`, `round_draft_dismissed`.
- Before claiming clean, in the worktree: `npm run build` (with dummy `NEXT_PUBLIC_FIREBASE_*` values), then `npm run type-check`, `npm run lint`, `npm test`. Never run two shell commands with `cd` in one response.

## Calls beyond the spec (for Nico)

1. **A brief that saved counts as applied, whatever failed after it.** The draft becomes `applied` with `result.failed_step` naming the step (`config`, `start` or `email`), and the page says which and where to finish by hand. `apply_failed` is only for "nothing was saved".
2. **An approve that died midway is never run again.** A draft still `applying` after 120 seconds becomes `apply_failed` with code `interrupted`; the page says to check the brief and Conversations. Running it again could patch the brief twice.
3. **Dismiss gets its own route**, `POST /api/rounds/[id]/dismiss`. The spec names the state and the button but no route.
4. **The `/rounds/[id]` page without `approve=1` is the Review page**: it shows the draft and, for a pending one, an Approve button and a Dismiss button. The ferry-desk line's Review goes there.
5. **Memory is written whenever the brief saved**, also when a later step failed, because Nico then finishes that step by hand and the round did happen.
6. **`/projects/[id]` keeps its query through sign-in** (`loginHref`), so the email's "Open in the Brief tab to edit" link survives a signed-out click.
7. **When the conversation's state no longer matches the draft's guess** (say Danny wrote again and the import went into the open conversation), the import still happens and no conversation is started and no email sent; the page says so and points at Conversations. This is the spec's rule; it is listed because the email promised "starts conversation N".

## Review Focus

1. Two arrivals at once (two tabs, strict mode, a double click): one brief version, one conversation, one maker email. Owned by Task 2 (claim) and Task 4 (one POST per page).
2. A second click on an applied draft: the stored result is shown, nothing runs. Owned by Task 2.
3. Approve on a draft that is `failed` or has an empty `payload`: 409, no throw, nothing written. Owned by Task 2.
4. A signed-in builder who is not an owner opens the link: 403, the page says only an owner can approve, and no draft content is shown. Owned by Tasks 3 and 4.
5. The maker's address is missing, so the email step refuses after the conversation started: the result says the conversation started and the email did not. Owned by Task 2.

---

### Task 1: slice-5 leftovers and a safe memory write

**Files:**
- Modify: `lib/rounds/approval-email.ts`, `lib/rounds/send-approval.ts`, `lib/rounds/draft.ts`, `lib/rounds/memory.ts`
- Test: `lib/rounds/__tests__/approval-email.test.ts`, `lib/rounds/__tests__/send-approval.test.ts`, `lib/rounds/__tests__/memory.test.ts`

**Interfaces:**
- Produces: `ApprovalEmailInput.project` gains `sessionMode: string | null` (the project's current mode). `draft.ts` passes `project.session_mode ?? null`.
- Produces, in `approval-email.ts`:

```ts
// The HTML of an approval email, from its text. The two label lines above the
// links are left out of the HTML, where the link itself carries the label.
export function approvalEmailHtml(text: string, draftId: string, makerName: string): string
// The email's text for the /rounds/[id] page: the same text without the two
// link paragraphs (a label line followed by its URL).
export function approvalPageText(text: string, draftId: string): string
```

  `buildApprovalEmail` and `sendApprovalEmail` both build their HTML with `approvalEmailHtml`.
- Produces: `writeCuratorMemory` keeps its signature and does its read, archive and write in one `db.runTransaction`.

- [ ] **Step 1: Write the failing tests.**
  - `approval-email.test.ts`, `'leaves out the session mode when it does not change'`: fixture payload `session_mode: 'converge'` with `project.sessionMode: 'converge'` gives a `text` without `copy.rounds.approval.sessionMode('converge')`; with `sessionMode: 'discover'` or `null` the line is there.
  - `'the HTML shows each link label once'`: `html.split('Approve and send to Danny').length - 1 === 1`, the same for `copy.rounds.approval.editLabel`; `text` still holds both label lines.
  - `'approvalPageText drops both links and keeps the rest'`: the result holds the welcome and the footer, and neither `/rounds/d1?approve=1` nor `&draft=d1` nor `copy.rounds.approval.editLabel`.
  - `send-approval.test.ts`: the sent `html` holds `>Approve and send to` once.
  - `memory.test.ts`, `'a second write archives the first under version 1'` (exists if slice 4 wrote it; keep) and `'writes inside one transaction'`: spy on `db.runTransaction`, called once per `writeCuratorMemory`.
- [ ] **Step 2: Run** `npx vitest run lib/rounds`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** The label lines are found by their exact text (`approval.linkLine(label)`), not by position.
- [ ] **Step 4: Run** `npx vitest run lib/rounds`. Expected: PASS.
- [ ] **Step 5: Commit** `Round drafts: unchanged mode left out, link labels once, memory write in a transaction`.

---

### Task 2: `approveRound`

**Files:**
- Create: `lib/rounds/approve.ts`
- Modify: `lib/rounds/types.ts`, `lib/sessions/start.ts` (one field in the answer)
- Test: `lib/rounds/__tests__/approve.test.ts`

**Interfaces:**
- Consumes: `applyBriefPaste(db, projectId, { patch, prep_stamp, force })` → `{ ok: true, body }` (`body.version`, `body.locks_kept`) or `{ ok: false, status, body: { error, ... } }` (`error` is `stale_prep` on 409, `patch_drop_unmatched` or `patch_no_brief` on 400); `applyProjectConfig(db, projectId, updates)` → `body.import_applied` (`'no_session' | 'maker_replied' | 'applied' | null`); `refreshPrepNudge(db, projectId, { force: false })`; `startSession(db, projectId, nowIso)`; `emailMakers(db, projectId, 'nudge' | 'reminder', { sender })` → `body.to: string[]`, `body.suppressed: boolean`; `followUpMatchesImport({ kind, sessionNumber, names: '' }, importApplied)` from `lib/builder/import-follow-up.ts`; `parseNextConvoPayload(draft.payload)` (mode `patch`: `patch`, `projectUpdate`); `draftFreshness`; `getLatestBriefDoc`, `listUnfoldedNotes`; `writeCuratorMemory`.
- Produces, in `lib/rounds/types.ts` (replacing the present `RoundResult`; nothing writes it yet):

```ts
export type RoundResult = {
  brief_version: number
  // What the import did to the open conversation; null when that step threw.
  import_applied: 'no_session' | 'maker_replied' | 'applied' | null
  // What ran after the import. 'none': the import only, because its answer did
  // not match the draft's next step.
  step: 'start' | 'remind' | 'none'
  // The first step that failed after the brief was saved, or null.
  failed_step: 'config' | 'start' | 'email' | null
  failed_message: string | null
  session_number: number | null
  emailed_to: string[]
  suppressed: boolean
  memory_written: MemoryName[]
}
```

  `RoundDraft` gains `applying_at: string | null`, `approved_by: string | null`, `apply_error: { code: string; message: string } | null`. A stored draft without them reads as null.
- Produces: `startSession`'s ok body gains `session_number: number`. If a route test pins the exact body, add the field there.
- Produces, in `lib/rounds/approve.ts`:

```ts
export const APPROVE_CLAIM_MS = 120 * 1000
export type ApproveResult = { status: 200 | 404 | 409; body: Record<string, unknown> }
// The caller has checked that `approverEmail` belongs to an owner of the draft's project.
export async function approveRound(
  db: Firestore,
  draftId: string,
  opts: { now: Date; approverEmail: string | null }
): Promise<ApproveResult>
```

**Answers.** `200 { draft_id, state: 'applied', result }` for an apply that saved the brief and for any later call on an applied draft. `404 { error: 'Not found' }`. `409 { error: 'in_progress' }` while another call holds the claim. `409 { error: 'stale' }` when this call found the draft stale (the draft is now `stale`). `409 { error: 'not_pending', state }` for `stale`, `superseded`, `dismissed`, `expired`, `failed`, `apply_failed` (with `apply_error` when there is one). `409 { error: 'apply_failed', code, message }` when this call saved nothing.

**The sequence.**

1. Claim, in one transaction on the draft: `applied` → answer with the stored result. `applying` with `applying_at` under 120 s old → `in_progress`. `applying` and older → set `apply_failed`, `apply_error: { code: 'interrupted', … }`, clear the project's pointer, answer `apply_failed`. `pending` → set `applying`, `applying_at`, `approved_by`. Anything else → `not_pending`.
2. Freshness, read as `draftRound` reads it (latest brief version, unfolded note ids, the project's `payload_pasted_at`). `stale` or `expired`: write that state and clear the pointer in one transaction; log `round_approve_stale`; answer `stale`, or `not_pending` with `expired`.
3. Parse the payload. Not mode `patch`, or it does not parse: `apply_failed`, code `invalid_payload`.
4. `applyBriefPaste` with the patch, `prep_stamp: draft.stamp`, `force: false`. A 409 `stale_prep` is handled as step 2's stale. Any other refusal, or a throw: `apply_failed` with the refusal's `error` as the code (`paste_threw` for a throw); log `round_approve_failed`.
5. From here the brief is saved and the draft will end `applied`. `applyProjectConfig` with the payload's `projectUpdate` plus `payload_pasted_at` (now) and `payload_pasted_version`. A refusal or a throw: `failed_step: 'config'`, go to 8.
6. When `followUpMatchesImport` agrees with `draft.next_step`: for `start`, `refreshPrepNudge` (a failure is ignored, as the page ignores it), `startSession` (failure: `failed_step: 'start'`), `applyProjectConfig({ last_builder_activity_at: now })`, `emailMakers('nudge')` (a refusal or a throw: `failed_step: 'email'`). For `remind`, `emailMakers('reminder')`. Otherwise `step: 'none'`.
7. A failed step logs `round_followup_failed` with the step and message.
8. Memory: each `draft.memory_updates` entry through `writeCuratorMemory(..., 'curator', now)`; a throw logs `round_memory_write_failed` and that file is left out of `memory_written`.
9. One batch: the draft to `applied` with `result`, the project's `round_draft_pending_id` to null. Log `round_approve_applied` with `brief_version`, `import_applied`, `step`.

- [ ] **Step 1: Write the failing tests** in `approve.test.ts`. Fake Firestore seeded with a project (`round_draft_pending_id: 'd1'`, `payload_pasted_at: null`) and a pending draft `d1` (`next_step: { kind: 'start', conversation_number: 2 }`, a payload with `brief_patch`, `welcome_message` and `session_mode`, `memory_updates: [{ file: 'voice', text: 'Short.' }]`, stamp `{ brief_version: 3, note_ids: ['n1'], report_ids: [] }`). Mock `@/lib/brief/apply-paste`, `@/lib/projects/apply-config`, `@/lib/agent/prep-refresh`, `@/lib/sessions/start`, `@/lib/email/email-makers`, `@/lib/api/latest-brief`, `@/lib/api/brief-notes` and `../memory` (`writeCuratorMemory`); defaults: brief version 3, unfolded `['n1']`, paste ok `{ version: 4 }`, config ok `{ import_applied: 'maker_replied' }`, start ok `{ id: 's2', session_number: 2 }`, email ok `{ to: ['m@example.com'], suppressed: false }`.
  - `'applies the round in order and stores the result'`: 200; call order is paste, config, prep refresh, start, config (activity), email; `applyBriefPaste` got `prep_stamp` equal to the draft's stamp and `force: false`; the first config call carries `welcome_message`, `session_mode`, a `payload_pasted_at` and `payload_pasted_version: 4`; `emailMakers` got `'nudge'` and `{ sender: 'owner@example.com' }`; the draft is `applied` with `result` `{ brief_version: 4, import_applied: 'maker_replied', step: 'start', failed_step: null, failed_message: null, session_number: 2, emailed_to: ['m@example.com'], suppressed: false, memory_written: ['voice'] }`; the project's `round_draft_pending_id` is null; `approved_by` is the approver.
  - `'a second call on an applied draft returns the stored result and runs nothing'`.
  - `'a call while another holds the claim answers in_progress'`: draft `applying`, `applying_at` 30 s before `now`: 409 `in_progress`, no mocked function called.
  - `'two calls at once: one applies, one is in_progress'`: `Promise.all` of two calls; `applyBriefPaste` called once.
  - `'a claim older than 120 seconds is closed, not run again'`: `applying_at` 121 s before `now`: 409 `apply_failed` code `interrupted`; draft `apply_failed`; pointer null; nothing called.
  - `'a draft that is not pending answers with its state'`: for each of `stale`, `superseded`, `dismissed`, `expired`, `failed`: 409 `not_pending` with that state; nothing called.
  - `'a moved brief makes it stale and applies nothing'`: live version 4: 409 `stale`; draft `stale`; pointer null; `applyBriefPaste` not called; no memory write. The same for an unfolded note `n2` and for a project `payload_pasted_at` that differs from the basis.
  - `'an old draft is expired'`: `created_at` eight days before `now`: 409 `not_pending`, state `expired`.
  - `'stale_prep from the paste is stale too'`: paste answers `{ ok: false, status: 409, body: { error: 'stale_prep' } }`: draft `stale`, 409 `stale`.
  - `'an unmatched drop at approve saves nothing'`: paste answers 400 `patch_drop_unmatched`: 409 `apply_failed` with that code; draft `apply_failed`; pointer null; config, start, email and memory not called.
  - `'a payload that does not parse saves nothing'`: `payload: ''`: 409 `apply_failed`, code `invalid_payload`; no throw.
  - `'the start runs only when the import agrees'`: config answers `import_applied: 'applied'` for a `start` draft: draft `applied`, `result.step` `'none'`, `session_number` null, `emailed_to` `[]`; `startSession` and `emailMakers` not called; memory still written.
  - `'a reminder draft sends the reminder'`: `next_step.kind: 'remind'`, `import_applied: 'applied'`: `emailMakers` got `'reminder'`; `startSession` not called; `result.step` `'remind'`.
  - `'a failed start keeps the brief and names the step'`: `startSession` answers `{ ok: false, status: 404 }`: 200, draft `applied`, `failed_step: 'start'`, `emailMakers` not called, a `round_followup_failed` line.
  - `'a refused email keeps the conversation and names the step'`: `emailMakers` answers `{ ok: false, status: 400, body: { error: 'This brief has no maker email to send to. Add one first.' } }`: `failed_step: 'email'`, `session_number: 2`, `failed_message` is that text.
  - `'a config write that throws is failed_step config'`: no start, no email; draft `applied`.
  - `'a prep refresh that throws stops nothing'`.
  - `'a memory write that throws is logged and left out'`: `memory_written` `[]`, draft `applied`, one `round_memory_write_failed` line.
  - `'an unknown draft is 404'`.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/approve.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `approveRound`** as the numbered sequence above, one small function per numbered step where it helps reading.
- [ ] **Step 4: Run** `npx vitest run lib/rounds lib/sessions app/api/sessions`. Expected: PASS.
- [ ] **Step 5: Commit** `Round drafts: approveRound applies a pending draft`.

---

### Task 3: the routes, dismiss, and a paste supersedes

**Files:**
- Create: `lib/rounds/pending.ts`, `app/api/rounds/[id]/approve/route.ts`, `app/api/rounds/[id]/dismiss/route.ts`
- Modify: `app/api/rounds/[id]/route.ts`, `app/api/projects/route.ts` (PATCH only)
- Test: `lib/rounds/__tests__/pending.test.ts`, `app/api/rounds/__tests__/routes.test.ts`, the existing PATCH test file under `app/api/projects/__tests__/`

**Interfaces:**
- Consumes: `approveRound` (Task 2).
- Produces, in `lib/rounds/pending.ts`:

```ts
// A paste by hand wins: the project's pending draft, if it is still pending,
// becomes `superseded` and the pointer is cleared, in one transaction.
// Returns the draft's id, or null when there was none. Never throws.
export async function supersedePendingDraft(db: Firestore, projectId: string): Promise<string | null>
// pending → dismissed, pointer cleared. 409 not_pending with the state otherwise.
export async function dismissRound(db: Firestore, draftId: string): Promise<{ status: 200 | 404 | 409; body: Record<string, unknown> }>
```

- Produces: `POST /api/rounds/[id]/approve` and `POST /api/rounds/[id]/dismiss`: auth, read the draft, 404 when missing, owner of `draft.project_id` or 403, then the lib function with `{ now: new Date(), approverEmail: auth.email }`; the lib answer maps 1:1. The approve route has `export const maxDuration = 100` and answers 500 `{ error: 'Internal error' }` with a `round_approve_failed` line when `approveRound` throws.
- Produces: `GET /api/rounds/[id]` also returns `project: { slug, title, requester_first_name }`.
- Produces: `PATCH /api/projects`, after an ok `applyProjectConfig` whose `updates` had `payload_pasted_at`, calls `supersedePendingDraft` and logs `round_draft_superseded` when it returns an id. The approve path calls `applyProjectConfig` itself, not this route, so it never supersedes its own draft.

- [ ] **Step 1: Write the failing tests.**
  - `pending.test.ts`: `'a pending draft becomes superseded and the pointer is cleared'`; `'an applying draft is left alone'` (returns null, pointer kept); `'no pointer returns null'`; `'a Firestore error returns null and logs'`; `'dismiss moves pending to dismissed'`; `'dismiss on an applied draft is 409 not_pending'`; `'dismiss on an unknown draft is 404'`.
  - `routes.test.ts`: approve and dismiss each `'401 without a token'`, `'404 for an unknown draft'`, `'403 for a builder who is not an owner'` (and `approveRound` not called), `'passes the lib answer through'` (mock `approveRound` to 409 `in_progress`; the response is 409 with that body), `'the approver is the caller's email'`; approve `'500 when approveRound throws'`; GET `'returns the project's slug, title and maker name'`.
  - PATCH test: `'a paste supersedes a pending draft'` (`supersedePendingDraft` called once with the project id when the body has `payload_pasted_at`); `'an update without a paste does not'`.
- [ ] **Step 2: Run** `npx vitest run lib/rounds app/api/rounds app/api/projects`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the two functions, the two routes and the two route changes. Only `POST` and `maxDuration` are exported from the new route files.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npm run build` and `npm run type-check` (route exports).
- [ ] **Step 5: Commit** `Round drafts: approve and dismiss routes; a paste supersedes a pending draft`.

---

### Task 4: the `/rounds/[id]` page

**Files:**
- Create: `lib/rounds/approve-outcome.ts`, `components/rounds/ApproveOnArrival.tsx`, `components/rounds/RoundResultSummary.tsx`, `app/rounds/[id]/page.tsx`
- Modify: `lib/copy.ts`, `lib/query/hooks.ts`
- Test: `lib/rounds/__tests__/approve-outcome.test.ts`, `components/rounds/__tests__/ApproveOnArrival.test.tsx`, `components/rounds/__tests__/RoundResultSummary.test.tsx`

**Interfaces:**
- Consumes: the routes of Task 3; `approvalPageText` (Task 1); `loginHref`; `apiFetch`.
- Produces, in `lib/rounds/approve-outcome.ts` (pure):

```ts
export type ApproveOutcome =
  | { kind: 'applied'; result: RoundResult }
  | { kind: 'busy' }
  | { kind: 'stale' }
  | { kind: 'closed'; state: RoundDraftState }
  | { kind: 'apply_failed'; code: string; message: string }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  | { kind: 'failed'; message: string }
export function approveOutcome(status: number, body: unknown): ApproveOutcome
// `/rounds/<id>?approve=1&x=1` → `/rounds/<id>?x=1`; null when there is no approve param.
export function withoutApprove(href: string): string | null
```

- Produces, in `ApproveOnArrival.tsx`: `requestApprove(draftId, opts?)` (one POST; on `busy` waits `busyDelayMs`, default 5000, and posts again up to `busyRetries`, default 30; never throws), `startApprove(draftId, opts?)` (one promise per draft id for the life of the page), and the component `ApproveOnArrival({ draftId, slug, busyDelayMs })`. On `stale` it starts one `POST /api/rounds { project_id }` (one promise per draft id) and shows the answer.
- Produces, in `lib/query/hooks.ts`: `useRoundDraft(id: string | null)` (`GET /api/rounds/<id>`, returns `{ draft, project }`, disabled for null, `retry: false`), `useDraftRound()` (mutation, `POST /api/rounds`, `retry: false`: a retry must not spend a second call), `useDismissRound()` (mutation).
- Produces: `RoundResultSummary({ result, slug })`, the lines for an applied draft.

**Copy,** under `copy.rounds.page`:
- `working`: `Applying the round…`
- `savedBrief(v)`: `The brief is saved as v${v}.`
- `started(n)`: `Conversation ${n} is started.`
- `emailed(list)`: `Emailed ${list}.`; `emailSuppressed`: `No email went out: this site does not send to that address.`
- `reminded(list)`: `The reminder went to ${list}.`
- `stepNone`: `The conversation changed after this draft was made, so nothing was started and no one was emailed. Decide the next step on Conversations.`
- `failedConfig`: `The brief is saved, but the conversation settings were not. Open the Brief tab and import the payload from there.`
- `failedStart`: `The brief and the settings are saved, but the conversation did not start. Press Start on Conversations.`
- `failedEmail(n)`: `Conversation ${n} is started, but the email did not go. Press Nudge on Conversations.` (for a reminder: `The import is done, but the reminder did not go. Press Nudge on Conversations.`)
- `memory(names)`: `Memory files rewritten: ${names}.`
- `openConversations`: `Open Conversations`; `openBrief`: `Open the Brief tab`
- `busy`: `Another approval of this round is still running.`
- `stale`: `The brief moved after this draft was made, so it was not applied. A new draft is being made; this can take a few minutes.`
- `rebuilt`: `The new draft is ready. Its email is on its way.` with link text `Review the new draft`
- `rebuildFailed(reason)`: `No new draft was made: ${reason}`
- `closed`: one sentence per state: `superseded`: `A paste by hand replaced this draft.`; `dismissed`: `This draft was dismissed.`; `expired`: `This draft is more than seven days old and has expired.`; `stale`: `The brief moved after this draft was made.`; `failed`: `This draft failed and cannot be approved.`; `apply_failed`: `This draft was not applied.`
- `interrupted`: `The approval was interrupted before it finished. Check the brief and Conversations before doing anything else.`
- `applyFailed(message)`: `Nothing was saved: ${message}`
- `forbidden`: `Only an owner of this brief can approve a round.`; `notFound`: `This draft does not exist.`
- `approveButton`: `Approve and send`; `dismissButton`: `Dismiss`; `retry`: `Try again`; `network`: `The request did not go through.`

**The page** (client, auth and sign-in redirect exactly as `app/admin/apps/[slug]/page.tsx`: `router.replace(loginHref(window.location.pathname + window.location.search))`, the query read from `window`, not `useSearchParams`). Signed in: `useRoundDraft(id)`. A 403 shows `forbidden` and nothing else; a 404 shows `notFound`. Otherwise: the email's subject as the heading, `approvalPageText(draft.email.text, id)` in a `whitespace-pre-wrap` block (a draft without an email shows its `preview_lines`), then by case: the link had `approve=1` → `<ApproveOnArrival>`; state `pending` → the Approve button (which mounts `ApproveOnArrival`) and the Dismiss button; `applied` → `<RoundResultSummary>`; any other state → its `closed` sentence (`interrupted` when `apply_error.code` is `interrupted`).

- [ ] **Step 1: Write the failing tests.**
  - `approve-outcome.test.ts`: 200 with a result → `applied`; 409 `in_progress` → `busy`; 409 `stale` → `stale`; 409 `not_pending` with `state: 'superseded'` → `closed`; 409 `apply_failed` → that kind with code and message; 403 → `forbidden`; 404 → `not_found`; 500 and a 200 without a result → `failed`; `withoutApprove` strips only that param and returns null without it.
  - `ApproveOnArrival.test.tsx` (mock `apiFetch`, as `MakeIssueOnArrival.test.tsx` does): `'posts once on arrival and strips approve=1 from the address'`; `'two mounts make one POST'`; `'shows the result when applied'`; `'waits and posts again while busy'` (`busyDelayMs: 1`); `'on stale, asks for a new draft once and links to it'` (second mock answers `{ draft_id: 'd2', state: 'pending' }`; a link to `/rounds/d2`, no `approve`); `'a failed rebuild says why'` (`state: 'failed', message: 'x'`); `'forbidden shows the owner line and no retry'`; `'a network error offers Try again'`.
  - `RoundResultSummary.test.tsx`: the full result of Task 2's first test shows `savedBrief(4)`, `started(2)`, `emailed('m@example.com')`, `memory('voice')`; `suppressed: true` shows `emailSuppressed` and not `emailed`; `step: 'none'` shows `stepNone` and a link to `/projects/<slug>?tab=conversations`; each `failed_step` shows its sentence and its link (`config` → `?tab=brief`).
- [ ] **Step 2: Run** `npx vitest run lib/rounds components/rounds`. Expected: FAIL.
- [ ] **Step 3: Add the copy, the hooks, the outcome mapper, the two components and the page.**
- [ ] **Step 4: Run** the same command, then `npm run build`. Expected: PASS, and `/rounds/[id]` in the build's route list.
- [ ] **Step 5: Commit** `Round drafts: the approval page`.

---

### Task 5: the Brief tab

**Files:**
- Create: `components/builder/RoundDraftLine.tsx`
- Modify: `components/builder/FerryDesk.tsx` (one slot), `components/builder/BuilderProjectView.tsx`, `app/projects/[id]/page.tsx`, `lib/types/index.ts`, `lib/query/persist.ts`, `lib/copy.ts`
- Test: `components/builder/__tests__/RoundDraftLine.test.tsx`, the existing FerryDesk test file

**Interfaces:**
- Consumes: `useRoundDraft`, `useDraftRound`, `useDismissRound` (Task 4).
- Produces: `Project.round_draft_pending_id?: string | null` in `lib/types/index.ts`. Check that `GET /api/projects` returns it for a single project (it spreads the stored document; if it picks fields, add this one). Bump `PERSIST_BUSTER`.
- Produces: `RoundDraftLine({ projectId, pendingId })`, rendered by `BuilderProjectView` into a new `roundDraft?: React.ReactNode` slot of `FerryDesk`, placed under the three stamp cards, only when `viewerRole === 'owner'`.
- Produces: `app/projects/[id]/page.tsx` signs out to `loginHref(window.location.pathname + window.location.search)` with `router.replace`.

**Behaviour of `RoundDraftLine`.**
- `pendingId` set and the draft reads `pending`: `copy.rounds.desk.waiting(day)` (`A drafted round waits for your approval, made ${day}.`, the day from `created_at` in `America/Los_Angeles`, as `Dec 3`), a `Review` link to `/rounds/<id>` and a `Dismiss` button. After Dismiss the line goes and the project query is invalidated.
- Always: the button `Draft the round now`. While the call runs: `Drafting… this can take a few minutes.` and the button is disabled. Then, in place:
  - 200 `pending`, `reused: false` → `A draft is ready.` and `Review`.
  - 200 `pending`, `reused: true` → `A draft is already waiting.` and `Review`.
  - 200 `failed` → `No draft was made: ${message}`.
  - 409 → `A draft is already being made. Try again in a few minutes.`
  - 429 → `Three drafts have been made for this brief today. The next one is possible tomorrow.`
  - anything else → `The draft did not go through.`
- Wording under `copy.rounds.desk`.

**`?draft=<id>` on the Brief tab.** In `BriefTab`, for an owner: when the URL has `draft` and the paste box is empty, `useRoundDraft(id)`; once it has a `payload`, set the paste box to it and remove `draft` from the URL with `router.replace` (the tab param stays). A 403, a 404 or an empty payload does nothing. The owner then edits and presses Import as for any paste, which supersedes the draft (Task 3).

- [ ] **Step 1: Write the failing tests** in `RoundDraftLine.test.tsx` (hooks mocked): `'shows the waiting line with Review and Dismiss for a pending draft'`; `'shows no waiting line when the draft is not pending'`; `'Dismiss calls the mutation with the id'`; `'the button is disabled and says Drafting while the call runs'`; one test per outcome above, asserting its copy string; `'Review links to /rounds/<id> with no approve param'`. FerryDesk: `'renders the roundDraft slot'`.
- [ ] **Step 2: Run** `npx vitest run components/builder`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the component, the slot, the wiring in `BuilderProjectView` (owner only), the `?draft=` effect, the type, the persist bump and the sign-in redirect.
- [ ] **Step 4: Run** `npx vitest run components app/projects`. Expected: PASS.
- [ ] **Step 5: Commit** `Round drafts: the pending line, Draft the round now, and ?draft= on the Brief tab`.

---

### Task 6: the preview check and the docs

**Files:**
- Modify: `scripts/e2e-round-draft.mjs`, `docs/data-model.md`, `docs/runbooks.md`

- [ ] **Step 1: Extend the preview check** after its present step 4 (a pending draft exists; skip the rest when the first draft failed). Raise the per-call timeout for approve to 110 s.
  - 6. Open `${BASE}/rounds/<id>?approve=1` in the logged-in page; wait for `copy.rounds.page.savedBrief` text (`The brief is saved as v`). Grade: `GET /api/rounds/<id>` is `applied`; `result.failed_step === null`; `result.step === 'start'` and `result.session_number === 2`, or `result.step === 'none'` (print which); `result.suppressed === true` when a step ran; the address bar has no `approve`; the project's `round_draft_pending_id` is null; the note is folded (`GET /api/briefs/notes` lists none).
  - 7. Open the link again. Grade: the same result text; the session count has not moved.
  - 8. `POST /api/rounds/<id>/approve` directly. Grade: 200 with the stored result.
  - 9. Stale: send one more user message through `/api/chat`, write a note (`POST /api/briefs/notes`), `POST /api/rounds` (a second curator call), then write another note after a further message, then `POST /api/rounds/<id2>/approve`. Grade: 409 `stale`; the draft is `stale`; the brief version has not moved. If the note writer writes no note (`brief.note_empty`), print SKIP for this step, not FAIL.
  - 10. Dismiss: `POST /api/rounds` (third call, the cap), `POST /api/rounds/<id3>/dismiss` → 200; approve on it → 409 `not_pending`, `dismissed`.
  - Update the header comment: the run now makes three curator calls, about $0.15.
- [ ] **Step 2: Docs.** `docs/data-model.md`, `round_drafts`: the new fields (`applying_at`, `approved_by`, `apply_error`, the `result` shape) and which states this slice writes. `docs/runbooks.md`: a short "Round drafts: approve" entry naming the five events and what each means, and that an `interrupted` draft is never re-run.
- [ ] **Step 3: Run the full checks** from Global Constraints. Expected: all clean.
- [ ] **Step 4: Commit** `Round drafts: preview check for approve; docs`.

---

## After the last task

1. Whole-branch review, fixes in one pass.
2. Preview: `git push origin <branch>:preview --force`, wait for the build, then `node scripts/e2e-round-draft.mjs` headless. Expected: ALL PASS (step 9 may SKIP). Read the preview log for `round_approve_applied` and `round_approve_stale`, and no `round_followup_failed` or `round_memory_write_failed`.
3. A headless screenshot of `/rounds/<id>` (pending, then applied) and of the Brief tab's ferry desk with the pending line, for Nico's eye.
4. Not seen until production: a real approval email's links, and a real maker email from an approve.
