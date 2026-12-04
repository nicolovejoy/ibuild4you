# Round drafts: two loose ends — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** (1) A good, paid draft is not lost to one failed store: the store is retried, and a store that still fails leaves one log line with the cost. (2) The preview check `scripts/e2e-round-draft.mjs` stops failing when the note writer ignores an owner's message, by sending its chat messages from a test-cast identity on the maker side.

**Architecture:** Task 1 adds one small helper in `lib/rounds/draft.ts` that runs the existing store transaction up to three times with a fixed one-second pause, injected through `DraftOptions` so tests never sleep. Task 2 changes only the e2e script: the throwaway brief gets the test-cast originator as an `apprentice` participant, and every chat message is posted with that identity's Bearer token from a second browser context. The two tasks touch different code and can be done in either order; both edit the same "Left open" bullet in `CLAUDE.md`, so do them on one branch, one after the other.

**Tech Stack:** Next.js App Router, Firestore Admin SDK, vitest 3.2, headless Playwright (scripts only).

**Spec:** `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md` (sections 4 and 7). Runbook: `docs/runbooks.md`, "Round drafts: the daily check" and "Agent-driven e2e".

## Planner's objections

1. **The Firestore SDK already retries transient store failures.** `runTransaction` in `@google-cloud/firestore` (see `isRetryableTransactionError` in `node_modules/@google-cloud/firestore/build/src/transaction.js`) retries ABORTED, CANCELLED, UNKNOWN, DEADLINE_EXCEEDED, INTERNAL, UNAVAILABLE, UNAUTHENTICATED and RESOURCE_EXHAUSTED up to 5 attempts (`DEFAULT_MAX_TRANSACTION_ATTEMPTS`) with exponential backoff. So an error that escapes `runTransaction` is either a transient outage that outlasted those five attempts, or a deterministic refusal (NOT_FOUND, INVALID_ARGUMENT, PERMISSION_DENIED, FAILED_PRECONDITION) that will fail the same way every time. The outer retry ruled here therefore only helps against an outage of more than a few seconds. It is still cheap and bounded, so the plan keeps it as ruled, with the deterministic codes not retried (Task 1). Do not expect it to change much; the log line is the real gain.
2. **Task 2: the test-cast identity joins as `apprentice`, not `maker`.** Preview really sends email to any `@ibuild4you.com` address (`allowlisted` in `lib/email/email-makers.ts`), and an approve that starts a conversation emails every active `maker` row (`emailMakers`, kind `nudge`). With `test-originator@ibuild4you.com` as a maker, step 6's approve would send it a real email and the grades `suppressed === true` and "no address but the example.com maker" would fail. An `apprentice` row counts as maker activity in chat (`countsAsMakerActivity` in `lib/projects/project-view.ts` is `maker || apprentice`), sets `last_maker_message_at`, and its turns reach the note writer labelled `User`, not `Builder` (`isBuilderSideRole` is `owner || builder`; `lib/api/note-writer.ts:508`), yet `emailMakers` never mails it (it reads `role == 'maker'` rows only; a reminder goes to `requester_email` only). The cron script can use a maker because it never approves. So: same identity, same sign-in as `e2e-round-cron.mjs`, different role.

## Answer: is the curator's cost recorded when the store fails?

Yes, no fix needed. `callCurator` (`lib/rounds/curator.ts:281`) awaits `logAnthropicCall` with route `round.curate` right after the model answers and before it returns, so before the check and the store. `logAnthropicCall` (`lib/observability/anthropic.ts`) prints an `anthropic_call` stdout line carrying `cost_usd`, then writes the `api_usage` row through its own `getAdminDb()` handle and swallows errors. If Firestore is down for that write too, the row is missing, but the `anthropic_call` line and an `api_usage_write_failed` line are in `vercel logs`. The new `round_draft_store_failed` line also carries `cost_usd`.

## Global Constraints

