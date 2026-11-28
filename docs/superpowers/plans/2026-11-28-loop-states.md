# Loop states: open and closed (PR 1 of #281) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec (binding):** `docs/superpowers/specs/2026-11-28-loop-states-design.md`. This plan covers PR 1 only: the two states, the mapping of existing items, no sender email, the read contract, the inbox filter and select. PR 2 (the one-click GitHub link in the notification email) is not planned here.

**Goal:** A Loop feedback item is either `open` (still needs attention) or `closed` (dealt with: fixed, passed on, or not worth doing). Nothing the app sends on a state change reaches the submitter. Rows stored with one of the six older values read as the new two everywhere, before and after a one-off backfill rewrites them.

**Tech stack:** Next.js App Router route handlers, Firestore (Admin SDK), React client component, vitest + Testing Library, `vite-node` for a TypeScript script.

## Global Constraints

- The two state names, exactly: `open` and `closed`. New items are written `open`.
- The mapping, for any stored value:
  - `new`, `acknowledged`, `in_progress` → `open`
  - missing, `null`, or any unknown value → `open`
  - `done`, `wontfix` → `closed`
  - `spam` → `closed`, and archived (the backfill sets `archived_at` when it is not already set)
  - `open` → `open`, `closed` → `closed`
- **The read endpoint never returns an old value.** Neither does any admin endpoint: every place that reads a stored status for output or for a decision goes through `normalizeFeedbackStatus` (`lib/feedback/status.ts`).
- No email to the submitter on any state change. Replies already on items stay where they are, and the inbound reply route stays.
- In a worktree, run BOTH `npm run build` (with the dummy `NEXT_PUBLIC_FIREBASE_*` values, see Verification) AND `npm run type-check` before claiming a task clean. Either alone is a false green (CLAUDE.md).
- TDD: write the named failing tests first, watch them fail, then implement.
- Inbox strings go in `copy.adminFeedback` in `lib/copy.ts` (admin screens are English only; no French twin).
- No new dependencies. No new Firestore index.
- Browser checks run headless.

## Rulings (binding, from the controller)

1. Old values: do both. One pure function, `normalizeFeedbackStatus` in `lib/feedback/status.ts`, maps any stored value to `open`/`closed`, and every place that reads a status for output or a decision goes through it, so no endpoint can return an old value before or after the backfill. Plus a one-off backfill script in `scripts/` (dry run by default, `--apply` to write) that rewrites `status`, and for `spam` rows also sets `archived_at` when not already set. The script is not run as part of this plan; see "After merge".
2. A status filter on the admin list must work before the backfill has run: no Firestore `where('status', '==', …)` against unmigrated rows. Decided below: filter in memory.
3. Legacy `spam` rows not yet backfilled stay hidden from the default admin list and from the read endpoint, exactly as now, until the backfill archives them. The `?status=spam` view goes away; archived items stay reachable through "Show archived" (see Decisions).
4. A submitter's reply arriving on a closed item reopens it (`open`), replacing the current bump to `new`. The inbound reply route stays (old "Update on your feedback" emails are still in inboxes).
5. Sam's prototype feedback: `resolved` = normalized status is `closed`. Its handling of spam and archived rows is kept (see Decisions for what "kept" means for spam).
6. Remove the "Update on your feedback" email completely (the `NOTIFY_ON` block). `feedbackReplyAddress` then has no production caller; it is removed (see Decisions).
7. PATCH accepts only `open` and `closed`; an old value is a 400.
8. User-facing strings go in `lib/copy.ts`: the inbox already takes its newer strings from `copy.adminFeedback`.
9. Deleting the remote branch `loop-status-promises` is not a plan task (the controller asks Nico).

## Decisions made in this plan (where the spec and rulings left a choice, or the code said otherwise)

- **In-memory status filter.** `GET /api/admin/feedback` already reads every matching row with no limit (one query per app id, ordered by `created_at`) and already filters type, spam and archived in memory. The status filter joins them: the route stops sending `where('status', …)` and filters the normalized value. Cost: a filtered view now reads the same rows the unfiltered default view reads today. The `status ASC, created_at DESC` index in `firestore.indexes.json` becomes unused; it is left in place (removing it is a separate deploy step and costs nothing to keep).
- **One hiding rule.** `isHiddenFeedback(row)` is true when `archived_at` is set or the stored status is exactly `spam`. The admin list (unless `include_archived=1`), the read endpoint and Sam's prototype feedback all use it. So before the backfill a legacy spam row behaves as if archived; after it, it is archived.
- **Where archived and legacy spam rows are reachable:** the inbox's "Show archived" checkbox (`include_archived=1`), and any deep link (`?id=` or `?focus=`), which already turns "Show archived" on. A legacy spam row shown there reads Closed but carries no Archived badge until the backfill sets `archived_at`. Unarchiving a legacy spam row before the backfill leaves it hidden (its stored status is still `spam`). Both are accepted: the backfill is run right after merge.
- **Sam and spam: a small behaviour change.** Today `lib/api/prototype-feedback.ts` drops archived rows only, so a spam row that is not archived reaches Sam's prompt, marked unresolved. Under ruling 5 it would read resolved (`spam` → `closed`). This plan drops it instead, through `isHiddenFeedback`, which is what Sam sees after the backfill anyway (spam is archived, and archived rows are dropped). Archived handling is unchanged.
- **`feedbackReplyAddress` is removed.** After the email goes, its only callers are its own tests. The inbound route needs `parseFeedbackIdFromAddress` and `findFeedbackIdInRecipients`, which decode the address format, not the encoder. The format stays documented in `lib/feedback/inbound.ts` and the round-trip tests keep a small encoder of their own. `FEEDBACK_INBOX_HOST` stays (the inbound parser and `lib/email-in/address.ts` use it).
- **The per-item control stays a select with Save**, offering Open and Closed. The badge shows the saved state.
- **The backfill does not touch `updated_at`.** It is a migration, not an edit; nothing sorts on `updated_at`. It writes in batches of 400 and prints counts only (no ids, bodies or emails).
- **The backfill is TypeScript run with `vite-node`** (as `scripts/eval-prep-draft.ts` is), so it imports the one mapping from `lib/feedback/status.ts` instead of copying it.
- **`docs/data-model.md` has no `feedback` line today.** The docs task adds one.
- **Every stored row reaches the client normalized,** including the PATCH response (which today spreads the stored row) and the to-github response, so the inbox never receives an old value.

