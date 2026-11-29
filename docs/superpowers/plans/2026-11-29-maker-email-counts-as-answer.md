# A Maker's Email Counts as an Answer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a maker emails the project address, the dashboard turn badge and the automatic reminders treat it as the maker's answer, the same as a chat message.

**Architecture:** A new project field `last_maker_email_at` is written in the `storeProjectEmail` batch, only for `from_role: 'maker'`. One pure helper returns the later of it and `last_maker_message_at`. The turn badge, the reminder cron and the two reminder lines in the builder view read that helper. Everything else keeps reading the chat time only.

**Tech Stack:** Next.js App Router, Firestore Admin SDK, Vitest.

**Spec:** Nico's ruling of 2026-11-28, item 1 under "Next" in `CLAUDE.md`. The ruling in full: a maker's email counts as an answer. Add a new `last_maker_email_at` field, written in the `storeProjectEmail` batch only when `from_role` is `maker`. The turn badge and the automatic reminders use the later of it and `last_maker_message_at`, so the reminder line says paused. Chat notes, Sam's welcome-back gap and kickoff keep reading the chat time only. The dashboard card shows both, "messaged" and "emailed".

## Global Constraints

- `last_maker_message_at` keeps its meaning: chat only. No new code writes it from email.
- Chat notes (`app/api/cron/notify/route.ts`), the welcome-back gap and kickoff (`app/api/chat/route.ts`, `app/api/chat/kickoff/route.ts`), `lib/sessions/queued.ts` and `lib/builder/ferry-stamps.ts` are not changed.
- Timestamps are UTC ISO strings, compared as strings, as the existing code does.
- Every user-facing string goes in `lib/copy.ts` with its French twin in `lib/copy-maker.ts` (glossary `prompt-lab/workflow/localization/fr-glossary.md`).
- The field is documented in `docs/data-model.md` (projects collection).

## Decision Taken Here (Nico, check)

When a maker's email is stored, also reset the reminder cycle: `reminders_sent_count: 0` and `last_reminder_sent_at: null`, as a maker's chat message does (`app/api/chat/route.ts:161-163`). Without this, a maker who answers by email after reminder 2 and then goes quiet on the next round gets reminder 3 and then nothing, where a chat answer would have started a fresh count of 3. `maker_waiting_since` is NOT cleared by email: it means the maker opened a conversation and found nothing queued, which an email does not change.

## Review Focus