- Clarity over cleverness; a small local helper, no general retry library; no new dependencies.
- User-facing text lives in `lib/copy.ts` (none is expected in either task).
- Comments where it is not obvious.
- Log lines are one JSON object with an `event` field, through the `log(event, fields)` helper already in `lib/rounds/draft.ts`. Never log an email address or a secret value.
- TDD for Task 1: write the failing tests first.
- The last check of each code task: `npm run lint`, `npm test`, `npm run build` and `npm run type-check`. In a worktree, `build` and `type-check` are both required (CLAUDE.md, "Gotchas"); a worktree build needs dummy `NEXT_PUBLIC_FIREBASE_*` env values (see memory note "Worktree build needs dummy NEXT_PUBLIC_FIREBASE_* env").
- Do not read any file whose name starts with `.env`.

## Review Focus

1. A store whose commit landed but whose answer was lost (DEADLINE_EXCEEDED after the write) is retried: the retry must write the same draft id, so there is one draft, not two. Pinned by Task 1's "landed but reported a failure" test.
2. The project was deleted while the curator ran: NOT_FOUND on `tx.update` must fail at once (one attempt, no pause), not burn two more seconds. Pinned by Task 1's NOT_FOUND test.
3. The 300-second function limit: the cron can start a draft at 45 s and the curator can take 240 s, so a store that hangs in the SDK's own backoff may be killed mid-retry. Then no `round_draft_store_failed` line is written and the running lock expires by itself after 5 minutes (`RUNNING_LOCK_MS`), which is today's behaviour. Accepted; the pause is kept at 1 s so the retries add 2 s of waiting at most. Noted in the runbook line.
4. Task 2: the test-cast identity must never be emailed on preview. The existing grade "no address but the example.com maker was in the send list" now guards exactly that; it must stay.
5. Task 2: the speaker's Firebase token is taken once in step 1 and reused in step 9 (minutes later). ID tokens last an hour and the run takes about 15 minutes, so this holds; if the run ever gets longer, step 9 would answer 401.

---

### Task 1: Retry the store of a paid draft, and log when it still fails

**Files:**
- Modify: `lib/rounds/draft.ts` (the `DraftOptions` type at line 36; the store transaction at lines 300-307 of `makeDraft`)
- Test: `lib/rounds/__tests__/draft.test.ts`
- Modify: `docs/runbooks.md` ("Round drafts: the daily check", the "Other events" list)
- Modify: `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md` (section 7, "Stops")
- Modify: `CLAUDE.md` (Next Steps, the "Left open" bullet, first sentence only)
- No change: `docs/data-model.md` (no field is added or changed), `app/api/rounds/route.ts`, `lib/rounds/cron.ts` (their catch blocks keep working as today because the error is rethrown).

**Interfaces:**
- Consumes: nothing from Task 2.
- Produces: `DraftOptions` gains `sleep?: (ms: number) => Promise<void>`. Exported constants `STORE_ATTEMPTS = 3` and `STORE_RETRY_PAUSE_MS = 1000` from `lib/rounds/draft.ts`. Log events `round_draft_store_retried` and `round_draft_store_failed`.

**Design decisions (binding):**
- Attempts: 3 in total. Pause: 1000 ms between attempts, fixed (2 s of waiting at most).
- Not retried: errors whose numeric `code` is 3 (INVALID_ARGUMENT), 5 (NOT_FOUND), 7 (PERMISSION_DENIED) or 9 (FAILED_PRECONDITION). Anything else, including an error with no `code`, is retried.
- The draft ref (`db.collection('round_drafts').doc()`) is created once, before the email is built, exactly as today, and the same ref is written by every attempt. A retry after a commit that actually landed then rewrites the same doc with the same data: harmless.
- A retry that succeeds logs one line: `round_draft_store_retried` with `project_id`, `draft_id`, `attempts` (the attempt that succeeded, 2 or 3). Reason: it is the only evidence that the retry ever mattered. Then `round_draft_created` follows as today.
- A store that fails for good logs exactly one line: `round_draft_store_failed` with `project_id`, `draft_id` (the id that was never written), `cost_usd` (`draft.cost_usd`), `attempts` (how many were made: 1 for a not-retried code, else 3) and `error` (`err instanceof Error ? err.message : String(err)`). Then the last error is rethrown. `draftRound`'s catch then clears the running lock and rethrows; the route logs `round_draft_route_failed` and answers 500; the cron logs `round_cron_project_failed`. Nothing is written anywhere else and no failed-draft record is attempted.
- `sleep` default: `(ms) => new Promise((resolve) => setTimeout(resolve, ms))`. The route and the cron do not pass it.