---

### Task 1: Status helpers and the backfill script

Pure functions with no Firestore, plus a one-off script that uses them. Nothing calls them yet, so no behaviour changes.

**Files:**
- Create: `lib/feedback/status.ts`
- Create: `lib/feedback/__tests__/status.test.ts`
- Create: `scripts/backfill-feedback-status.ts`

`lib/types/index.ts` is not changed in this task. The helpers spell their type as `'open' | 'closed'`; Task 4 points them at `FeedbackStatus` when that type changes.

- [ ] **Step 1: Write the failing tests** in `lib/feedback/__tests__/status.test.ts`:

`normalizeFeedbackStatus`:
- `'open'` → `'open'`; `'closed'` → `'closed'`.
- `'new'`, `'acknowledged'`, `'in_progress'` → `'open'` (one `it.each`).
- `'done'`, `'wontfix'`, `'spam'` → `'closed'` (one `it.each`).
- `undefined`, `null`, `''`, `'banana'`, `'OPEN'`, `42`, `{}` → `'open'` (unknown values are open: an item nobody can read the state of still needs attention).

`isFeedbackStatus`:
- true for `'open'` and `'closed'`.
- false for each old value (`'new'`, `'acknowledged'`, `'in_progress'`, `'done'`, `'wontfix'`, `'spam'`), for `''`, `undefined`, `null`, `'Closed'`.

`FEEDBACK_STATUSES` equals `['open', 'closed']` (order matters: the inbox lists them in this order).

`isHiddenFeedback`:
- `{ status: 'open' }` → false; `{ status: 'closed' }` → false; `{}` → false.
- `{ status: 'spam' }` → true (legacy spam, not yet archived).
- `{ status: 'open', archived_at: '2026-11-01T00:00:00.000Z' }` → true.
- `{ status: 'done', archived_at: null }` → false.

`statusBackfillPatch(row, nowIso)` with `const NOW = '2026-11-28T20:00:00.000Z'`:
- `{ status: 'open' }` → `null`; `{ status: 'closed' }` → `null`; `{ status: 'closed', archived_at: 'x' }` → `null`.
- `{ status: 'new' }` → `{ status: 'open' }`; same for `'acknowledged'`, `'in_progress'`.
- `{ status: 'done' }` → `{ status: 'closed' }`; same for `'wontfix'`.
- `{}` (missing) → `{ status: 'open' }`; `{ status: 'banana' }` → `{ status: 'open' }`.
- `{ status: 'spam' }` → `{ status: 'closed', archived_at: NOW }`.
- `{ status: 'spam', archived_at: '2026-11-02T00:00:00.000Z' }` → `{ status: 'closed' }` (keeps the earlier archive time).
- `{ status: 'done', archived_at: null }` → `{ status: 'closed' }` (only spam is archived by the backfill).

- [ ] **Step 2: Run** `npx vitest run lib/feedback/__tests__/status.test.ts`. Expect: fails, module not found.

- [ ] **Step 3: Implement** `lib/feedback/status.ts`:

```ts
// Loop states (#281). A feedback item is `open` (still needs attention) or
// `closed` (dealt with: fixed, passed on, or not worth doing). Rows written
// before #281 carry one of six older values (new, acknowledged, in_progress,
// done, wontfix, spam). Every place that reads a stored status for output or a
// decision goes through normalizeFeedbackStatus, so no endpoint returns an old
// value, before or after scripts/backfill-feedback-status.ts rewrites them.

export const FEEDBACK_STATUSES = ['open', 'closed'] as const

// Old values that mean the item was dealt with. Spam is also archived by the
// backfill; until then isHiddenFeedback keeps it out of sight.
const LEGACY_CLOSED = new Set(['done', 'wontfix', 'spam'])

export function isFeedbackStatus(value: unknown): value is 'open' | 'closed' {
  return value === 'open' || value === 'closed'
}

// Any stored value to one of the two states. Missing or unknown values are open:
// an item whose state cannot be read still needs a look.
export function normalizeFeedbackStatus(value: unknown): 'open' | 'closed' {
  if (value === 'closed') return 'closed'
  if (typeof value === 'string' && LEGACY_CLOSED.has(value)) return 'closed'
  return 'open'
}

// Hidden from the inbox's default list, the read endpoint and Sam's prompt:
// archived rows, and rows still stored as spam that the backfill has not
// archived yet.
export function isHiddenFeedback(row: { status?: unknown; archived_at?: unknown }): boolean {
  return Boolean(row.archived_at) || row.status === 'spam'
}

// The write that brings one stored row to the two states, or null when it is
// already there. Spam is closed and archived; an existing archive time is kept.
export function statusBackfillPatch(
  row: { status?: unknown; archived_at?: unknown },
  nowIso: string
): { status: 'open' | 'closed'; archived_at?: string } | null {
  const status = normalizeFeedbackStatus(row.status)
  const archive = row.status === 'spam' && !row.archived_at
  if (row.status === status && !archive) return null
  return archive ? { status, archived_at: nowIso } : { status }
}
```

- [ ] **Step 4: Run the test again.** Expect: passes.

