# Round drafts, slice 5: the approval email — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A pending round draft carries the approval email (subject and text) that shows what the round will do, and the email is sent to the brief's owners.

**Architecture:** Two pure functions and one sender. `deriveAskedFor` compares the live brief with the brief after the patch and returns what is new, as text. `buildApprovalEmail` turns a stored draft into the email. `draftRound` stores the email on the draft in the same write as the draft itself, then `sendApprovalEmail` mails it and records `sent_at`. Nothing is applied to a brief in this slice and no page exists yet for the links (slice 6).

**Tech Stack:** TypeScript, vitest, Firebase Admin (fake Firestore in tests: `lib/integration/__tests__/fake-firestore`), Resend.

**Spec:** `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md`, section 5 ("The approval email"), section 7 (the last bullet), section 10, and "Build order" item 5. Read section 5 before any task.

## Global Constraints

- Every reader-facing string goes in `lib/copy.ts` under `copy.rounds.approval`. No sentence is written inline in a builder. English only (builder side).
- "New from the maker" is derived by code from the patch and the live brief. The model's `summary_for_builder` is shown after it and labelled as the curator's words. Code never trusts the model for the lists.
- Base URL: `process.env.NEXT_PUBLIC_APP_URL || 'https://ibuild4you.com'`, as `lib/rounds/failure-email.ts` does.
- Approve link: `<base>/rounds/<draftId>?approve=1`. Edit link: `<base>/projects/<slug>?tab=brief&draft=<draftId>`.
- The Approve link's label is `Approve and send to <maker first name>` (Nico, 2026-12-03).
- Subject: `Round ready: <title>, conversation N for <maker first name>`. N is `next_step.conversation_number`. No quotation marks around the title.
- Maker first name is `project.requester_first_name`; when it is blank, the words `the maker`.
- Recipients: `ownerEmails(db, projectId)` (`lib/rounds/owners.ts`, already falls back to `NOTIFICATION_EMAILS`).
- `FEEDBACK_NOTIFY_SUPPRESS=on` or no `RESEND_API_KEY` means nothing is mailed; the draft still stores subject and text.
- A send failure never fails the draft: the draft stays `pending` with `email.sent_at` null and one log line `round_draft_email_failed`.
- A paid curator call is never lost: a throw while building the email stores the draft with `email: null` and logs `round_draft_email_failed`.
- The email is sent for both triggers, `cron` and `manual`. A reused pending draft sends nothing.
- No drafting memory write, no brief write, no maker email in this slice.
- Before claiming clean, in the worktree: `npm run build` (with dummy `NEXT_PUBLIC_FIREBASE_*` values) and then `npm run type-check`, `npm run lint`, `npm test`. Never run two shell commands with `cd` in one response.

## Review Focus