- [ ] **Step 1: Write the failing tests**

In `lib/rounds/__tests__/draft.test.ts`:

Change the import of `draftRound` to also import the constants:

```ts
import { draftRound, STORE_ATTEMPTS, STORE_RETRY_PAUSE_MS } from '../draft'
```

Add a sleep spy next to `fake` and `logs`, reset it in `beforeEach`, and pass it through `run`:

```ts
// Injected so a retried store never really waits.
const sleep = vi.fn(async (ms: number) => {
  void ms
})
```

In `beforeEach`: `sleep.mockClear()`. Change `run` to:

```ts
const run = (client: CuratorClient, trigger: 'manual' | 'cron' = 'manual') =>
  draftRound(fake.db, 'p1', { trigger, now: NOW, client, sleep })
```

Add this helper and `describe` block at the end of the file:

```ts
// A Firestore error as the SDK throws it: a message and a numeric gRPC code.
const firestoreError = (message: string, code?: number) =>
  Object.assign(new Error(message), code === undefined ? {} : { code })

// Fails the store's transactions. Call 1 is the reservation and runs for real;
// calls 2, 3 and 4 are the store's attempts. `outcomes[i]` is what attempt i+1
// does: an Error to throw before writing, { landed: Error } to write and then
// throw (a commit whose answer was lost), or undefined to run for real.
function failStore(outcomes: Array<Error | { landed: Error } | undefined>) {
  const real = fake.db.runTransaction.bind(fake.db)
  let call = 0
  return vi.spyOn(fake.db, 'runTransaction').mockImplementation(((
    fn: Parameters<typeof real>[0]
  ) => {
    call++
    const outcome = call >= 2 ? outcomes[call - 2] : undefined
    if (outcome instanceof Error) return Promise.reject(outcome)
    if (outcome) {
      return real(fn).then(() => {
        throw outcome.landed
      })
    }
    return real(fn)
  }) as typeof fake.db.runTransaction)
}

describe('draftRound: storing the paid draft', () => {
  it('a store that fails once is retried after the pause and the draft is stored', async () => {
    failStore([firestoreError('14 UNAVAILABLE: first', 14)])
    const r = await run(answering(goodAnswer).client)

    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    const drafts = fake.all('round_drafts')
    expect(drafts).toHaveLength(1)
    expect(project().round_draft_pending_id).toBe(drafts[0].id)
    expect(project().round_draft_running_until).toBeNull()
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(STORE_RETRY_PAUSE_MS)
    expect(events().filter((e) => e.event === 'round_draft_store_retried')).toEqual([
      { event: 'round_draft_store_retried', project_id: 'p1', draft_id: drafts[0].id, attempts: 2 },
    ])
    expect(events().filter((e) => e.event === 'round_draft_created')).toHaveLength(1)
    expect(events().filter((e) => e.event === 'round_draft_store_failed')).toHaveLength(0)
    expect(sendApprovalEmail).toHaveBeenCalledTimes(1)
  })

  it('a first attempt that landed but reported a failure leaves one draft, not two', async () => {
    failStore([{ landed: firestoreError('4 DEADLINE_EXCEEDED: lost answer', 4) }])
    const r = await run(answering(goodAnswer).client)

    expect(r.body).toMatchObject({ state: 'pending', reused: false })
    const drafts = fake.all('round_drafts')
    expect(drafts).toHaveLength(1)
    expect(r.body.draft_id).toBe(drafts[0].id)
    expect(project().round_draft_pending_id).toBe(drafts[0].id)
  })

  it('three failed attempts log round_draft_store_failed once and rethrow the last error', async () => {
    const spy = failStore([
      firestoreError('14 UNAVAILABLE: first', 14),
      firestoreError('second, with no code'),
      firestoreError('4 DEADLINE_EXCEEDED: third', 4),
    ])
    const { client, stream } = answering(goodAnswer)
    await expect(run(client)).rejects.toThrow('4 DEADLINE_EXCEEDED: third')

    // The reservation, then exactly STORE_ATTEMPTS store attempts.
    expect(STORE_ATTEMPTS).toBe(3)
    expect(spy).toHaveBeenCalledTimes(1 + STORE_ATTEMPTS)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep.mock.calls).toEqual([[STORE_RETRY_PAUSE_MS], [STORE_RETRY_PAUSE_MS]])
    expect(STORE_RETRY_PAUSE_MS).toBe(1000)
    const failed = events().filter((e) => e.event === 'round_draft_store_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({
      project_id: 'p1',
      draft_id: expect.any(String),
      attempts: 3,
      error: '4 DEADLINE_EXCEEDED: third',
    })
    expect(failed[0].cost_usd).toBeGreaterThan(0)
    expect(Object.keys(failed[0]).sort()).toEqual(
      ['attempts', 'cost_usd', 'draft_id', 'error', 'event', 'project_id'].sort()
    )
    // Today's behaviour after the throw: no draft, the lock cleared, one model call.
    expect(fake.all('round_drafts')).toHaveLength(0)
    expect(project().round_draft_running_until).toBeNull()
    expect(project().round_draft_pending_id ?? null).toBeNull()
    expect(events().filter((e) => e.event === 'round_draft_created')).toHaveLength(0)
    expect(sendApprovalEmail).not.toHaveBeenCalled()
    expect(stream).toHaveBeenCalledTimes(1)
  })

  it('NOT_FOUND is not retried: one attempt, no pause', async () => {
    const spy = failStore([firestoreError('5 NOT_FOUND: no entity to update', 5)])
    await expect(run(answering(goodAnswer).client)).rejects.toThrow('5 NOT_FOUND')

    expect(spy).toHaveBeenCalledTimes(2)
    expect(sleep).not.toHaveBeenCalled()
    const failed = events().filter((e) => e.event === 'round_draft_store_failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ project_id: 'p1', attempts: 1 })
  })

  it.each([3, 7, 9])('code %i is not retried either', async (code) => {
    const spy = failStore([firestoreError(`${code} refused`, code)])
    await expect(run(answering(goodAnswer).client)).rejects.toThrow('refused')
    expect(spy).toHaveBeenCalledTimes(2)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('a store that works the first time pauses never and logs no retry', async () => {
    await run(answering(goodAnswer).client)
    expect(sleep).not.toHaveBeenCalled()
    expect(events().filter((e) => e.event === 'round_draft_store_retried')).toHaveLength(0)
  })
})
```