- [ ] **Step 5: Write** `scripts/backfill-feedback-status.ts`. No unit test: the decision logic is `statusBackfillPatch`, tested above. Follow the Admin SDK and credential pattern of `scripts/backfill-thumbs-down-count.mjs` and the `vite-node` invocation of `scripts/eval-prep-draft.ts`:

```ts
// One-off backfill for Loop states (#281). Rewrites every feedback row's
// status to open or closed (lib/feedback/status.ts has the mapping), and
// archives rows stored as spam that are not archived yet. Leaves updated_at
// alone: this is a migration, not an edit. Prints counts only, never ids,
// bodies or emails. Safe to run twice: the second run finds nothing to change.
//
// Dry run (read-only key; vite-node resolves the @/ alias through vitest.config.ts):
//   op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/backfill-feedback-status.ts
// Apply: the same with a full-access key and `-- --apply` at the end (see the
// plan's "After merge" for the write command).
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { statusBackfillPatch } from '@/lib/feedback/status'

const BATCH_SIZE = 400

async function main() {
  const apply = process.argv.includes('--apply')
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT
  if (!sa) {
    console.error('Set FIREBASE_SERVICE_ACCOUNT (run via scripts/with-prod-env-ro.mjs or with-prod-env.mjs)')
    process.exit(1)
  }
  if (!getApps().length) initializeApp({ credential: cert(JSON.parse(sa)) })
  const db = getFirestore()

  const snap = await db.collection('feedback').select('status', 'archived_at').get()
  const now = new Date().toISOString()
  const moves = new Map<string, number>() // "acknowledged -> open" → count
  const writes: Array<{ ref: FirebaseFirestore.DocumentReference; patch: Record<string, string> }> = []
  let archived = 0
  for (const doc of snap.docs) {
    const data = doc.data()
    const patch = statusBackfillPatch(data, now)
    const from = typeof data.status === 'string' ? data.status : '(missing)'
    const label = patch ? `${from} -> ${patch.status}` : `${from} (unchanged)`
    moves.set(label, (moves.get(label) ?? 0) + 1)
    if (!patch) continue
    if (patch.archived_at) archived++
    writes.push({ ref: doc.ref, patch })
  }

  console.log(`feedback rows: ${snap.size}; to change: ${writes.length}; spam to archive: ${archived}`)
  for (const [label, n] of [...moves].sort()) console.log(`  ${label}: ${n}`)

  if (!apply) {
    console.log('Dry run. Re-run with -- --apply and a full-access key to write.')
    return
  }
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    const batch = db.batch()
    for (const w of writes.slice(i, i + BATCH_SIZE)) batch.update(w.ref, w.patch)
    await batch.commit()
  }
  console.log(`Applied ${writes.length} change(s).`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
```

- [ ] **Step 6: Check the script compiles and loads.** `tsconfig.json` includes `**/*.ts`, so `npm run type-check` covers it, as it covers `scripts/eval-prep-draft.ts`. Also run `env -u FIREBASE_SERVICE_ACCOUNT npx vite-node --config vitest.config.ts scripts/backfill-feedback-status.ts`: expected output is the `Set FIREBASE_SERVICE_ACCOUNT` line and exit 1 (proves it loads and resolves `@/`). Do not run it against any database.

- [ ] **Step 7: Run** `npm test`, `npm run lint`, then build and type-check (Verification commands). Commit: `Loop states: status helpers and backfill script (#281)`.

---

### Task 2: The read endpoint and Sam's prototype feedback read through the helpers

The host read API returns only `open` or `closed` from this task on, and Sam's "resolved" mark follows the new states.

**Files:**
- Modify: `app/api/feedback/read/route.ts`
- Modify: `app/api/feedback/read/__tests__/route.test.ts`
- Modify: `lib/types/index.ts` (the `ReadItem.status` field only)
- Modify: `lib/agent/prototype-feedback.ts`
- Modify: `lib/agent/__tests__/prototype-feedback.test.ts`
- Modify: `lib/api/prototype-feedback.ts`
- Modify: `lib/api/__tests__/prototype-fetchers.test.ts`

- [ ] **Step 1: Write the failing tests.**

In `app/api/feedback/read/__tests__/route.test.ts`:
- Change the expected item in the existing "shape" test (the `expect(body.items[0]).toEqual({...})` near line 201) from `status: 'new'` to `status: 'open'`. The `row()` fixture keeps `status: 'new'`, so this test now proves an old stored value is mapped.
- Add, in the "spam and paging" describe: `it('maps every stored status to open or closed')`. `feedbackRows = [row(0, { status: 'acknowledged' }), row(1, { status: 'in_progress' }), row(2, { status: 'done' }), row(3, { status: 'wontfix' }), row(4, { status: 'closed' }), row(5, { status: 'open' }), row(6, { status: undefined })]`. Expect `body.items.map((i) => i.status)` to equal `['open', 'open', 'closed', 'closed', 'closed', 'open', 'open']`, and `JSON.stringify(body)` to contain none of `'"new"'`, `'acknowledged'`, `'in_progress'`, `'"done"'`, `'wontfix'`, `'spam'`.
- The existing spam tests ("excludes spam rows", "scans past a full batch of spam…", "returns a cursor when the scan stops on the batch cap", and the legacy-slug spam case near line 421) stay as they are and must still pass: legacy spam stays hidden.

In `lib/agent/__tests__/prototype-feedback.test.ts`:
- Replace `it('marks done/wontfix as resolved')` with `it('marks closed items resolved, old closed values included')`: rows with statuses `closed`, `done`, `wontfix`, `open`, `new`, `acknowledged`, `in_progress`, and one with `status: undefined` → `resolved` equals `[true, true, true, false, false, false, false, false]`.