1. A patch that drops a decision, a feature or a queued item: the owner expects to read which one before approving, not only a count. Owned by Task 1 (`decisions_dropped`, `features_dropped`, `queued_dropped`; an addition to the spec's list).
2. An empty patch (`{}`): the email must still be sendable and say that nothing in the brief changes. Owned by Task 2.
3. A maker with no first name on the project: no `undefined` in subject, first line or link label. Owned by Task 2.
4. A welcome with blank lines, a URL or a line starting with `- `: it must come through the text body word for word. Owned by Task 2.
5. A revision of a locked decision: it must not appear under revised decisions (the server keeps the lock); it appears in the locks line only. Owned by Task 1.

---

### Task 1: `deriveAskedFor`

**Files:**
- Create: `lib/rounds/asked-for.ts`
- Modify: `lib/rounds/types.ts` (the `asked_for` field)
- Modify: `lib/rounds/validate.ts` (return it)
- Test: `lib/rounds/__tests__/asked-for.test.ts`, `lib/rounds/__tests__/validate.test.ts`

**Interfaces:**
- Consumes: `applyBriefPatch(live, patch)` from `lib/brief/patch.ts` (returns `{ content, ... }`); `riskText` from `lib/brief/risks.ts`.
- Produces, in `lib/rounds/types.ts`:

```ts
// What the patch changes in the brief, as text, derived by code. Every entry is
// one display line.
export type AskedFor = {
  new_decisions: string[] // "Topic: text"
  revised_decisions: string[] // "Topic: was OLD / now NEW" (wording from copy)
  decisions_dropped: string[] // topics
  new_queued: string[]
  queued_dropped: string[]
  new_features: string[]
  features_dropped: string[]
  risks_settled: string[] // risk texts dropped
  shipped_added: string[] // "DATE: item"
}
```

  `RoundDraft.asked_for` becomes `AskedFor | null`.
- Produces: `deriveAskedFor(live: BriefContent, patch: BriefPatch): AskedFor` in `lib/rounds/asked-for.ts`.
- Produces: the `ok: true` arm of `RoundValidation` gains `askedFor: AskedFor`.

- [ ] **Step 1: Write the failing tests** in `asked-for.test.ts`. Live brief for all of them:

```ts
const live: BriefContent = {
  problem: 'Kids learn shapes', target_users: 'Grade 1', features: ['Drag shapes'],
  constraints: '', additional_context: '',
  decisions: [
    { topic: 'Levels', decision: 'Three levels' },
    { topic: 'Colours', decision: 'Pastel', locked: true },
  ],
  open_risks: ['Will the tablets cope?', { text: 'Who records the sounds?', owner: 'maker' }],
  queued: ['Add sound effects'],
  shipped: [{ date: '2026-11-20', items: ['Level one'] }],
}
```

  Tests and assertions:
  - `'an empty patch gives nine empty lists'`: every key of `deriveAskedFor(live, {})` is `[]`.
  - `'a decision on a new topic is new'`: patch `{ decisions: [{ topic: 'Sounds', decision: 'Soft pop on a match' }] }` gives `new_decisions` equal to `['Sounds: Soft pop on a match']` and `revised_decisions` `[]`.
  - `'a decision on a stored topic is revised, with the old and new text'`: patch `{ decisions: [{ topic: 'levels', decision: 'Five levels' }] }` gives `revised_decisions` equal to `[copy.rounds.approval.revised('Levels', 'Three levels', 'Five levels')]` (the stored topic spelling) and `new_decisions` `[]`.
  - `'the same text again is not a revision'`: patch `{ decisions: [{ topic: 'Levels', decision: 'three levels.' }] }` gives `revised_decisions` `[]`.
  - `'a revision of a locked decision is not listed'`: patch `{ decisions: [{ topic: 'Colours', decision: 'Neon' }] }` gives `revised_decisions` `[]` and `new_decisions` `[]`.
  - `'drops are listed by what they removed'`: patch `{ drop: { decisions: ['Levels'], features: ['drag shapes'], queued: ['Add sound effects'], open_risks: ['who records the sounds'] } }` gives `decisions_dropped` `['Levels']`, `features_dropped` `['Drag shapes']`, `queued_dropped` `['Add sound effects']`, `risks_settled` `['Who records the sounds?']` (stored texts, not the patch's spelling).
  - `'a drop of a locked decision is not listed'`: patch `{ drop: { decisions: ['Colours'] } }` gives `decisions_dropped` `[]`.
  - `'new queued, features and shipped items'`: patch `{ queued: ['Add a timer', 'add sound effects'], features: ['Score board'], shipped: [{ date: '2026-12-01', items: ['Level two', 'Level one'] }] }` gives `new_queued` `['Add a timer']`, `new_features` `['Score board']`, `shipped_added` `['2026-12-01: Level two']`.
  - `'a risk dropped and added again reworded is settled once'`: patch `{ drop: { open_risks: ['Will the tablets cope?'] }, open_risks: ['Do the old tablets cope?'] }` gives `risks_settled` `['Will the tablets cope?']`.

- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/asked-for.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 3: Add `copy.rounds.approval.revised`** to `lib/copy.ts`:

```ts
revised: (topic: string, was: string, now: string) => `${topic}: was "${was}", now "${now}"`,
```

- [ ] **Step 4: Implement `deriveAskedFor`.** Do not re-implement matching. Call `applyBriefPatch(live, patch)` and compare `live` with its `content`, item by item, by exact stored text: a decision in `content` whose topic is not in `live` is new; one whose topic is in `live` with another `decision` string is revised; a live topic missing from `content` is dropped; the same set difference for `features`, `queued`, risks (through `riskText`) and shipped items (per batch date). The applier keeps stored topic spelling and never changes a locked decision, which is what makes the two locked tests pass.

- [ ] **Step 5: Run the test file.** Expected: PASS.

- [ ] **Step 6: Return it from validation.** In `validateSubmission`, add `askedFor: deriveAskedFor(liveBrief, patch)` to the `ok: true` result. Add to `validate.test.ts`: `'a valid answer carries what the patch changes'`, asserting `result.askedFor.new_decisions` holds the fixture's new decision as `Topic: text`. In `lib/rounds/draft.ts`, set `asked_for: checked.askedFor` on the pending draft. `lib/rounds/__tests__/draft.test.ts` mocks `validateSubmission`: add `askedFor` to its ok fixture and assert the stored draft's `asked_for` equals it.

- [ ] **Step 7: Run** `npx vitest run lib/rounds`. Expected: PASS.

- [ ] **Step 8: Commit** `Round drafts: what the patch changes, as text`.

---

### Task 2: `buildApprovalEmail`

**Files:**
- Create: `lib/rounds/approval-email.ts`
- Create: `lib/rounds/send-email.ts` (the Resend call moves here)
- Modify: `lib/rounds/failure-email.ts`, `lib/rounds/draft.ts`, `lib/rounds/__tests__/draft.test.ts`, `lib/rounds/__tests__/failure-email.test.ts` (the rename only)
- Modify: `lib/copy.ts`
- Test: `lib/rounds/__tests__/approval-email.test.ts`, `lib/rounds/__tests__/send-email.test.ts`

**Interfaces:**
- Consumes: `AskedFor`, `RoundDraft` (Task 1); `textToEmailHtml(text, { linkLabels })` from `lib/email/html.ts`; `LOCALE_NAMES` from `lib/locale.ts`.
- Produces, in `lib/rounds/send-email.ts`:

```ts
export interface RoundEmail { subject: string; text: string; html: string }
// 'suppressed' when FEEDBACK_NOTIFY_SUPPRESS is on or there is no API key. Throws on a Resend error.
export async function sendRoundEmail(to: string[], email: RoundEmail): Promise<'sent' | 'suppressed'>
```

  This is `sendRoundFailureEmail` moved and renamed, body unchanged. `failure-email.ts` imports `RoundEmail` from it and no longer exports a sender; `draft.ts` and the two test files follow the rename.
- Produces, in `lib/rounds/approval-email.ts`:

```ts
export interface ApprovalEmailInput {
  draftId: string
  // A pending draft: payload, preview_lines, asked_for, curator_notes, next_step,
  // memory_updates, memory_refused, warnings, stamp and cost_usd are read.
  draft: RoundDraft
  project: { title: string; slug: string; makerFirstName: string | null; language: string | null }
  // Topics of locked decisions with a contest waiting on the live brief.
  contestedTopics: string[]
}
export function buildApprovalEmail(input: ApprovalEmailInput): RoundEmail
```

  It throws when `draft.next_step` is null or `draft.payload` does not parse as JSON (a failed draft has neither; the caller catches).

**The body.** Paragraphs joined by a blank line, in this order. A block with nothing to say is left out, except where a line below says otherwise. List items are lines starting with `- ` in one paragraph (that is what `textToEmailHtml` turns into a list). All wording from `copy.rounds.approval`:

1. `firstLine`: for `next_step.kind === 'start'`, `Approve imports this round, starts conversation N and emails NAME the invitation.`; for `'remind'`, `Approve imports this round into conversation N and emails NAME a reminder.`
2. Heading `New from NAME`, then one sub-block per non-empty `asked_for` list, each a label line and its `- ` items, in this order and with these labels: `New decisions`, `Revised decisions`, `Decisions dropped`, `New queued items`, `Queued items dropped`, `New features`, `Features dropped`, `Risks settled`, `Shipped`. When all nine are empty, the one line `Nothing in the brief changes.` Then, when `curator_notes.summary_for_builder` is not blank: `The curator's summary:` and the summary.
3. `The welcome NAME will get:` (with ` (in French)` from `LOCALE_NAMES` when `project.language` is set and not `en`), then the payload's `welcome_message` exactly as stored, as its own paragraph or paragraphs.
4. `The line under the paste box:` then each `preview_lines` entry on its own line.
5. `Other changes:` with one line each for the payload's `session_mode`, `seed_questions` (as `- ` items), `builder_directives` (as `- ` items) and `context`, only those present; then `Import warnings:` and each `draft.warnings` entry as a `- ` item, when there are any.
6. `The curator's concerns:` and its `concerns` as `- ` items; `Memory files rewritten on approve: about, voice` (names from `memory_updates`); `Memory updates refused:` with one `- file (reason)` per `memory_refused`, the reason worded from copy for `unknown_file`, `over_file_cap`, `over_total_cap`; `A contested lock is waiting on the brief: TOPICS`.
7. `Approve and send to NAME:` and the approve URL on the next line; `Open in the Brief tab to edit:` and the edit URL on the next line. The HTML passes `linkLabels` so the approve URL shows `Approve and send to NAME` and the edit URL shows `Open in the Brief tab to edit`.
8. Footer, one line: `Made from brief vX, N notes and M build reports. Cost $0.05. Draft ID.` X is `stamp.brief_version`, N and M the lengths of `stamp.note_ids` and `stamp.report_ids` (`1 note`, `1 build report` in the singular), the cost `cost_usd` to two decimals.

- [ ] **Step 1: Write the failing tests** in `approval-email.test.ts`. One fixture: a pending `RoundDraft` built in the test (start, conversation 3, stamp `{ brief_version: 4, note_ids: ['n1', 'n2'], report_ids: ['r1'] }`, `cost_usd: 0.0512`, a payload string with `welcome_message`, `session_mode: 'converge'` and `builder_directives: ['Ask about sounds']`, `asked_for` with one new decision and one risk settled, `preview_lines: ['Changes: 1 decision added.']`, a summary, one concern, `memory_updates` for `voice`, one refusal `{ file: 'notes', reason: 'unknown_file' }`, `warnings: ['w1']`), project `{ title: 'Shapes game', slug: 'shapes-game', makerFirstName: 'Danny', language: null }`, `draftId: 'd1'`. Stub `NEXT_PUBLIC_APP_URL` to `''` unless the test says otherwise.
  - `'the subject names the title, the conversation and the maker'`: `subject` is `'Round ready: Shapes game, conversation 3 for Danny'`.
  - `'opens with what Approve does'`: `text.startsWith(copy.rounds.approval.firstLine('start', 3, 'Danny'))`. A second case with `next_step: { kind: 'remind', conversation_number: 2 }` starts with `firstLine('remind', 2, 'Danny')`.
  - `'lists what is new from asked_for, not from the summary'`: with `asked_for.new_decisions = ['Sounds: Soft pop']` and a summary of `'He wants a timer.'`, `text` contains `'- Sounds: Soft pop'`; the index of `'New decisions'` is before the index of `"The curator's summary:"`; and with `asked_for` all empty and the same summary, `text` contains `copy.rounds.approval.nothingChanges` and still contains `'He wants a timer.'` only after `"The curator's summary:"`.
  - `'carries the welcome word for word'`: with `welcome_message` `'Hi Danny,\n\n- one\n- two\n\nSee https://example.com/x.'`, `text` contains that string unchanged.
  - `'names the language when it is not English'`: `language: 'fr'` gives `text` containing `'(in French)'`; `null` and `'en'` do not contain `'(in '`.
  - `'has the paste-box line, the other changes and the warnings'`: `text` contains `'Changes: 1 decision added.'`, `'converge'`, `'- Ask about sounds'`, `'- w1'`.
  - `'has the concerns, the memory names, the refusal and a contested lock'`: contains the concern, `'voice'`, `'notes'`, and with `contestedTopics: ['Colours']` contains `'Colours'`; with `[]` it does not contain `copy.rounds.approval.contested([]).slice(0, 20)`.
  - `'both links carry the draft id and the base URL'`: `text` contains `'https://ibuild4you.com/rounds/d1?approve=1'` and `'https://ibuild4you.com/projects/shapes-game?tab=brief&draft=d1'`; with `NEXT_PUBLIC_APP_URL` stubbed to `'https://preview.ibuild4you.com'` both start with that; `html` contains `>Approve and send to Danny</a>`.
  - `'the footer says what it was made from'`: `text` ends with `copy.rounds.approval.footer(4, 2, 1, 0.0512, 'd1')`, and that string contains `'v4'`, `'2 notes'`, `'1 build report'`, `'$0.05'`, `'d1'`.
  - `'a maker with no first name reads as the maker'`: `makerFirstName: null` gives a subject ending `'for the maker'`, no `'undefined'` or `'null'` anywhere in `subject`, `text` or `html`.
  - `'an empty patch still builds'`: `asked_for` all empty, `preview_lines: []`, no concerns, no warnings, no memory: builds, and `text` holds no label from blocks 4 to 6.
  - `'throws for a draft with no next step'`: `next_step: null` throws.
- [ ] **Step 2: Run** `npx vitest run lib/rounds/__tests__/approval-email.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Add the copy** under `copy.rounds.approval` (beside `revised`): `subject`, `firstLine(kind, n, name)`, `makerFallback: 'the maker'`, `newFrom(name)`, the nine list labels as `askedLabels satisfies Record<keyof AskedFor, string>`, `nothingChanges`, `curatorSummary`, `welcomeHeading(name, languageName | null)`, `pasteBoxLine`, `otherChanges`, `sessionMode(mode)`, `seedQuestions`, `directives`, `context`, `importWarnings`, `concerns`, `memoryRewritten(names)`, `memoryRefused`, `memoryRefusalReason satisfies Record<MemoryRefusal['reason'], string>`, `contested(topics)`, `approveLabel(name)`, `editLabel`, `footer(version, notes, reports, costUsd, draftId)`. Wording as given in "The body" above.
- [ ] **Step 4: Move the sender** to `lib/rounds/send-email.ts` as `sendRoundEmail`; move the three sender tests from `failure-email.test.ts` to `send-email.test.ts` unchanged apart from the name. Update the mock in `draft.test.ts` (it mocks `../failure-email` for the sender; it now mocks `../send-email`).
- [ ] **Step 5: Implement `buildApprovalEmail`** as a list of paragraphs, like `buildRoundFailureEmail`.
- [ ] **Step 6: Run** `npx vitest run lib/rounds`. Expected: PASS.
- [ ] **Step 7: Commit** `Round drafts: the approval email, as a pure builder`.

---

### Task 3: store the email on the draft and send it

**Files:**
- Create: `lib/rounds/send-approval.ts`
- Modify: `lib/rounds/draft.ts`
- Modify: `scripts/e2e-round-draft.mjs`, `docs/data-model.md` (the `email` field of `round_drafts`)
- Test: `lib/rounds/__tests__/send-approval.test.ts`, `lib/rounds/__tests__/draft.test.ts`

**Interfaces:**
- Consumes: `buildApprovalEmail`, `sendRoundEmail`, `RoundEmail` (Task 2); `ownerEmails` (`lib/rounds/owners.ts`); `textToEmailHtml`.
- Produces, in `lib/rounds/send-approval.ts`:

```ts
// Mails a pending draft's stored approval email to the brief's owners and
// records when. Never throws. 'skipped': the draft is missing, not pending,
// has no stored email, or was already sent.
export async function sendApprovalEmail(
  db: Firestore,
  draftId: string,
  now: Date
): Promise<'sent' | 'suppressed' | 'skipped' | 'failed'>
```

  Slice 7's cron calls it again for a pending draft whose `email.sent_at` is null. The HTML is rebuilt from the stored text with the same two `linkLabels` (the URLs are found by their fixed shapes: `/rounds/<draftId>?approve=1` and `&draft=<draftId>`); to keep that in one place, `approval-email.ts` exports `approvalLinkLabels(text: string, draftId: string, makerName: string): LinkLabels` and `buildApprovalEmail` uses it too. The maker name for the label is read from the project at send time.

- [ ] **Step 1: Write the failing tests** in `send-approval.test.ts` (fake Firestore; `../send-email` and `../owners` mocked as `draft.test.ts` mocks them):
  - `'sends the stored subject and text to the owners and records sent_at'`: a pending draft with `email: { subject: 'S', text: 'T https://ibuild4you.com/rounds/d1?approve=1', sent_at: null }`, owners `['o@example.com']`: returns `'sent'`; `sendRoundEmail` called once with `['o@example.com']` and an email whose `subject` is `'S'` and `text` the stored text; the draft's `email.sent_at` equals `now.toISOString()`.
  - `'suppressed leaves sent_at null'`: the sender resolves `'suppressed'`: returns `'suppressed'`, `sent_at` null, one `round_draft_email_suppressed` log line.
  - `'a send that throws is failed, logged, and leaves the draft pending'`: returns `'failed'`; state still `pending`, `sent_at` null; `console.log` called with a JSON line whose `event` is `round_draft_email_failed` and `draft_id` is the id.
  - `'an owner lookup that throws is failed too'`.
  - `'skips a draft that was sent, is not pending, has no email, or does not exist'`: four cases, each `'skipped'` with no sender call.
- [ ] **Step 2: Run** the file. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `sendApprovalEmail`.** The `sent_at` write is `update({ 'email.sent_at': ... })` on the draft.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Write the failing tests** in `draft.test.ts` (mock `../send-approval` so the draft tests see the call, not the mail):
  - `'a pending draft stores its approval email and sends it once'`: after a good answer, the stored draft's `email.subject` starts with `'Round ready: '`, `email.text` contains the fixture's welcome and `/rounds/<draft_id>?approve=1` with the same id the response carries, `email.sent_at` is null in the first write, and `sendApprovalEmail` was called once with that id. Same under `trigger: 'cron'` and `'manual'`.
  - `'a reused pending draft sends nothing'`: the second press makes no `sendApprovalEmail` call.
  - `'a failed draft stores no email and sends none'`: an `over_budget` draft has `email: null` and no `sendApprovalEmail` call.
  - `'an email that cannot be built still stores the paid draft'`: `validateSubmission` returns ok with a `payload` that is not JSON: the response is 200 `pending`, the draft is stored with `email: null` and its `cost_usd`, one `round_draft_email_failed` line, no `sendApprovalEmail` call.
  - `'a contested lock on the live brief is named in the email'`: the prep's `currentBrief` has a locked decision with `contested: { proposed: 'x', reason: 'y' }`: the stored `email.text` contains its topic.
- [ ] **Step 6: Run** `npx vitest run lib/rounds/__tests__/draft.test.ts`. Expected: the five new tests FAIL.
- [ ] **Step 7: Wire `makeDraft`.** Create `draftRef` before the email is built; build the email inside a `try` from the draft object, `project.title`, `project.slug ?? projectId`, `project.requester_first_name`, `project.language` and the contested topics of `prep.currentBrief`; set `draft.email = { subject, text, sent_at: null }` (or null on a throw, with the log line); store in the existing transaction; after `round_draft_created` is logged, `await sendApprovalEmail(db, draftRef.id, opts.now)` when `draft.email` is set. The response body is unchanged.
- [ ] **Step 8: Run** `npx vitest run lib/rounds app/api/rounds`. Expected: PASS.
- [ ] **Step 9: Update the preview check** `scripts/e2e-round-draft.mjs`: replace the grade `draft.email === null && draft.result === null` with: `draft.result === null`; `draft.email.subject` starts with `Round ready: `; `draft.email.text` contains the payload's `welcome_message`, each entry of `draft.preview_lines`, `/rounds/${body.draft_id}?approve=1` and `&draft=${body.draft_id}`; `draft.email.sent_at === null` (preview suppresses). Print the email text to the console so the run shows it. Add one line to the `round_drafts` entry in `docs/data-model.md` for `email` and `asked_for`.
- [ ] **Step 10: Run the full checks** from Global Constraints. Expected: all clean.
- [ ] **Step 11: Commit** `Round drafts: the draft stores its approval email and sends it`.

---

## After the last task

1. Whole-branch review (Opus), fixes in one pass.
2. Preview: `git push origin <branch>:preview --force`, wait for the build, then `node scripts/e2e-round-draft.mjs` headless. One real curator call, about $0.05. Expected: ALL PASS, and the printed email reads correctly from top to bottom. Read the preview log for `round_draft_created` and `round_draft_email_suppressed`, and no `round_draft_email_failed`.
3. Not seen until production: a real send through Resend. Until slice 6 ships, both links in a real email lead nowhere useful (`/rounds/<id>` does not exist yet, and the Brief tab ignores `?draft=`). Nothing sends a real one before then unless someone calls `POST /api/rounds` on production by hand.