1. A builder's email (`from_role: 'builder'`) must not move the turn or pause reminders. Test in Task 1.
2. An email older than the latest session start (sent before the builder's import) must not count as an answer to the new round. Tests in Tasks 2 and 3.
3. A project with an email time and no chat time at all (a maker who has only ever emailed). Tests in Tasks 2 and 4.
4. The Conversations header passes `makerAnsweredOpening: false` when the maker has not answered the new welcome in chat. A maker email after the session start still counts. Test in Task 2.
5. A duplicate delivery (`'duplicate'`) or an over-limit email (`'over_limit'`) writes nothing, so it moves no times. The existing early returns already cover this; Task 1 checks that the over-limit path leaves the project untouched.

---

### Task 1: Write `last_maker_email_at` when a maker's email is stored

**Files:**
- Modify: `lib/email-in/store.ts` (`storeProjectEmail`, the batch at about line 76)
- Modify: `lib/types/index.ts` (`Project`, next to `last_maker_message_at` at about line 128)
- Modify: `docs/data-model.md` (projects)
- Test: `lib/email-in/__tests__/store.test.ts`

**Interfaces:**
- Produces: `Project.last_maker_email_at?: string | null`, the `received_at` of the latest stored email whose `from_role` is `'maker'`.

- [ ] **Step 1: Write the failing tests** in `store.test.ts`, using its existing Firestore mock:
  - `maker email stamps last_maker_email_at and resets the reminder cycle`: the project update has `last_email_at: received_at`, `last_maker_email_at: received_at`, `reminders_sent_count: 0`, `last_reminder_sent_at: null`.
  - `builder email stamps last_email_at only`: the update equals `{ last_email_at: received_at }` exactly.
  - `over-limit email updates nothing`: returns `'over_limit'` and no update was made to the project.
- [ ] **Step 2: Run** `npx vitest run lib/email-in/__tests__/store.test.ts`. Expected: the first test fails, the others pass.
- [ ] **Step 3: Implement.** Build the update object from `email.from_role`: always `last_email_at`, and for `'maker'` the three extra fields. Comment why the cycle resets (it mirrors chat, see the Decision above).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5:** Add the field and the Project type line. Add a line to `docs/data-model.md` under projects: written by email-in for maker senders only; read through `makerAnsweredAt` by the turn badge and the reminders.
- [ ] **Step 6: Commit** `email-in: stamp last_maker_email_at on a maker's email`.

### Task 2: `makerAnsweredAt`, and the turn badge reads it

**Files:**
- Create: `lib/projects/maker-answered.ts`
- Modify: `lib/turn-indicator.ts:49-52`
- Test: `lib/projects/__tests__/maker-answered.test.ts`, `lib/__tests__/turn-indicator.test.ts`

**Interfaces:**
- Produces: `makerAnsweredAt(p: { last_maker_message_at?: string | null; last_maker_email_at?: string | null }): string | null`. Returns the later of the two, or whichever is set, or null.

- [ ] **Step 1: Write the failing tests.**
  - `maker-answered.test.ts`: both null → `null`; chat only → chat; email only → email; both → the later, in each order.
  - `turn-indicator.test.ts`, builder viewer, project with `session_count: 1`, `requester_email` set, `latest_session_created_at: '2026-11-20T00:00:00.000Z'`:
    - `maker email after session start is the builder's turn`: `last_maker_email_at: '2026-11-21T00:00:00.000Z'`, no chat time → `state: 'your_turn'`.
    - `maker email before session start does not count`: `last_maker_email_at: '2026-11-19T00:00:00.000Z'` → `state: 'waiting'`.
    - `email counts even when the opening is unanswered in chat`: email after the start, `opts: { makerAnsweredOpening: false }` → `state: 'your_turn'`.
    - Maker viewer, email after start → `state: 'waiting'`.
- [ ] **Step 2: Run** `npx vitest run lib/projects/__tests__/maker-answered.test.ts lib/__tests__/turn-indicator.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `makerAnsweredAt`. In `getTurnIndicator`, the maker has answered when either the chat time is after the session start and `makerAnsweredOpening !== false` (today's condition, unchanged), or `last_maker_email_at` is after the session start. Keep the `makerAnsweredOpening` override on the chat half only, and say so in a comment.
- [ ] **Step 4: Run** the same command. Expected: PASS, and the existing turn-indicator tests still pass.
- [ ] **Step 5: Commit** `turn badge: a maker's email counts as an answer`.

### Task 3: The reminders read the later time

**Files:**
- Modify: `app/api/cron/maker-reminders/route.ts:121`
- Modify: `lib/builder/settings-view.ts` (`reminderDetail`, the `Pick` and the `nextReminderAt` call)
- Modify: `lib/builder/conversations-view.ts` (the reminder strip function at about line 85, same two places)
- Test: `app/api/cron/maker-reminders/__tests__/route.test.ts`, `lib/builder/__tests__/settings-view.test.ts`, `lib/builder/__tests__/conversations-view.test.ts`

**Interfaces:**
- Consumes: `makerAnsweredAt` from Task 2.
- `lib/api/reminder-cadence.ts` is not changed: callers pass `lastMakerMessageAt: makerAnsweredAt(project)`.

- [ ] **Step 1: Write the failing tests.**
  - Cron route: a candidate with `auto_reminders_enabled: true`, a session started 10 days ago, no chat time and `last_maker_email_at` after the session start → no email sent, decision recorded as `skipped` with reason `maker_already_responded`. The same project with the email before the session start → a reminder is sent.
  - `settings-view.test.ts`: the same project shape → `next` equals `t.reminders.makerReplied`.
  - `conversations-view.test.ts`: the same shape → `'Reminders on · paused (maker replied)'`.
- [ ] **Step 2: Run** `npx vitest run app/api/cron/maker-reminders lib/builder/__tests__/settings-view.test.ts lib/builder/__tests__/conversations-view.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In all three places pass `lastMakerMessageAt: makerAnsweredAt(project)`, and add `'last_maker_email_at'` to the two `Pick` lists.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `reminders: a maker's email pauses them`.

### Task 4: The dashboard card shows "emailed"

**Files:**
- Modify: `app/dashboard/page.tsx:372-396`
- Modify: `lib/copy.ts:165` (dashboard), `lib/copy-maker.ts:102` (the passthrough) and `:302` (French)
- Test: the dashboard card has no unit test. Checked headless on preview (Verification).

**Interfaces:**
- Produces: copy `activityMakerEmail: (name: string, time: string) => string`. English `` `${name} emailed ${time}` ``, French `` `${name} a écrit par e-mail ${time}` ``.

- [ ] **Step 1:** Add the copy in English and French, next to `activityMaker`, and pass it through in `copy-maker.ts` as `activityMaker` is.
- [ ] **Step 2:** On the card, after the "messaged" span, render `d.activityMakerEmail(makerShortName(project), ago(project.last_maker_email_at))` when `last_maker_email_at` is set. Plain styling: the `hot` badge stays tied to chat. Change the "shared" condition at about line 394 to show only when neither maker time is set.
- [ ] **Step 3: Run** `npm run type-check && npm run lint`. Expected: clean.
- [ ] **Step 4: Commit** `dashboard: show when the maker last emailed`.

### Verification (after the last task)

- [ ] `npm test`, `npm run lint`, `npm run build` and `npm run type-check` all pass. In a worktree, run both build and type-check (CLAUDE.md, Gotchas).
- [ ] Push to preview (`git push origin <branch>:preview --force`). On preview, set `last_maker_email_at` on a test brief through `scripts/with-preview-env.mjs`, about one hour after its `latest_session_created_at`. Headless, as the test admin, check:
  1. The card shows "… emailed 1 hour ago" (or the real age).
  2. The badge says Your turn.
  3. The reminder strip on Conversations says "Reminders on · paused (maker replied)".
  Then clear the field again.
- [ ] Prepend an entry to `docs/changelog.md`. In `CLAUDE.md` Next steps, move item 1 to Watch: on the next real maker email (MusicForge is the likely first), check that the badge flips to Your turn and the card says "emailed".