If `vi.spyOn(fake.db, 'runTransaction')` does not type-check because `fake.db` is typed as `Firestore`, keep the spy and adjust only the casts; do not change `fake-firestore.ts`.

- [ ] **Step 2: Run the tests to see them fail**

Run: `npx vitest run lib/rounds/__tests__/draft.test.ts`
Expected: FAIL. The import of `STORE_ATTEMPTS` and `STORE_RETRY_PAUSE_MS` is undefined, and the store tests reject on the first failed attempt.

- [ ] **Step 3: Implement in `lib/rounds/draft.ts`**

1. `DraftOptions` becomes:

```ts
type DraftOptions = {
  trigger: 'manual' | 'cron'
  now: Date
  client: CuratorClient
  // The pause between store attempts. Tests pass a stub so nothing really waits.
  sleep?: (ms: number) => Promise<void>
}
```

2. Add near `ZERO_USAGE`, with a comment that says why (paid call; the SDK already retries transient errors inside `runTransaction`, so this outer loop only covers an outage that outlasts it; the short pause keeps the route and the cron inside their 300-second limit, after a curator call of up to 240 seconds):

```ts
export const STORE_ATTEMPTS = 3
export const STORE_RETRY_PAUSE_MS = 1000
// Firestore answers these the same way every time, so a retry cannot help:
// INVALID_ARGUMENT, NOT_FOUND (the project was deleted), PERMISSION_DENIED,
// FAILED_PRECONDITION.
const STORE_NO_RETRY_CODES = new Set([3, 5, 7, 9])
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
```

3. Add a function below `makeDraft`:

```ts
async function storePendingDraft(
  db: Firestore,
  projectId: string,
  draftRef: DocumentReference,
  draft: RoundDraft,
  sleep: (ms: number) => Promise<void>
): Promise<void>
```