In `lib/api/__tests__/prototype-fetchers.test.ts`, in `describe('fetchPrototypeFeedback')`:
- Add `it('skips rows still stored as spam')`: rows `a: fb('live note', '2026-10-28T10:00:00Z', 'byside')` and `b: { ...fb('spam note', '2026-10-29T10:00:00Z', 'byside'), status: 'spam' }` → items contain `'live note'` and not `'spam note'`.
- Add `it('keeps a closed row and marks it resolved')`: one row `{ ...fb('closed note', '2026-10-28T10:00:00Z', 'byside'), status: 'closed' }` → `items[0].resolved === true`.

- [ ] **Step 2: Run** `npx vitest run app/api/feedback/read lib/agent/__tests__/prototype-feedback.test.ts lib/api/__tests__/prototype-fetchers.test.ts`. Expect: the shape test, the mapping test, the resolved test and the spam-skip test fail.

- [ ] **Step 3: Implement.**

`lib/types/index.ts`, in `interface ReadItem`, replace `status: FeedbackStatus` with:

```ts
  status: 'open' | 'closed' // normalized (lib/feedback/status.ts); never an older value
```

(Task 4 changes this to `FeedbackStatus` when that type becomes `'open' | 'closed'`.)

`app/api/feedback/read/route.ts`:
- Import `isHiddenFeedback, normalizeFeedbackStatus` from `@/lib/feedback/status`. Drop `FeedbackStatus` from the `@/lib/types` import.
- In `scanOneId`, replace `if (data.status !== 'spam' && !data.archived_at) kept.push({ id: doc.id, data })` with `if (!isHiddenFeedback(data)) kept.push({ id: doc.id, data })`. Update the function's comment to "keeping up to limit + 1 live rows (not archived, and not stored as spam)".
- In the item mapping, replace `status: data.status as FeedbackStatus,` with `status: normalizeFeedbackStatus(data.status),`.
- In the header comment, change the paragraph "Spam is filtered in code rather than with a `status !=` filter…" to: "Archived rows, and rows still stored as spam (before the #281 backfill archives them), are filtered in code rather than with a `status !=` filter, so the existing `project_id asc + created_at desc` index serves each query and no new composite index is needed. That means one page can take several batches; the batch cap bounds the work and hands back a cursor past it. Status is mapped to open or closed (`normalizeFeedbackStatus`), so a host never sees an older value."

`lib/agent/prototype-feedback.ts`:
- Import `normalizeFeedbackStatus` from `@/lib/feedback/status`.
- `resolved: normalizeFeedbackStatus(r.status) === 'closed',`
- Comment on the `resolved` field: `// status is closed (old done/wontfix included) — keep but mark so Sam doesn't re-raise`.

`lib/api/prototype-feedback.ts`:
- Import `isHiddenFeedback` from `@/lib/feedback/status`.
- Replace `.filter((r) => !r.archived_at)` with `.filter((r) => !isHiddenFeedback(r))`.
- Replace the comment above it with: "Archived rows (#232), and rows still stored as spam before the #281 backfill archives them, are dropped in memory after the fetch: they are rare, so over-fetching by a few rows is cheaper than a new composite index." Remove the now duplicate comment a few lines up ("Archived rows are dropped after the query, so Sam may see fewer than `limit` items…") or merge it into this one; keep the "may see fewer than `limit`" point.

- [ ] **Step 4: Run the tests again.** Expect: pass.

- [ ] **Step 5: Run** `npm test`, `npm run lint`, build and type-check. Commit: `Loop states: read API and Sam see only open or closed (#281)`.

---

### Task 3: No email to the submitter on a status change

Removes the "Update on your feedback" email and the address helper only it used. PATCH still accepts the old values in this task; Task 4 narrows it.

**Files:**
- Modify: `app/api/admin/feedback/[id]/route.ts`
- Modify: `app/api/admin/feedback/[id]/__tests__/route.test.ts`
- Modify: `lib/feedback/inbound.ts`
- Modify: `lib/feedback/__tests__/inbound.test.ts`

- [ ] **Step 1: Write the failing test** in `app/api/admin/feedback/[id]/__tests__/route.test.ts`. Keep the `vi.mock('resend', …)` and `mockResendSend` so a reintroduced send would be caught.
- Delete these four tests: "updates status and notifies submitter on acknowledged", "does not re-notify when status does not change", "does not notify on intermediate statuses like in_progress", "does not send email when submitter_email is null".
- Add `it('never emails the submitter, whatever the status change')`: the default `mockDocGet` row has `submitter_email: 'sam@example.com'` and `status: 'new'`. For each of `'acknowledged'` and `'done'` (the two that emailed before), PATCH `{ status }` → 200, `mockUpdate` called with that status, and after the loop `expect(mockResendSend).not.toHaveBeenCalled()`.
- In the test "accepts spam and never emails the submitter about it", leave it for now (Task 4 replaces it).
- Change the file header comment to: "Updates status / internal_notes / github_issue_url / archived. Never emails the submitter (#281)."

In `lib/feedback/__tests__/inbound.test.ts`:
- Remove `feedbackReplyAddress` from the import.
- Add above the round-trip describe a local encoder that copies the address format the removed helper produced:

```ts
// The address the removed "Update on your feedback" email (#281) set as
// Reply-To. Replies to those emails still arrive, so the parser must keep
// reading this form: feedback+h-<id as lowercase hex>@<inbox host>.
function sentAddress(feedbackId: string): string {
  const hex = Buffer.from(feedbackId, 'utf8').toString('hex')
  return `feedback+h-${hex}@${FEEDBACK_INBOX_HOST}`
}
```

- Delete `describe('feedbackReplyAddress', …)` (its three tests test the encoder, which is gone).
- In `describe('reply address round trip')`, replace each `feedbackReplyAddress(REAL_ID)` with `sentAddress(REAL_ID)`. These three tests must pass before and after the source change.