Body: loop `attempt` from 1 to `STORE_ATTEMPTS`. Each attempt runs the existing transaction unchanged (`tx.set(draftRef, draft)` and `tx.update(projects/projectId, { round_draft_pending_id: draftRef.id, round_draft_running_until: null })`) with the same `draftRef`. On success: if `attempt > 1`, `log('round_draft_store_retried', { project_id, draft_id: draftRef.id, attempts: attempt })`; return. On a throw: read `code` as `(err as { code?: unknown }).code`; if `STORE_NO_RETRY_CODES.has(code as number)` or `attempt === STORE_ATTEMPTS`, `log('round_draft_store_failed', { project_id, draft_id: draftRef.id, cost_usd: draft.cost_usd, attempts: attempt, error: <message> })` and rethrow `err`; otherwise `await sleep(STORE_RETRY_PAUSE_MS)` and go on. Import `DocumentReference` as a type from `firebase-admin/firestore`.

4. In `makeDraft`, replace the `await db.runTransaction(...)` block at lines 300-307 with:

```ts
  // The draft and the project's pointer to it change together. The call is
  // paid for, so a failed store is tried again (storePendingDraft).
  await storePendingDraft(db, projectId, draftRef, draft, opts.sleep ?? defaultSleep)
```

Nothing else in `makeDraft` or `draftRound` changes. `recordFailure`'s transaction is not retried (out of scope: a failed draft carries no draft to lose, and its cost is in `api_usage`).

- [ ] **Step 4: Run the tests to see them pass**

Run: `npx vitest run lib/rounds/__tests__/draft.test.ts`
Expected: PASS, all tests including the existing ones.

- [ ] **Step 5: Docs**

`docs/runbooks.md`, section "Round drafts: the daily check", in the "Other events" list, add after the `round_cron_project_failed` bullet (the events fire under both triggers; say so):

```
- `round_draft_store_failed` (both triggers): the curator answered, the draft passed its check and was paid for, but storing it failed. The store is tried 3 times, 1 second apart, or once when Firestore answered INVALID_ARGUMENT, NOT_FOUND (the brief was deleted meanwhile), PERMISSION_DENIED or FAILED_PRECONDITION. Carries `project_id`, `draft_id` (an id that was never written), `cost_usd`, `attempts` and `error`. The draft is lost; its cost is in `api_usage` (route `round.curate`), or only in the `anthropic_call` log line when that write failed too (`api_usage_write_failed`). The press answered 500 (`round_draft_route_failed`) or the run counted an error (`round_cron_project_failed`). The call slot stays counted for the day, and no failed key is written, so tomorrow's check tries again. A function killed by the 300-second limit during the retries writes no line at all; the running lock then clears itself after 5 minutes.
- `round_draft_store_retried`: a store attempt failed and a later one worked (`attempts` 2 or 3). The draft is stored as normal; nothing to do.
```

Spec, section 7 "Stops", add a bullet after the approval-email bullet:

```
- A store that fails after a paid, valid answer (added 2026-12-04): the store transaction is tried 3 times, 1 second apart (once for a NOT_FOUND, INVALID_ARGUMENT, PERMISSION_DENIED or FAILED_PRECONDITION answer). If all fail, `round_draft_store_failed` is logged with the cost and the error is rethrown: the press answers 500 and the cron counts an error. No failed draft is written, since the store is what is down.
```

`CLAUDE.md`, Next Steps, the "Left open" bullet: replace its first sentence, "Left open: a Firestore failure on the transaction that stores a good draft loses that draft (`round_draft_route_failed`).", with:

```
Left open: a good draft whose store fails three times (1 second apart) is still lost; it logs `round_draft_store_failed` with its cost (the retry logs `round_draft_store_retried` when it saves one).
```

Keep the rest of the bullet as it is (Task 2 edits its last two sentences).

- [ ] **Step 6: Full checks**

Run: `npm run lint && npm test && npm run build && npm run type-check`
Expected: all four pass, no new warnings in `lib/rounds/`.

- [ ] **Step 7: Commit**

```bash
git add lib/rounds/draft.ts lib/rounds/__tests__/draft.test.ts docs/runbooks.md docs/superpowers/specs/2026-12-03-round-draft-approve-design.md CLAUDE.md
git commit -m "Round drafts: retry the store of a paid draft and log when it still fails"
```

(End the message with the attribution lines the session gives.)

---

### Task 2: The preview check sends its chat messages from the maker side

**Files:**
- Modify: `scripts/e2e-round-draft.mjs`
- Modify: `CLAUDE.md` (Next Steps, the "Left open" bullet, its last two sentences)

**Interfaces:**
- Consumes: `launchLoggedIn`, `loginWithPassword`, `readCastPassword`, `BASE` from `scripts/lib/preview-login.mjs` (already imported). Nothing from Task 1.
- Produces: nothing other tasks use.

**Design decisions (binding):**
- New constant `SPEAKER = 'test-originator@ibuild4you.com'` (the test-cast originator from `scripts/fixtures/scenarios/multi-human-cast.mjs`), with a comment: it is on the brief as an `apprentice`, so its messages count as the maker's (`countsAsMakerActivity`) but no approve email goes to it; preview really sends to `@ibuild4you.com` addresses and an approve emails every `maker` row.
- `MAKER` stays the fresh example.com address, as `requester_email` and the only `maker` row. The `emailed_to` grades keep grading against it.
- The create payload keeps `requester_email: MAKER` and `requester_first_name: 'Mara'` and adds `participants: [{ email: SPEAKER, first_name: 'Theo', role: 'apprentice' }]`. `POST /api/projects` folds `requester_email` in as the first participant (role `maker`) and appends `participants[]`; it sends no invite.
- One helper signs a test-cast identity in, in its own browser context, and is used for both `SPEAKER` (step 1) and `OUTSIDER` (step 11):

```js
// Signs a test-cast identity in, in a browser context of its own, and takes
// the Bearer token from the dashboard's first API call. Returns { page, auth };
// auth is null when no API call was seen within 10 s. Throws when the identity
// has no password in .test-cast-passwords.json or the sign-in throws.
const signInAs = async (email) => {
  const castPage = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage()
  let token = null
  castPage.on('request', (r) => {
    const a = r.headers()['authorization']
    if (a && r.url().startsWith(`${BASE}/api/`)) token = a
  })
  await loginWithPassword(castPage, { email, password: readCastPassword(email) })
  for (let i = 0; i < 10 && !token; i++) await castPage.waitForTimeout(1000)
  return { page: castPage, auth: token }
}
```

- One helper posts a chat message as the speaker; the reply is streamed and read to the end so the message settles. Errors cut to their first line, as `call` does (Playwright's full error echoes headers):

```js
const speakerChat = async (sessionId, content) => {
  const res = await speaker.page.request
    .fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { authorization: speaker.auth, 'content-type': 'application/json' },
      data: JSON.stringify({ session_id: sessionId, content }),
      timeout: 120000,
    })
    .catch((e) => {
      throw new Error(`POST /api/chat as ${SPEAKER}: ${String(e.message).split('\n')[0]}`)
    })
  await res.text().catch(() => '')
  return res.status()
}
```

`speaker` is a top-level `let speaker = null`, set in step 1. The speaker signs in after the brief is created (as in `e2e-round-cron.mjs`); a missing password or no token there throws, and the run fails with `threw: ...` (step 1 cannot go on without it).

- [ ] **Step 1: Edit step 1 of the script**

1. Add `SPEAKER` (above) next to `OUTSIDER`, and `let speaker = null` next to `let pendingId = null`. Add `signInAs` and `speakerChat` after `call`.
2. Add the `participants` entry to the create payload.
3. After the session id is read: `speaker = await signInAs(SPEAKER)`, then `if (!speaker.auth) throw new Error('the speaker page made no API call to take a token from')`.
4. Replace the admin's `call('POST', '/api/chat', ...)` with `const chatStatus = await speakerChat(sessionId, <same content as today>)`, and the grade with `grade(chatStatus === 200, \`the speaker's POST /api/chat -> ${chatStatus}\`)`.
5. Add, right after it, the grade the cron script has:

```js
  const afterChat = await (await call('GET', `/api/projects?slug=${projectId}`)).json().catch(() => ({}))
  grade(typeof afterChat.last_maker_message_at === 'string', 'the message counts as a maker answer (last_maker_message_at is set)')
```

The notes call, the "1 unfolded note" grade and everything after stay as they are in step 1.

- [ ] **Step 2: Edit step 9**

Change the local `sendChat` helper inside the steps 6-10 block to post through `speakerChat(active?.id, content)` instead of `call('POST', '/api/chat', ...)`; it still lists sessions with the admin's `call` and picks the active one (after step 6 that is conversation 2). Keep both `brief.note_empty` SKIPs: a maker-side message can still be judged not worth a note, and step 9 grades staleness, not the note writer. Change only their wording from "the note writer wrote no note for the first message" to "the note writer wrote no note for the speaker's first message" (and "second" likewise), keeping the status and note id in the text.

- [ ] **Step 3: Edit step 11**

Replace the inline sign-in in step 11 with `signInAs(OUTSIDER)`, keeping its behaviour: inside the existing `try`, `const signedIn = await signInAs(OUTSIDER)`, then `outsiderPage = signedIn.page` and `outsiderAuth = signedIn.auth`; the `catch` still sets `signInFailed` and prints the same SKIP; the grades and the "made no API call" SKIP are unchanged.

- [ ] **Step 4: Rewrite the header comment**

- Step 1's lines: the maker is still an example.com address (preview never sends to it); the chat message is sent by the test-cast originator, who is on the brief as an apprentice so it counts as a maker answer. Say why not a maker row (preview sends to `@ibuild4you.com`, and an approve emails every maker) and why not the test admin (an owner's message is Builder guidance, and the note writer wrote no note for it, `brief.note_empty`, twice in a row on 2026-12-04, failing three grades).
- Step 6: the opening is answered by the speaker, so `start` with conversation 2 is the expected next step; `none` still passes with a WARN and now means a real mismatch to read.
- Step 9: its messages come from the speaker too; the SKIP on `brief.note_empty` stays.
- "Needs": `.test-cast-passwords.json` is now needed for the whole run (step 1), not only step 11; step 11 still SKIPs when the outsider cannot sign in.