- [ ] **Step 2: Run** `npx vitest run "app/api/admin/feedback/[id]/__tests__/route.test.ts" lib/feedback/__tests__/inbound.test.ts`. Expect: "never emails the submitter…" fails (the route still sends on `acknowledged`).

- [ ] **Step 3: Implement.**

`app/api/admin/feedback/[id]/route.ts`:
- Remove `import { Resend } from 'resend'` and `import { feedbackReplyAddress } from '@/lib/feedback/inbound'`.
- Remove the `NOTIFY_ON` constant and its comment.
- Remove the whole block from `// Notify submitter on first transition into acknowledged/done.` through the end of its `if (…) { try { … } catch … }`.
- PATCH header comment becomes: `// PATCH /api/admin/feedback/[id] — admins and collaborators+ on the row's app: update status / internal_notes / github_issue_url / archived. Never emails the submitter (#281): Loop promises the sender nothing.`

`lib/feedback/inbound.ts`:
- Delete `export function feedbackReplyAddress(…) { … }`.
- Keep `FEEDBACK_INBOX_HOST`, `FEEDBACK_INBOX_LOCALPART`, `ENCODED_TAG_PREFIX`, `decodeTag` and everything below.
- In the header comment, replace the two bullets "outbound notification sets Reply-To to this" / "Resend forwards inbound mail here to our webhook" with:

```ts
//   - the "Update on your feedback" email set Reply-To to this until #281
//     removed that email; replies to the ones already sent still arrive
//   - Resend forwards inbound mail here to our webhook
```

- [ ] **Step 4: Check for other callers:** `git grep -n feedbackReplyAddress -- ':!docs/archive'` must print nothing except plan or spec files under `docs/superpowers/`.

- [ ] **Step 5: Run the tests again.** Expect: pass. Then `npm test`, `npm run lint`, build and type-check. Commit: `Loop: no email to the submitter on a status change (#281)`.

---

### Task 4: Two states in the admin API, the writes and the inbox

The type changes to the two states; every write uses them; the admin list, PATCH and to-github answer them; the inbox offers them.

**Files:**
- Modify: `lib/types/index.ts`
- Modify: `lib/feedback/status.ts`
- Modify: `app/api/admin/feedback/route.ts` and `__tests__/route.test.ts`
- Modify: `app/api/admin/feedback/[id]/route.ts` and `__tests__/route.test.ts`
- Modify: `app/api/admin/feedback/[id]/to-github/route.ts` and `__tests__/route.test.ts`
- Modify: `app/api/feedback/route.ts` and `__tests__/route.test.ts`
- Modify: `app/api/webhooks/resend/inbound/route.ts` and `__tests__/route.test.ts`
- Modify: `components/admin/FeedbackInbox.tsx` and `components/admin/__tests__/FeedbackInbox.test.tsx`
- Modify: `lib/copy.ts`
- Modify: `lib/feedback/__tests__/github.test.ts` (fixture only)
- Modify: `scripts/seed-72-feedback.mjs` (fixture values only)

- [ ] **Step 1: Write the failing tests.**

`app/api/admin/feedback/__tests__/route.test.ts`:
- Update the header comment: "Filters: ?projectId=...&status=open|closed&type=... project_id is a Firestore filter; status, type, spam and archived are applied in memory."
- Replace "filters by status" with `it('filters by status in memory, with no Firestore status filter')`: docs with statuses `new`, `acknowledged`, `in_progress`, `done`, `wontfix`, `open`, `closed`, and one with no status (ids `s-new`, `s-ack`, `s-prog`, `s-done`, `s-wont`, `s-open`, `s-closed`, `s-none`). `?status=open` → ids `['s-new', 's-ack', 's-prog', 's-open', 's-none']`, every returned `status === 'open'`, and `whereCalls.find((w) => w.field === 'status')` is undefined. Then (fresh mock) `?status=closed` → `['s-done', 's-wont', 's-closed']`, every `status === 'closed'`.
- Add `it('maps old stored values in the default view')`: docs `new`, `done`, `wontfix` → statuses `['open', 'closed', 'closed']`.
- Change "rejects invalid status" to cover old values: for each of `banana`, `new`, `acknowledged`, `in_progress`, `done`, `wontfix`, `spam` → 400 `{ error: 'Invalid status' }`.
- Replace "composes projectId + status": `?projectId=sample-cafe&status=open` → `whereCalls` contains the `project_id` filter and no `status` filter.
- Keep "hides spam rows from the default view (in memory)" (expected ids stay `['f1', 'f3']`) and add `expect(rows.map((r) => r.status)).toEqual(['open', 'closed'])`.
- Replace "returns spam rows when explicitly filtered" with `it('shows a legacy spam row as closed under include_archived')`: docs `f1` `new`, `f2` `spam` → `?include_archived=1` returns both, `f2` with `status: 'closed'`; `?status=closed&include_archived=1` returns only `f2`; `?status=closed` (no archived) returns nothing.
- In `describe('archived rows')`, change `'?status=new'` to `'?status=open'` in "still hides archived rows under a status filter".

`app/api/admin/feedback/[id]/__tests__/route.test.ts`:
- Replace every `status: 'acknowledged'` / `'in_progress'` request body in the auth and 404 tests with `status: 'closed'`.
- Add `it('accepts open and closed')`: PATCH `{ status: 'closed' }` → 200 and `mockUpdate` patch `status: 'closed'`; PATCH `{ status: 'open' }` → 200, patch `status: 'open'`.
- Add `it('rejects every old status value')`: for each of `new`, `acknowledged`, `in_progress`, `done`, `wontfix`, `spam` → 400 `{ error: 'Invalid status' }`; after the loop `mockUpdate` not called.
- Delete "accepts spam and never emails the submitter about it".
- Change Task 3's "never emails the submitter…" loop to `['closed', 'open']`.
- Add `it('answers the mapped status when the stored value is old')`: `mockDocGet` row with `status: 'acknowledged'`; PATCH `{ internal_notes: 'x' }` → response JSON `status === 'open'`. Same with stored `status: 'done'` and PATCH `{ archived: true }` → `status === 'closed'`.