- [ ] **Step 5: CLAUDE.md**

In Next Steps, the "Left open" bullet, replace its last two sentences ("The preview check `scripts/e2e-round-draft.mjs` fails three grades ... If it keeps happening, send the test message as a test-cast maker.") with:

```
The preview check `scripts/e2e-round-draft.mjs` failed three grades ("1 unfolded note (got 0)") when the note writer wrote no note for the test admin's message (`brief.note_empty`); it now sends its chat messages as the test-cast originator, on the brief as an apprentice (a maker row would get the approve email, which preview really sends to `@ibuild4you.com`). Not yet run on preview.
```

- [ ] **Step 6: Checks**

Run: `node --check scripts/e2e-round-draft.mjs`
Expected: no output, exit 0.

Run: `npm run lint && npm test && npm run build && npm run type-check`
Expected: all pass (the script is not linted by the app config if `scripts/` is ignored; that is fine).

The script cannot be unit tested. The controller pushes the branch to preview (`git push origin <branch>:preview --force`, 1-2 minutes for Vercel) and runs `node scripts/e2e-round-draft.mjs`. A pass is `ALL PASS`; the grades to read first are "the message counts as a maker answer", "1 unfolded note (got 1)", the step 6 next step (`start`, conversation 2), and "no address but the example.com maker was in the send list".

- [ ] **Step 7: Commit**

```bash
git add scripts/e2e-round-draft.mjs CLAUDE.md
git commit -m "Round drafts e2e: send the chat messages from the maker side"
```

(End the message with the attribution lines the session gives.)

**Grades whose meaning changes (for the reviewer):**
- Step 1, `POST /api/chat`: now the speaker's request, not the admin's.
- Step 1, new grade: the message counts as a maker answer.
- Step 1, "1 unfolded note": now graded on a maker-side message. A failure here is no longer the known owner-message flake; it is the note writer judging a maker's answer not worth a note, worth reading.
- Step 6, the next-step grade: the opening is now answered, so `start` with conversation 2 is the expected path and the `start` branch grades (`suppressed`, "the send list has the maker", conversations +1) now normally run. `none` still passes with its WARN.
- Step 6, "no address but the example.com maker was in the send list": now also proves the `@ibuild4you.com` speaker was not emailed.
- Step 9, the two SKIPs on `brief.note_empty`: same condition, now on maker-side messages, so they should be rare.
- Unchanged: steps 2-5, 7, 8, 10, 11 (step 11 only reuses the sign-in helper).