`app/api/admin/feedback/[id]/to-github/__tests__/route.test.ts`:
- `baseFeedback.status`: `'open' as const`.
- Add `it('answers the mapped status when the stored value is old')`: `mockDocGet` returns `{ ...baseFeedback, status: 'acknowledged' }` → the success response has `status: 'open'`. And for the idempotent path: `{ ...baseFeedback, status: 'done', github_issue_url: 'https://github.com/x/y/issues/1' }` → response `status: 'closed'`, GitHub not called.

`app/api/feedback/__tests__/route.test.ts`: in "happy path writes the doc…", `expect(written.status).toBe('open')`.

`app/api/webhooks/resend/inbound/__tests__/route.test.ts`:
- Change the default `mockFeedbackGet` data (near line 299, and the initial value near line 51) from `{ status: 'acknowledged' }` to `{ status: 'closed' }`.
- Rename "writes a reply with the fetched body and bumps the parent to new" to "writes a reply with the fetched body and reopens the parent", and expect `patch.status` to be `'open'` (keep `archived_at` null and `updated_at` string).

`lib/feedback/__tests__/github.test.ts`: fixture `status: 'open'` (type fix; no new case).

`components/admin/__tests__/FeedbackInbox.test.tsx`:
- Fixture `row()`: `status: 'open'`.
- New `describe('FeedbackInbox states')`:
  - `it('the status filter offers all, Open and Closed only')`: `const filter = await screen.findByRole('combobox', { name: copy.adminFeedback.statusFilter })`; its options' `value`s are `['', 'open', 'closed']` and texts `['all', 'Open', 'Closed']`.
  - `it('choosing Closed refetches with status=closed')`: change the filter to `closed`; `waitFor` a list call whose URL contains `status=closed`.
  - `it('the badge shows the saved state')`: `lists = [[row('a'), row('b', { status: 'closed' })]]`; expect `screen.getAllByText('Open')` and `screen.getAllByText('Closed')` to include the badges (the select options carry the same words, so assert on elements with the badge's `title="Current saved status"`: `screen.getAllByTitle('Current saved status').map((e) => e.textContent)` equals `['Open', 'Closed']`).
  - `it('closing an item PATCHes status closed')`: `lists = [[row('a')]]`; `const select = await screen.findByRole('combobox', { name: copy.adminFeedback.statusSelect })`; its option values are `['open', 'closed']`; change it to `closed`; click the button named `Save`; `waitFor` one PATCH to `/api/admin/feedback/a` with body `JSON.stringify({ status: 'closed', internal_notes: null })`.
- The existing bulk tests stay and must still pass.

- [ ] **Step 2: Run** `npx vitest run app/api/admin/feedback app/api/feedback app/api/webhooks/resend/inbound components/admin lib/feedback`. Expect: the new and changed cases fail.

- [ ] **Step 3: Implement.**

`lib/types/index.ts`:

```ts
// Loop states (#281): open (still needs attention) or closed (dealt with).
// Rows stored before #281 may hold an older value until the backfill; every
// read maps it through normalizeFeedbackStatus (lib/feedback/status.ts).
export type FeedbackStatus = 'open' | 'closed'
```

and in `interface ReadItem` put back `status: FeedbackStatus` (drop Task 2's inline union and its comment).

`lib/feedback/status.ts`: add `import type { FeedbackStatus } from '@/lib/types'`; type the constant `export const FEEDBACK_STATUSES: readonly FeedbackStatus[] = ['open', 'closed']`; replace each `'open' | 'closed'` annotation (the guard, `normalizeFeedbackStatus`'s return, `statusBackfillPatch`'s return) with `FeedbackStatus`.

`app/api/admin/feedback/route.ts`:
- Import `isFeedbackStatus, isHiddenFeedback, normalizeFeedbackStatus` from `@/lib/feedback/status`; import only `FeedbackType` from `@/lib/types`. Delete `ALLOWED_STATUSES`.
- Validation: `if (status && !isFeedbackStatus(status)) return NextResponse.json({ error: 'Invalid status' }, { status: 400 })`.
- `runQuery` loses the `if (status) query = query.where('status', '==', status)` line.
- Replace the spam block and the archived block after the type filter with:

```ts
  // Archived rows (#232), and rows still stored as spam before the #281
  // backfill archives them, are hidden unless the caller opts in. In memory,
  // like the type filter: no extra index.
  if (!includeArchived) {
    rows = rows.filter((r) => !isHiddenFeedback(r))
  }

  // Rows stored before #281 carry an older value: map every row, then filter
  // on the mapped value, so ?status= gives the same answer before and after the
  // backfill. In memory: the default view already reads every row.
  rows = rows.map((r) => ({ ...r, status: normalizeFeedbackStatus(r.status) }))
  if (status) {
    rows = rows.filter((r) => r.status === status)
  }
```

- Header comment: "Filters (all optional, all AND-ed): ?projectId=...&status=open|closed&type=... Only project_id goes to Firestore (the existing project_id + created_at index); status, type, archived and legacy spam are filtered in memory, since the result set is small (admin UI, not user-facing)."

`app/api/admin/feedback/[id]/route.ts`:
- Import `isFeedbackStatus, normalizeFeedbackStatus` from `@/lib/feedback/status`. Remove the `FeedbackStatus` import and `ALLOWED_STATUSES`.
- Status validation: `if (!isFeedbackStatus(s)) return NextResponse.json({ error: 'Invalid status' }, { status: 400 })`, then `patch.status = s`.
- Response: `return NextResponse.json({ id, ...existing, ...patch, status: normalizeFeedbackStatus(patch.status ?? existing.status) })`.

`app/api/admin/feedback/[id]/to-github/route.ts`: import `normalizeFeedbackStatus`; build the row as

```ts
  const data = snap.data() as Omit<Feedback, 'id'>
  // Stored rows from before #281 may carry an older status; answer the mapped one.
  const feedback = { id, ...data, status: normalizeFeedbackStatus(data.status) } as Feedback
```

Both returns (idempotent and after creating the issue) then carry the mapped status. `buildGithubIssue` does not read status; no change there.

`app/api/feedback/route.ts`: in the `db.collection('feedback').add({...})` call, `status: 'open',`.

`app/api/webhooks/resend/inbound/route.ts`, in `writeLoopReply`:

```ts
  // A reply reopens the parent feedback (#281: a closed item is open again),
  // so it resurfaces in the admin's default view, and refreshes updated_at.
  // It also unarchives the row (#232), since archived rows are hidden from the inbox.
  await feedbackRef.update({
    status: 'open',
    archived_at: null,
    updated_at: new Date().toISOString(),
  })
```

Update the comment above `writeLoopReply` ("Append the Loop reply and bump the feedback row") to "Append the Loop reply and reopen the feedback row".

`lib/copy.ts`, in `adminFeedback`, add after `bulkFailed`:

```ts
    // Loop states (#281). The filter's heading reuses statusHeading.
    statusHeading: 'Status',
    statusFilter: 'Filter by status',
    statusSelect: 'Status',
    statusAll: 'all',
    statusLabels: { open: 'Open', closed: 'Closed' },
```

`components/admin/FeedbackInbox.tsx`:
- Import `FEEDBACK_STATUSES` from `@/lib/feedback/status`. Delete the local `STATUSES`.
- `STATUS_STYLES`:

```ts
const STATUS_STYLES: Record<FeedbackStatus, string> = {
  open: 'bg-blue-100 text-blue-700',
  closed: 'bg-gray-200 text-gray-600',
}
```

- Filter label: the span text becomes `{copy.adminFeedback.statusHeading}`; the `<select>` gets `aria-label={copy.adminFeedback.statusFilter}`; the empty option text becomes `{copy.adminFeedback.statusAll}`; options map `FEEDBACK_STATUSES` with text `{copy.adminFeedback.statusLabels[s]}`.
- Badge text: `{copy.adminFeedback.statusLabels[item.status]}` (keep `title="Current saved status"`).
- Row select: `aria-label={copy.adminFeedback.statusSelect}`; options map `FEEDBACK_STATUSES` with text `copy.adminFeedback.statusLabels[s]`.
- Leave the Type filter, the archive controls and everything else as they are.

`scripts/seed-72-feedback.mjs`: the three fixture rows' `status` become `'open'`, `'open'`, `'closed'`.

- [ ] **Step 4: Sweep for old values.** `git grep -nE "acknowledged|in_progress|wontfix|'spam'|status: 'new'|status=spam" -- app components lib scripts ':!**/__tests__/**'` must list only `lib/feedback/status.ts` (its comment and `LEGACY_CLOSED`) and nothing else that reads or writes a feedback status. Test files may still name old values where a test feeds them in as stored data.

- [ ] **Step 5: Run the tests again.** Expect: pass. Then `npm test`, `npm run lint`, build and type-check. Commit: `Loop states: open and closed in the admin API, the writes and the inbox (#281)`.

---

### Task 5: Docs

**Files:**
- Modify: `lib/feedback/READ.md`
- Modify: `lib/feedback/README.md`
- Modify: `docs/loop.md`
- Modify: `docs/data-model.md`
- Modify: `docs/changelog.md`

- [ ] **Step 1: `lib/feedback/READ.md`.**
  - In the response example, `"status": "open",`.
  - Replace the `status` bullet with: "- `status`: `open` or `closed`. `open`: the item still needs attention. `closed`: it was dealt with (fixed, passed on, or not worth doing). Archived items (tests and spam) are never listed. Until 2026-11-28 this was one of `new`, `acknowledged`, `in_progress`, `done` or `wontfix`; those values are no longer returned (#281)."
  - In the paragraph about short pages, "(for example when many recent rows were spam)" becomes "(for example when many recent rows were archived)".

- [ ] **Step 2: `lib/feedback/README.md`.** In "Side effects on success", `status: "new"` becomes `status: "open"`.

- [ ] **Step 3: `docs/loop.md`.** In "Triage + Convert to GitHub", the first sentence becomes "Submissions appear at `/admin/feedback` (admin-gated) with a state, internal notes, and a **Convert to GitHub issue** button." Then add after the section's numbered list:

```markdown
### States

An item is **open** (still needs attention) or **closed** (dealt with: fixed,
passed on, or not worth doing). New items arrive open. The GitHub issue is a
link on the item, not a state: closing the issue does not close the item.
**Archive** hides tests and spam; "Show archived" in the inbox lists them again,
and a deep link to an item shows archived items too. Nothing is emailed to the
sender when an item changes state. A sender who replies to an older "Update on
your feedback" email (sent before #281) still lands the reply on the item, which
reopens it and takes it out of the archive. Items stored before #281 with one of
the six older states are read as open or closed by `lib/feedback/status.ts`
until `scripts/backfill-feedback-status.ts` rewrites them.
```

- [ ] **Step 4: `docs/data-model.md`.** There is no `feedback` line today. Add after the `apps` line:

```markdown
- **feedback** — Loop submissions from the widget (`POST /api/feedback`): `project_id` (canonical app slug; older rows may hold a legacy slug), `type` (bug | idea | other), `body`, `submitter_email`, `submitter_uid`, `submitter_email_verified?`, `page_url`, `user_agent`, `viewport`, `status`, `internal_notes`, `github_issue_url`, `archived_at?`, `has_capture?`, timestamps. `status` is `open` | `closed` since #281 (2026-11-28); rows written before carry `new`, `acknowledged`, `in_progress`, `done`, `wontfix` or `spam` until `scripts/backfill-feedback-status.ts` runs, and every read maps them through `normalizeFeedbackStatus` (`lib/feedback/status.ts`); a row still stored as `spam` is hidden as if archived. `archived_at` set = hidden from the inbox and the read API. Replies (inbound email, admin notes) live in `feedback/{id}/replies`.
```

- [ ] **Step 5: `docs/changelog.md`.** Prepend under the intro (above the 2026-11-28 dashboard entry), filling in the PR number at merge:

```markdown
**2026-11-28 (Loop states: open and closed, PR #NNN, PR 1 of #281; takes in #278):** Loop had six states (`new`, `acknowledged`, `in_progress`, `done`, `wontfix`, `spam`) and `acknowledged` emailed the submitter a promise of follow-up that nothing tracked. Now an item is `open` or `closed`; the GitHub issue is a link, not a state; archive is for tests and spam. The "Update on your feedback" email is gone (no email to the sender on any change), with the address helper only it used (`feedbackReplyAddress`); the inbound reply route stays for replies to emails already sent, and a reply now reopens the item. One mapping (`lib/feedback/status.ts`): `new`, `acknowledged`, `in_progress`, missing or unknown → open; `done`, `wontfix`, `spam` → closed, spam also archived. Every read goes through it (admin list, PATCH and to-github responses, the read API, Sam's prototype feedback), so no endpoint returns an old value before or after the backfill (`scripts/backfill-feedback-status.ts`, dry run by default). The admin list's status filter now runs in memory; PATCH and `?status=` accept only `open` and `closed`. The read contract (`lib/feedback/READ.md`) says `open` or `closed`. A spam row not yet archived no longer reaches Sam's prompt (it used to, marked unresolved). The `status + created_at` index is now unused and left in place. Spec `docs/superpowers/specs/2026-11-28-loop-states-design.md`, plan `docs/superpowers/plans/2026-11-28-loop-states.md`.
```

- [ ] **Step 6:** `npm run lint` (docs are not linted, but run it to keep the commit clean). Commit: `docs: Loop states open and closed (#281)`.

CLAUDE.md's "Loop states" Watch line is the controller's to update at session end; not part of this task.

---

## Verification

Run in the worktree `/Users/nico/src/ibuild4you-loop-states`, build first (it generates `lib/build-info.json`, which type-check needs):

```
NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1 npm run build
npm run type-check
npm run lint
npm test
```

All four must pass. Do not commit `lib/build-info.json`.

Headless preview check of the inbox (Playwright headless through `scripts/lib/preview-login.mjs` `launchLoggedIn()`, as `scripts/e2e-143-feedback-focus.mjs` does; push first with `git push origin loop-states:preview --force` and wait 1 to 2 minutes for Vercel). Preview's database holds rows with the old values, so it exercises the mapping without the backfill:

1. https://preview.ibuild4you.com/admin/feedback loads; the Status filter offers exactly all, Open, Closed.
2. Every badge reads Open or Closed; none reads new, acknowledged, in_progress, done, wontfix or spam. The `GET /api/admin/feedback` response (network log) holds only `open` and `closed`.
3. Status Closed lists rows that were done or wontfix; Open lists the rest; neither lists a legacy spam row.
4. Set one test item to Closed and Save: its badge reads Closed, it appears under Closed and not under Open. Set it back to Open.
5. "Show archived" lists archived items and any legacy spam row (as Closed). Archive selected and Unarchive selected still work.
6. Optional: `scripts/e2e-loop-read-key.mjs` still passes, and a read of the preview app's feedback returns only `open` or `closed`.

Preview has `FEEDBACK_NOTIFY_SUPPRESS=on`, so no email check is possible there; the unit test covers the removed send.

## After merge (the controller hands this to Nico)

1. Backfill dry run on production (read-only key):

```
op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/backfill-feedback-status.ts
```

   Expected: counts per move (for example `acknowledged -> open: N`, `spam -> closed: N`) and "Dry run." Nothing written.

2. Backfill apply. It needs a full-access key; the local `FIREBASE_SERVICE_ACCOUNT` has no `private_key`, and `with-prod-env.mjs` lays `.env.local` over the environment, so run the script without the wrapper with the full-access key from 1Password (document `ibuild4you-firestore-admin`, vault dev-secrets). Confirm the form with Nico before running; one option:

```
FIREBASE_SERVICE_ACCOUNT="$(op document get ibuild4you-firestore-admin --vault dev-secrets)" npx vite-node --config vitest.config.ts scripts/backfill-feedback-status.ts -- --apply
```

   Then run step 1 again: every line should read `(unchanged)` and "to change: 0".

3. Handoff note to MusicForge (the only host with a read key; its panel is shelved), in `~/src/.handoff/ibuild4you-musicforge.md` (or that repo's existing channel file there, if it has one under another name): "Loop's read API (`GET /api/feedback/read`) now returns `status` as `open` or `closed` only (#281, 2026-11-28). `open`: still needs attention; `closed`: dealt with. The values `new`, `acknowledged`, `in_progress`, `done` and `wontfix` are no longer returned. Contract: `lib/feedback/READ.md` in ibuild4you. Nothing else in the response changed."

4. Delete the remote branch `loop-status-promises` (the controller asks Nico first).
