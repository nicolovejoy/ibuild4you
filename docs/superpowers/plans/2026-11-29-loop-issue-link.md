# Loop: one-click "Make GitHub issue" from the notification email (PR 2 of #281) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Spec (binding):** `docs/superpowers/specs/2026-11-28-loop-states-design.md`, item 7 ("One-click GitHub issue"). PR 1 (the two states) shipped as PR #304 from `docs/superpowers/plans/2026-11-28-loop-states.md`. **Nico's ruling of 2026-11-28 overrides the spec where they differ:** (1) the link opens the inbox item and creates the issue on page load once the visitor is signed in, with no confirm click; a mail scanner has no session, so it creates nothing; (2) a second click on the same link goes to the existing issue instead of being refused.

**Goal:** The new-feedback notification email carries a second link under "Review", "Make GitHub issue", shown only when the item's app has a GitHub repo. Opening it lands on the item in the signed-in inbox (through sign-in if needed, with the intent kept), makes the issue there with one authenticated POST, and goes to the issue on GitHub. Opening it again goes to the same issue. Nothing can make two issues for one item.

**Architecture:** The link is a plain page URL, `https://ibuild4you.com/admin/apps/<slug>?id=<feedbackId>&make=issue`. Opening it only renders a client page; it has no side effect. The page `/admin/apps/[slug]` sends a signed-out visitor to `/auth/login?redirectTo=<this path and query>`, and the login page sends them back. Once the inbox mounts (signed in, approved, app access confirmed), `FeedbackInbox` sees `make=issue`, strips it from the address bar, and `MakeIssueOnArrival` makes one `POST /api/admin/feedback/<id>/to-github` (Bearer token) and goes to the issue. The POST route stays idempotent (an item with an issue returns it) and gains a short claim, written in a Firestore transaction, so two callers at once cannot both reach GitHub.

**Tech stack:** Next.js 15 App Router (client pages, route handlers), Firestore Admin SDK (`runTransaction`), React 19, vitest + Testing Library (jsdom), Playwright (headless) for the preview check.

## Global Constraints

- **The link:** `https://ibuild4you.com/admin/apps/${appSlug}?id=${feedbackId}&make=issue`, built only by `makeIssueLink` (`lib/feedback/issue-link.ts`). The intent marker is exactly the query pair `make=issue` (`MAKE_ISSUE_PARAM = 'make'`, `MAKE_ISSUE_VALUE = 'issue'`). The slug and id are not URL-encoded, as the existing Review link is not (slugs are kebab-case, ids are Firestore auto ids).
- **No side effect on GET.** The link is a page. Issue creation happens only through `POST /api/admin/feedback/[id]/to-github`, made by the page's script with the Firebase Bearer token (`apiFetch`). No GET handler is added to that route or any other.
- **Who may make an issue:** unchanged, the existing to-github rule: system admins, and Garm `collaborator` or `owner` on the row's app (`requireFeedbackAccess`).
- **Idempotent server:** an item with `github_issue_url` set answers 200 with the stored row and never calls GitHub. A second POST while the first is still at GitHub answers 409. This is the only change to what the inbox's "Convert to GitHub issue" button sees: it shows the 409's `error` text, as it shows any error.
- **The claim:** field `github_issue_claim_at` (ISO 8601 UTC string, or null) on the feedback row. Set in a transaction before the GitHub call; a claim younger than 60 000 ms (`CLAIM_TTL_MS`) means another call is making the issue; cleared (null) on success and on a GitHub failure. An older claim is taken over.
- **Error codes on the to-github route** (the response body is `{ error: string, code?: ToGithubErrorCode }`; 401 and 403 come from the shared auth helpers and carry no code):
  - 404 `not_found` (no such feedback row), 404 `unknown_app` (no app matches the row's slug)
  - 400 `no_repo` (the app has no `github_repo`), 400 `bad_repo` (it does not parse)
  - 500 `no_token` (`GITHUB_TOKEN` unset)
  - 409 `in_progress` (a fresh claim is held), with `error` = `copy.adminFeedback.makeIssueInProgress`
  - 502 `github_failed` (the GitHub API call threw), `error` = `GitHub: <message>` as today
- **The email** shows the Make GitHub issue line only when `parseGithubRepo(app.github_repo ?? '')` is not null. The HTML body stays derived from the text body (`textToEmailHtml`), so the two cannot differ.
- **All user-facing text in `lib/copy.ts`**, under `copy.adminFeedback`. Admin screens and the admin notification email are English only (see the comment above `adminApps` in `lib/copy.ts`: the French twins in `lib/copy-maker.ts` cover maker-facing text, not admin). The login page is maker-facing and has French copy, but this plan changes no text on it, so `lib/copy-maker.ts` is not touched.
- **Timestamps:** stored in UTC (`new Date().toISOString()`). No calendar day is displayed by this feature; if one ever is, it is formatted in `America/Los_Angeles`.
- TDD: write the named failing tests first, run them, watch them fail, then implement.
- **Build and type-check in the worktree, both, build first** (build generates `lib/build-info.json`, which type-check needs; either alone is a false green, see CLAUDE.md). If `node_modules` is missing, first run `ln -s /Users/nico/src/ibuild4you/node_modules node_modules` in the worktree. Commands:

```
NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1 npm run build
npm run type-check
npm run lint
npm test
```

- Never commit `lib/build-info.json` (`git checkout lib/build-info.json` if the build changed it), the `node_modules` symlink, or anything under `.playwright-mcp/`.
- Never read env files or secrets (`.env*`, keys, `~/.aws`, 1Password values). The e2e script reads only the two gitignored files the harness already uses (`.ibuild4you-bypass`, `.test-admin-password`) through `scripts/lib/preview-login.mjs`, and never prints them.
- Browser checks run headless (Edge via `channel: 'msedge'`, falling back to bundled Chromium). Never `headless: false`, `--headed`, `--debug`, `--ui`, `PWDEBUG`.
- No new dependencies. No new Firestore index (a single-document transaction needs none).
- Commit messages end with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A signed-out visitor (or a mail scanner) opens the link: they reach the sign-in page, nothing is created, and after signing in they land back on the same item with the intent intact. Pinned by `safeRedirectPath`/`loginHref` tests (Task 3) and e2e steps 1 to 2.
2. React strict mode, a remount, or the login page's double navigation runs the arrival effect twice: still one POST. Pinned by the StrictMode and remount tests in Task 4.
3. Two tabs open the link at the same moment: one issue. Pinned by the concurrent-POST test in Task 1 (preview has no GitHub token, so the e2e cannot show it).
4. GitHub fails or the token is missing: the visitor sees why, nothing is left claimed, and "Try again" (or the inbox button) works at once. Pinned by the claim-release test in Task 1 and the Try again test in Task 4.
5. A crafted `redirectTo` (`https://evil.example`, `//evil.example`) cannot send a visitor off-site after sign-in. Pinned by `safeRedirectPath` tests in Task 3.

## Decisions made in this plan (where the spec and ruling left a choice, or the code said otherwise)

- **The link opens `/admin/apps/<slug>`, the page the Review link opens**, with `make=issue` added. Same inbox, same deep-link highlight, and it already shows archived rows for a deep link.
- **The trigger lives in the inbox, not in a separate page.** The spec says the item opens "in the signed-in inbox, creates the issue there". `FeedbackInbox` already reads `?id=`; it reads `make=issue` too, at its first render, so the trigger works under `/admin/feedback` as well.
- **The issue is made without waiting for the list to load.** The POST only needs the id; the row is updated in place when the answer comes (`onUpdated`). If the list arrives later with a stale row, its Convert button returns the stored issue (idempotent), so no harm.
- **After success the same tab goes to the issue on GitHub** (`window.location.assign`). A new tab opened from script without a click is blocked as a pop-up. A fallback "Open it" link to the issue shows while the browser leaves.
- **`make=issue` is removed from the address bar before the POST** with `window.history.replaceState(null, '', …)` (Next 15 syncs `useSearchParams` with native history calls). `id` stays, so the highlight stays. A reload then does not try again.
- **One POST per page per item, even with strict mode or a remount:** a module-level `Map<feedbackId, Promise<outcome>>` holds the first call; every effect run awaits the same promise. The effect's cleanup only stops a stale `setState`; it never cancels the request (cancelling would leave strict mode's second run waiting on a request it skipped).
- **Server: a claim, not only the idempotent read.** The existing route is idempotent for calls that come one after another, but two calls at once both read `github_issue_url: null` and both reach GitHub. A Firestore transaction sets `github_issue_claim_at` before the GitHub call; a second call within 60 s gets 409 `in_progress`. GitHub has no idempotency key to lean on. 60 s is well above a GitHub issue create and short enough that a crashed call does not block for long. Known gap, accepted: if a call crashes after GitHub made the issue and before the URL is stored, a retry after 60 s makes a second issue.
- **A 409 on arrival is retried quietly**, every 2 s up to 10 times, so the second tab ends on the same issue as the first. After that it says another window is making it and offers Try again.
- **The existing-issue check moves before the app, repo and token checks.** A second click then reaches the issue even if the app's repo was cleared or the token is unset, and preview (no `GITHUB_TOKEN`) can show the second-click path in a real browser.
- **Error bodies gain a `code`** so the page can tell "no repo" from "GitHub failed" without matching English text. Additive: the inbox button still reads `error`.
- **Not allowed:** a signed-in visitor without access to the app is sent to `/dashboard` by the existing page code before the inbox mounts, so no POST is made; that behaviour is kept. A 401 or 403 from the POST itself (access removed between page load and POST) shows "You cannot make GitHub issues for this app…".
- **Sign-in keeps the intent through `redirectTo`, which the login page already reads but nothing passed.** Today a signed-out visitor on the Review link loses `?id=` and lands on `/dashboard`; this plan fixes that for both links. The login page now accepts only a same-site path (`safeRedirectPath`), since this plan starts relying on the parameter. Only `/admin/apps/[slug]` passes it; the other admin pages are left as they are.
- **The not-approved redirect (`/not-approved`) drops the intent.** A visitor who is not approved cannot make an issue anyway.
- **Email wording and placement:** the line `Make GitHub issue: <link>` directly under `Review: <link>`, same form as Review (label, colon, bare URL; the HTML makes both URLs links). The label comes from `copy.adminFeedback.emailMakeIssueLabel`. The existing hard-coded labels in `lib/feedback/notify-email.ts` (`Review:`, `Page:`, `From:`) are left where they are; moving them is outside this PR.
- **The email line shows only when the app's repo parses** (`parseGithubRepo`), which is known when the email is built (the route already holds the app). Whether the GitHub token can reach the repo is not checked at send time; the app settings save already checks it (`githubRepoAccessError`).
- **The e2e uses the preview app `keytest` and refuses to run if it has a `github_repo`,** so it can never make a real issue even if preview gains a token later. It needs no `op run`: it cleans up with the admin DELETE route.

---

### Task 1: The to-github route: existing issue first, error codes, and a claim

**Files:**
- Modify: `app/api/admin/feedback/[id]/to-github/route.ts`
- Modify: `app/api/admin/feedback/[id]/to-github/__tests__/route.test.ts`
- Modify: `lib/types/index.ts` (the `Feedback` interface; one new exported type)
- Modify: `lib/copy.ts` (`copy.adminFeedback`, one string)

**Interfaces:**
- Produces, in `lib/types/index.ts`:
  - `Feedback.github_issue_claim_at?: string | null`
  - `export type ToGithubErrorCode = 'not_found' | 'unknown_app' | 'no_repo' | 'bad_repo' | 'no_token' | 'in_progress' | 'github_failed'`
- Produces, in `lib/copy.ts` `copy.adminFeedback`: `makeIssueInProgress: 'An issue for this item is being made in another window. Try again in a moment.'`
- Produces the route contract in Global Constraints (status, `code`, body). A 200 body is the feedback row with `github_issue_url` set and `status` normalized, as today.

- [ ] **Step 1: Rework the test file's Firestore mock** so transactions run one after another over one shared in-memory row (Firestore serializes transactions on one document; this lets two concurrent POSTs race as they would in production). In `route.test.ts`:

```ts
const mockTxUpdate = vi.fn<(patch: Record<string, unknown>) => void>()
// The stored row, shared by the plain read, the transaction and ref.update.
let txRow: Record<string, unknown>
let txChain: Promise<unknown> = Promise.resolve()
function runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
  const run = txChain.then(() =>
    fn({
      get: async () => ({ exists: true, data: () => ({ ...txRow }) }),
      update: (_ref: unknown, patch: Record<string, unknown>) => {
        mockTxUpdate(patch)
        Object.assign(txRow, patch)
      },
    })
  )
  txChain = run.catch(() => {})
  return run
}
```

Add `runTransaction` to the object `getAdminDb` returns. In `beforeEach`: `txRow = { ...baseFeedback }`, `txChain = Promise.resolve()`, `mockDocGet.mockImplementation(async () => ({ exists: true, data: () => ({ ...txRow }) }))` (replacing the `mockResolvedValue` default; the tests that use `mockResolvedValueOnce` keep working), and `mockDocUpdate.mockImplementation(async (patch) => { Object.assign(txRow, patch) })`.

- [ ] **Step 2: Write the failing tests.**
- `it('has no GET handler')`: `import * as route from '../route'`; `expect('GET' in route).toBe(false)`.
- `it('returns the existing issue before checking the app or the token')`: `delete process.env.GITHUB_TOKEN`; `mockDocGet` once returns the row with `github_issue_url: 'https://github.com/x/y/issues/1'` → 200, body `github_issue_url` is that URL, `fetch` not called, `mockAppDocGet` not called.
- Error codes: each existing error test also asserts `code`: missing row → 404 `not_found`; unknown app → 404 `unknown_app`; no repo → 400 `no_repo`; malformed repo → 400 `bad_repo`; missing token → 500 `no_token`; GitHub 401 → 502 `github_failed` (and `error` still contains `Bad credentials`).
- `it('claims the row before calling GitHub')`: success path; `mockTxUpdate` called once with `{ github_issue_claim_at: expect.any(String) }`, and `mockTxUpdate.mock.invocationCallOrder[0]` is less than `vi.mocked(globalThis.fetch).mock.invocationCallOrder[0]`.
- In 'creates the issue, persists the url…': also expect the `mockDocUpdate` patch to have `github_issue_claim_at: null`.
- `it('answers 409 in_progress while a fresh claim is held')`: `txRow.github_issue_claim_at = new Date(Date.now() - 10_000).toISOString()` → 409, `{ error: copy.adminFeedback.makeIssueInProgress, code: 'in_progress' }`, `fetch` not called (import `copy` from `@/lib/copy`).
- `it('takes over a claim older than 60 s')`: claim 120 000 ms old → 200, `fetch` called once.
- `it('returns an issue another call stored between the read and the claim')`: `mockDocGet` once returns `baseFeedback` (url null); `txRow.github_issue_url = 'https://github.com/x/y/issues/5'` → 200 with that URL, `fetch` not called, `mockTxUpdate` not called.
- `it('two calls at once make one issue')`: make `fetch` resolve after `await new Promise((r) => setTimeout(r, 20))` with the 201 issue; `const [a, b] = await Promise.all([POST(makeReq(), { params }), POST(makeReq(), { params })])` → statuses sorted equal `[200, 409]`, `fetch` called once. Then a third `POST` → 200 with `github_issue_url` `https://github.com/nicolovejoy/sample-cafe/issues/7`, `fetch` still called once.
- Replace the end of 'returns 502 when the GitHub API call fails': `mockDocUpdate` called once with exactly `{ github_issue_claim_at: null }` (no `github_issue_url`), and `txRow.github_issue_claim_at` is null afterwards.
- In 'returns 403 for a non-admin…': also `expect(mockTxUpdate).not.toHaveBeenCalled()`.

- [ ] **Step 3: Run** `npx vitest run "app/api/admin/feedback/[id]/to-github"`. Expect: the new and changed cases fail.

- [ ] **Step 4: Implement.**

`lib/types/index.ts`: in `interface Feedback`, after `github_issue_url`, add `github_issue_claim_at?: string | null` with the comment `// ISO UTC; set while a to-github call is making the issue, cleared after. A claim under 60 s old makes a second call answer 409 (#281 PR 2).` Below the interface, add `ToGithubErrorCode` as in Interfaces.

`lib/copy.ts`: add `makeIssueInProgress` (exact text in Interfaces) at the end of `adminFeedback`, under a comment `// One-click GitHub issue from the notification email (#281 PR 2).`

`route.ts`, the order of checks becomes: auth; id; read the row (404 `not_found`); `requireFeedbackAccess`; **existing `github_issue_url` → 200**; `findAppBySlug` (404 `unknown_app`); no `github_repo` (400 `no_repo`); `parseGithubRepo` null (400 `bad_repo`); `GITHUB_TOKEN` unset (500 `no_token`); claim; GitHub; store. Keep each existing `error` text. Add a small local `fail(status: number, error: string, code: ToGithubErrorCode)` returning `NextResponse.json({ error, code }, { status })`. The claim, after the token check:

```ts
// Two calls at once (two tabs on the email link, a double click) must not both
// reach GitHub: claim the row in a transaction first. A claim younger than
// CLAIM_TTL_MS means another call is at GitHub; an older one is a call that
// died, and is taken over.
const CLAIM_TTL_MS = 60_000

type Claim =
  | { kind: 'claimed' }
  | { kind: 'exists'; data: Omit<Feedback, 'id'> }
  | { kind: 'busy' }
  | { kind: 'gone' }

const claimedAt = new Date().toISOString()
const claim = await db.runTransaction<Claim>(async (tx) => {
  const s = await tx.get(ref)
  if (!s.exists) return { kind: 'gone' }
  const d = s.data() as Omit<Feedback, 'id'>
  if (d.github_issue_url) return { kind: 'exists', data: d }
  const at = d.github_issue_claim_at ? Date.parse(d.github_issue_claim_at) : NaN
  if (!Number.isNaN(at) && Date.now() - at < CLAIM_TTL_MS) return { kind: 'busy' }
  tx.update(ref, { github_issue_claim_at: claimedAt })
  return { kind: 'claimed' }
})
```

(`CLAIM_TTL_MS` and `Claim` at module level; a route file may export only HTTP handlers, so neither is exported.) Then: `gone` → 404 `not_found`; `exists` → 200 `{ id, ...claim.data, status: normalizeFeedbackStatus(claim.data.status) }`; `busy` → 409 `in_progress` with `copy.adminFeedback.makeIssueInProgress`. On a GitHub error: `await ref.update({ github_issue_claim_at: null })` inside its own try/catch (log `[to-github] claim release failed` with the id only, then still answer 502). On success: `ref.update({ github_issue_url: issue.url, updated_at, github_issue_claim_at: null })` and answer as today with `github_issue_claim_at: null` in the body. Update the header comment: idempotent, the claim, and "No GET: the notification email's link opens a page, and that page makes this POST."

- [ ] **Step 5: Run the tests again.** Expect: pass. Also run `npx vitest run components/admin` (the inbox button calls this route; its tests must still pass).

- [ ] **Step 6:** Build, type-check, lint, `npm test` (Global Constraints). Commit: `Loop: to-github returns an existing issue first and claims the row (#281 PR 2)`.

---

### Task 2: Link helpers and the email line

**Files:**
- Create: `lib/feedback/issue-link.ts`
- Create: `lib/feedback/__tests__/issue-link.test.ts`
- Modify: `lib/feedback/notify-email.ts`
- Modify: `lib/feedback/__tests__/notify-email.test.ts`
- Modify: `app/api/feedback/route.ts`
- Modify: `app/api/feedback/__tests__/route.test.ts`
- Modify: `lib/copy.ts` (`copy.adminFeedback`)

**Interfaces:**
- Consumes: `Feedback`, `ToGithubErrorCode` from `@/lib/types`; `parseGithubRepo` from `@/lib/feedback/github`; the to-github contract (Global Constraints).
- Produces, in `lib/feedback/issue-link.ts`:
  - `export const MAKE_ISSUE_PARAM = 'make'`, `export const MAKE_ISSUE_VALUE = 'issue'`
  - `export function makeIssueLink(appSlug: string, feedbackId: string): string`
  - `export function withoutMakeIssue(href: string): string | null` (an absolute URL in; the path, query and hash with `make` removed, or null when the URL has no `make` parameter)
  - `export type MakeIssueOutcome = { kind: 'done'; feedback: Feedback; url: string } | { kind: 'busy' } | { kind: 'forbidden' } | { kind: 'not_found' } | { kind: 'no_repo' } | { kind: 'failed'; message: string }`
  - `export function makeIssueOutcome(status: number, body: unknown): MakeIssueOutcome`
- Produces, in `copy.adminFeedback` (exact text):

```ts
    emailMakeIssueLabel: 'Make GitHub issue',
    makeIssueWorking: 'Making the GitHub issue…',
    makeIssueDone: 'Issue made. Opening it on GitHub…',
    makeIssueDoneLink: 'Open it',
    makeIssueBusy: 'Another window is making this issue right now. When it is done, the item below links to it.',
    makeIssueForbidden: 'You cannot make GitHub issues for this app. An owner of the app can give you access.',
    makeIssueNotFound: 'This feedback item no longer exists, so no issue was made.',
    makeIssueNoRepo: 'This app has no GitHub repo set, so no issue was made. An admin can set one in the app settings.',
    makeIssueFailed: (message: string) => `No issue was made. ${message}`,
    makeIssueNoUrl: 'The server answered without an issue link.',
    makeIssueHttp: (status: number) => `The server answered ${status}.`,
    makeIssueNetwork: 'Could not reach the server.',
    makeIssueRetry: 'Try again',
```

(add them after `makeIssueInProgress`, which Task 1 added under the `#281 PR 2` comment).

- [ ] **Step 1: Write the failing tests** in `lib/feedback/__tests__/issue-link.test.ts`:
- `makeIssueLink('tideline', 'fb-123')` → `'https://ibuild4you.com/admin/apps/tideline?id=fb-123&make=issue'`.
- `withoutMakeIssue`: `'https://x.test/admin/apps/a?id=1&make=issue'` → `'/admin/apps/a?id=1'`; `'https://x.test/admin/apps/a?make=issue&id=1#top'` → `'/admin/apps/a?id=1#top'`; `'https://x.test/a?make=issue'` → `'/a'`; `'https://x.test/admin/apps/a?id=1'` → `null`.
- `makeIssueOutcome`:
  - 200 with `{ id: 'a', github_issue_url: 'https://github.com/o/r/issues/3' }` → `{ kind: 'done', url: 'https://github.com/o/r/issues/3', feedback: <that body> }`.
  - 200 with `github_issue_url: null`, and 200 with `github_issue_url: 'https://evil.test/x'` → `{ kind: 'failed', message: copy.adminFeedback.makeIssueNoUrl }`.
  - 401 and 403 (any body) → `forbidden`. 404 with `code: 'not_found'` and with `code: 'unknown_app'` → `not_found`.
  - 400 with `code: 'no_repo'` and with `code: 'bad_repo'` → `no_repo`. 409 with `code: 'in_progress'` → `busy`.
  - 502 `{ error: 'GitHub: Bad credentials', code: 'github_failed' }` → `{ kind: 'failed', message: 'GitHub: Bad credentials' }`; 500 `{ error: 'GITHUB_TOKEN is not configured on the server', code: 'no_token' }` → failed with that message; 500 with body `null` → `{ kind: 'failed', message: copy.adminFeedback.makeIssueHttp(500) }`.

In `lib/feedback/__tests__/notify-email.test.ts`: `baseInput()` gains `canMakeIssue: false` (so the existing exact-order test is unchanged and proves no line without a repo). Add:
- `it('adds the Make GitHub issue line under Review when the app can make an issue')`: `canMakeIssue: true` → `text.split('\n')` holds, right after the `Review: …?id=fb-123` line, `'Make GitHub issue: https://ibuild4you.com/admin/apps/tideline?id=fb-123&make=issue'`.
- `it('leaves the line out when the app cannot make an issue')`: `canMakeIssue: false` → text does not contain `Make GitHub issue` and does not contain `make=issue`.
- `it('links the Make GitHub issue URL in the html body')`: `canMakeIssue: true` → `html` contains `<a href="https://ibuild4you.com/admin/apps/tideline?id=fb-123&amp;make=issue"` (the HTML escapes `&`).

In `app/api/feedback/__tests__/route.test.ts`, describe 'POST /api/feedback — validation':
- `it('the email offers Make GitHub issue when the app has a repo')`: `appsStore['sample-cafe'] = { ...SAMPLE_APP, github_repo: 'nicolovejoy/sample-cafe' }` → the sent `text` contains `Make GitHub issue: https://ibuild4you.com/admin/apps/sample-cafe?id=feedback-1&make=issue`.
- In 'happy path writes the doc and sends the notification' (the default app has no repo): add `expect(email.text).not.toContain('Make GitHub issue')`.
- `it('no Make GitHub issue line for a repo that does not parse')`: `github_repo: 'not-a-repo'` → not contained.

- [ ] **Step 2: Run** `npx vitest run lib/feedback app/api/feedback/__tests__/route.test.ts`. Expect: the new cases fail (module not found, missing line).

- [ ] **Step 3: Implement.**
- `lib/feedback/issue-link.ts`: header comment says the link is a page, never a side effect, and the page makes the POST (`components/admin/MakeIssueOnArrival.tsx`). `withoutMakeIssue` parses with `new URL(href)`, returns null if `!url.searchParams.has(MAKE_ISSUE_PARAM)`, else deletes it and returns `url.pathname + (url.search) + url.hash` (`url.search` is `''` when nothing is left). `makeIssueOutcome` follows the test table; `done` requires `typeof body.github_issue_url === 'string' && body.github_issue_url.startsWith('https://github.com/')`; for `failed`, the message is `body.error` when it is a non-empty string, else `makeIssueHttp(status)`.
- `lib/feedback/notify-email.ts`: `FeedbackEmailInput` gains `/** True when the app's github_repo parses: the email then offers the one-click Make GitHub issue link. */ canMakeIssue: boolean`. In the text array, right after the `Review:` line, spread `...(input.canMakeIssue ? [\`${copy.adminFeedback.emailMakeIssueLabel}: ${makeIssueLink(appSlug, feedbackId)}\`] : [])`. Import `copy` and `makeIssueLink`.
- `app/api/feedback/route.ts`: import `parseGithubRepo` from `@/lib/feedback/github`; pass `canMakeIssue: parseGithubRepo(app.github_repo ?? '') !== null` to `buildFeedbackEmail`.

- [ ] **Step 4: Run the tests again.** Expect: pass. Then build, type-check, lint, `npm test`. Commit: `Loop: Make GitHub issue link in the notification email (#281 PR 2)`.

---

### Task 3: Sign-in keeps the link's intent

**Files:**
- Create: `lib/auth/redirect.ts`
- Create: `lib/auth/__tests__/redirect.test.ts`
- Modify: `app/auth/login/page.tsx` (the `useEffect` that reads `redirectTo`, lines 45 to 54)
- Modify: `app/admin/apps/[slug]/page.tsx` (the signed-out `useEffect`, line 29)

**Interfaces:**
- Produces, in `lib/auth/redirect.ts`:
  - `export function safeRedirectPath(raw: string | null | undefined, fallback = '/dashboard'): string`
  - `export function loginHref(returnTo: string): string` → `` `/auth/login?redirectTo=${encodeURIComponent(returnTo)}` ``

- [ ] **Step 1: Write the failing tests** in `lib/auth/__tests__/redirect.test.ts`:
- `safeRedirectPath('/admin/apps/x?id=1&make=issue')` → same string; `safeRedirectPath('/dashboard')` → `'/dashboard'`.
- `safeRedirectPath(null)`, `(undefined)`, `('')` → `'/dashboard'`; `safeRedirectPath(null, '/home')` → `'/home'`.
- Off-site or odd values → `'/dashboard'`: `'https://evil.example/x'`, `'//evil.example/x'`, `'/\\evil.example'`, `'javascript:alert(1)'`, `'admin/apps/x'` (no leading slash), `'/a\nb'` (control character), and a path of 2049 characters (`'/' + 'a'.repeat(2048)`).
- `loginHref('/admin/apps/x?id=1&make=issue')` → `'/auth/login?redirectTo=%2Fadmin%2Fapps%2Fx%3Fid%3D1%26make%3Dissue'`, and `safeRedirectPath(new URLSearchParams(loginHref('/admin/apps/x?id=1&make=issue').split('?')[1]).get('redirectTo'))` → `'/admin/apps/x?id=1&make=issue'` (round trip).

- [ ] **Step 2: Run** `npx vitest run lib/auth/__tests__/redirect.test.ts`. Expect: fails, module not found.

- [ ] **Step 3: Implement.**
- `lib/auth/redirect.ts`: `safeRedirectPath` accepts a string only if it starts with `/`, its second character is neither `/` nor `\`, it has no character below U+0020 and no U+007F, and its length is at most 2048; else `fallback`. Comment: the login page sends the visitor here after sign-in, so only a same-site path is allowed (an off-site value would make the sign-in page an open redirect).
- `app/auth/login/page.tsx`: `const redirect = safeRedirectPath(params.get('redirectTo'))`, then `setRedirectTo(redirect)` and `router.push(redirect)` in `onAuthStateChanged` (drop the `|| '/dashboard'`). No text changes.
- `app/admin/apps/[slug]/page.tsx`: `if (!authLoading && !isAuthenticated) router.push(loginHref(window.location.pathname + window.location.search))`. Comment: keeps `?id=` (the Review link) and `make=issue` (the Make GitHub issue link) through sign-in. Read `window.location` inside the effect; do not add `useSearchParams` to this page component (it would need a Suspense boundary of its own).

- [ ] **Step 4: Run the test again.** Expect: pass. Then build, type-check, lint, `npm test`. Commit: `Sign-in returns to the admin app page with its query (#281 PR 2)`.

---

### Task 4: The inbox makes the issue on arrival

**Files:**
- Create: `components/admin/MakeIssueOnArrival.tsx`
- Create: `components/admin/__tests__/MakeIssueOnArrival.test.tsx`
- Modify: `components/admin/FeedbackInbox.tsx`
- Modify: `components/admin/__tests__/FeedbackInbox.test.tsx`

**Interfaces:**
- Consumes, from `lib/feedback/issue-link.ts`: `MAKE_ISSUE_PARAM`, `MAKE_ISSUE_VALUE`, `withoutMakeIssue(href: string): string | null`, `type MakeIssueOutcome`, `makeIssueOutcome(status: number, body: unknown): MakeIssueOutcome`. From `copy.adminFeedback`: `makeIssueWorking`, `makeIssueDone`, `makeIssueDoneLink`, `makeIssueBusy`, `makeIssueForbidden`, `makeIssueNotFound`, `makeIssueNoRepo`, `makeIssueFailed(message)`, `makeIssueNetwork`, `makeIssueRetry`. From `@/lib/firebase/api-fetch`: `apiFetch(url, options)`. Route: `POST /api/admin/feedback/<id>/to-github` (no body); a 409 with `code: 'in_progress'` maps to `busy`.
- Produces, in `components/admin/MakeIssueOnArrival.tsx` (`'use client'`):
  - `export async function requestMakeIssue(feedbackId: string, opts?: { busyDelayMs?: number; busyRetries?: number }): Promise<MakeIssueOutcome>`: one POST, mapped by `makeIssueOutcome`; on `busy`, waits `busyDelayMs` (default 2000) and posts again, up to `busyRetries` (default 10) more times, then returns `busy`. Never throws: a rejected `apiFetch` or unreadable JSON returns `{ kind: 'failed', message: copy.adminFeedback.makeIssueNetwork }` (unreadable JSON on a response: map with body `null`).
  - `export function startMakeIssue(feedbackId: string, opts?): Promise<MakeIssueOutcome>`: the first call for an id calls `requestMakeIssue` and stores the promise in a module-level `Map`; later calls for that id in the same page return the stored promise.
  - `export function MakeIssueOnArrival(props: { feedbackId: string; onUpdated: (f: Feedback) => void; navigate?: (url: string) => void; busyDelayMs?: number })`; `navigate` defaults to `(url) => window.location.assign(url)`.

- [ ] **Step 1: Write the failing tests** in `components/admin/__tests__/MakeIssueOnArrival.test.tsx` (`// @vitest-environment jsdom`; mock `@/lib/firebase/api-fetch` as `FeedbackInbox.test.tsx` does; responses as `{ ok, status, json: async () => body }`). The module-level map lives for the whole file, so **every test uses its own feedback id**.
- `it('posts once under StrictMode and goes to the issue')`: id `fb-strict`; 200 `{ id: 'fb-strict', github_issue_url: 'https://github.com/o/r/issues/3' }`; render inside `<React.StrictMode>` with `navigate` and `onUpdated` mocks → `waitFor` `navigate` called with the URL; then `apiFetch` called exactly once, with `'/api/admin/feedback/fb-strict/to-github'` and `{ method: 'POST' }`; `navigate` called once; `onUpdated` called with the body; text `copy.adminFeedback.makeIssueDone` shown and a link named `copy.adminFeedback.makeIssueDoneLink` with that `href`.
- `it('removes make=issue from the address and keeps id')`: before render `window.history.replaceState(null, '', '/admin/apps/x?id=fb-addr&make=issue')`; after the first render `window.location.search === '?id=fb-addr'`.
- `it('a second mount in the same page does not post again')`: id `fb-remount`; render, wait for `navigate`, `unmount()`, render again → `apiFetch` still called once, and the second mount also shows the done text.
- `it('no repo: says so, offers no Try again, does not navigate')`: 400 `{ error: 'App has no github_repo set', code: 'no_repo' }` → `findByRole('alert')` has text `makeIssueNoRepo`; no button named `makeIssueRetry`; `navigate` not called.
- `it('forbidden: says so')`: 403 `{ error: 'Forbidden' }` → alert `makeIssueForbidden`.
- `it('GitHub failure: says why, and Try again posts once more')`: first 502 `{ error: 'GitHub: Bad credentials', code: 'github_failed' }`, then 200 with a URL → alert `makeIssueFailed('GitHub: Bad credentials')`; click `makeIssueRetry` → `apiFetch` called twice; `navigate` called with the URL.
- `it('busy: retries, then goes to the issue the other window made')`: first 409 `{ error: '…', code: 'in_progress' }`, then 200 with a URL; `busyDelayMs={0}` → `navigate` called; `apiFetch` called twice.
- `it('network failure: says so, with Try again')`: `apiFetch` rejects → alert `makeIssueFailed(copy.adminFeedback.makeIssueNetwork)` and a `makeIssueRetry` button.

In `components/admin/__tests__/FeedbackInbox.test.tsx`: in the `apiFetch` mock, before the list fallback, answer URLs ending in `/to-github` with `{ ok: false, status: 400, json: async () => ({ error: 'App has no github_repo set', code: 'no_repo' }) }` (a no-navigation answer, since jsdom cannot navigate). New `describe('FeedbackInbox make=issue')`:
- `it('id and make=issue: one to-github POST and the outcome above the list')`: `searchParams = new URLSearchParams('id=a&make=issue')` → `findByText(copy.adminFeedback.makeIssueNoRepo)`; calls whose URL is `/api/admin/feedback/a/to-github` with method POST: exactly 1.
- `it('id alone: no to-github POST')`: `searchParams = new URLSearchParams('id=b')` → after the list renders, no `/to-github` call.

(The two inbox tests use ids `a` and `b`, so the module map does not carry over between them; this file never imports `startMakeIssue` directly.)

- [ ] **Step 2: Run** `npx vitest run components/admin`. Expect: the new tests fail (module not found, no POST).

- [ ] **Step 3: Implement `components/admin/MakeIssueOnArrival.tsx`.**
- Header comment: the notification email's "Make GitHub issue" link opens the inbox with `?id=<id>&make=issue`; this makes the issue with one POST and goes to it on GitHub. The link itself creates nothing (mail scanners open links; they have no session, so the page sends them to sign-in). One POST per page: strict mode, a remount and the login page's double navigation all await the first call's promise.
- State: `outcome: MakeIssueOutcome | null` (null means working).
- Effect on `[feedbackId]`: first `const next = withoutMakeIssue(window.location.href); if (next !== null) window.history.replaceState(null, '', next)`; then `let live = true; startMakeIssue(feedbackId, { busyDelayMs }).then((o) => { if (live) setOutcome(o) }); return () => { live = false }`. The cleanup never cancels the request.
- Effect on `[outcome]`: when `outcome?.kind === 'done'`, call `onUpdated(outcome.feedback)` then `navigate(outcome.url)`.
- Try again (shown for `failed` and `busy`): `setOutcome(null)` then `requestMakeIssue(feedbackId, { busyDelayMs }).then(setOutcome)` (a fresh call, not the stored promise).
- Render one box at the top of the inbox: working → `role="status"` with `makeIssueWorking`; done → `role="status"` with `makeIssueDone` and `<a href={url}>{makeIssueDoneLink}</a>`; `busy` → `role="alert"` `makeIssueBusy` + Try again; `forbidden` / `not_found` / `no_repo` → `role="alert"` with `makeIssueForbidden` / `makeIssueNotFound` / `makeIssueNoRepo`; `failed` → `role="alert"` `makeIssueFailed(message)` + Try again. Styles: `bg-white rounded-lg border border-gray-200 p-3 text-sm text-brand-charcoal` for status, `border-red-200 text-red-700` for alert; the button as the inbox's small bordered buttons.

- [ ] **Step 4: Wire it into `FeedbackInbox.tsx`.**
- Import `MAKE_ISSUE_PARAM`, `MAKE_ISSUE_VALUE` and `MakeIssueOnArrival`.
- After `focusId`, latch the intent at first render, so stripping it from the address bar does not unmount the box:

```ts
  // The email's "Make GitHub issue" link (#281 PR 2): ?id=<id>&make=issue.
  // Read once at first render; MakeIssueOnArrival strips make=issue from the
  // address bar, and the box must stay.
  const [makeIssueFor] = useState(() =>
    searchParams.get(MAKE_ISSUE_PARAM) === MAKE_ISSUE_VALUE ? searchParams.get('id') || '' : ''
  )
```

- Render `{makeIssueFor && <MakeIssueOnArrival feedbackId={makeIssueFor} onUpdated={handleUpdated} />}` as the first child of the outer `<div className="space-y-4">`.
- Update the comment above `focusId` to mention `make=issue`.

- [ ] **Step 5: Run the tests again.** Expect: pass. Then build, type-check, lint, `npm test`. Commit: `Loop: the inbox makes the GitHub issue when the email link opens it (#281 PR 2)`.

---

### Task 5: Preview e2e script and docs

**Files:**
- Create: `scripts/e2e-loop-issue-link.mjs`
- Modify: `docs/loop.md`
- Modify: `docs/env-vars.md` (the `GITHUB_TOKEN` line only)
- Modify: `docs/changelog.md`
- Modify: `CLAUDE.md` ("Next Steps" only)

**Interfaces:**
- Consumes, from `scripts/lib/preview-login.mjs`: `BASE`, `EMAIL`, `readToken()`, `readPassword()`, `launchLoggedIn({ path })` (returns `{ browser, ctx, page }`). The link form `/admin/apps/<slug>?id=<id>&make=issue`; the login form's `#pw-email`, `#password` and the button named `Sign in with password`; the English strings of `copy.adminFeedback.makeIssueNoRepo` (hard-code them in the script, as `scripts/e2e-281-loop-states.mjs` hard-codes its labels).

- [ ] **Step 1: Write `scripts/e2e-loop-issue-link.mjs`**, modelled on `scripts/e2e-281-loop-states.mjs` (check helper, PASS/FAIL lines, screenshots to `process.env.E2E_SHOTS || shotDir`, Edge with Chromium fallback, headless) and on `scripts/e2e-loop-read-key.mjs` (capturing the admin Bearer from a page request and calling admin routes through `ctx.request.fetch`). Header comment: what it writes (one feedback item on `E2E_APP`, default `keytest`, deleted at the end), what it proves and what it cannot (copy the Verification list below). Usage line: `node scripts/e2e-loop-issue-link.mjs` (needs `.ibuild4you-bypass`, `.test-admin-password` and `npm i --no-save playwright`; no `op run`). Steps:
  0. **Setup, admin context:** `launchLoggedIn({ path: '/admin/apps' })`; capture the Bearer (as `e2e-loop-read-key.mjs` does); `GET /api/admin/apps/<slug>`. If the app has a `github_repo`, print `STOP: <slug> has a github_repo, so this script could make a real issue if preview had a GITHUB_TOKEN. Use an app without one (E2E_APP).` and exit 1 before creating anything. Then `POST /api/feedback` (public, with `x-vercel-protection-bypass`), body `e2e-issue-link test <ISO time> - safe to ignore`, as `e2e-281` does; keep the id.
  1. **Signed out, as a mail scanner would be:** a new context on the same browser; prime the bypass cookie with `page.goto(\`${BASE}/?x-vercel-protection-bypass=${token}&x-vercel-set-bypass-cookie=true\`)`. Count every POST whose path is `/api/admin/feedback/<id>/to-github` (`page.on('request')`). Go to `${BASE}/admin/apps/<slug>?id=<id>&make=issue`, wait for `/auth/login`. Check 1a: `redirectTo` decodes to `/admin/apps/<slug>?id=<id>&make=issue`. Check 1b: to-github POSTs so far: 0.
  2. **Sign in:** fill `#pw-email` (`EMAIL`) and `#password` (`readPassword()`), click Sign in with password; wait for the to-github response. Check 2a: the page is on `/admin/apps/<slug>`. Check 2b: exactly 1 to-github POST. Check 2c: its response is 400 with `code: 'no_repo'`. Check 2d: an alert shows the no-repo text. Check 2e: `location.search` is `?id=<id>` (no `make`). Check 2f: the item's body text is on the page. Screenshot.
  3. **Reload:** `page.reload()`, wait 4 s. Check 3a: still 1 to-github POST; no alert box.
  4. **Second click goes to the existing issue:** with the admin context, `PATCH /api/admin/feedback/<id>` `{ github_issue_url: 'https://github.com/nicolovejoy/e2e-no-such-repo/issues/1' }` (expect 200). In the signed-in context, `page.route('https://github.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>e2e github stub</title>' }))`, so GitHub is never contacted. Go to the link again. Check 4a: one more to-github POST (2 in all), answered 200 with that `github_issue_url`. Check 4b: the page ends on that GitHub URL with the stub title.
  5. **Console:** no `pageerror`; console errors other than the login page's expected 401 on `/api/users/me` are listed as a FAIL.
  - `finally`: `DELETE /api/admin/feedback/<id>` with the admin Bearer (the test admin is a system admin); print `cleaned up 1 feedback item`, or a FAIL line if it did not answer 200. Close the browser. Exit 1 if any check failed.
- [ ] **Step 2: Syntax check only:** `node --check scripts/e2e-loop-issue-link.mjs`. Expect: no output. (It runs against preview in Verification, after the push.)

- [ ] **Step 3: `docs/loop.md`.**
  - In "Triage + Convert to GitHub", the numbered item 1 is stale (it describes `projects.github_repo` and the builder Settings tab; Loop reads `apps.github_repo`, see `findAppBySlug` in the to-github route). Replace it with: "The app needs a `github_repo` (`owner/name`). An admin sets it at `/admin/apps/<slug>` (Settings, "GitHub repo"); the save checks the token can reach the repo. (`projects.github_repo` on the builder's Settings tab is a different field: it is for the brief reader in build repos.)"
  - Add a section after "States":

```markdown
### Make GitHub issue from the email

The new-feedback email has a second line under **Review**, **Make GitHub issue**,
when the app has a `github_repo`. The link is
`https://ibuild4you.com/admin/apps/<slug>?id=<feedbackId>&make=issue`. Opening it
creates nothing by itself (mail scanners open links): it opens the item in the
inbox, through sign-in if needed (`redirectTo` keeps the link), and the page then
makes one POST to `/api/admin/feedback/<id>/to-github` and goes to the issue on
GitHub. Opening the link again goes to the same issue. Who may use it: the same
people who may press **Convert to GitHub issue** (system admins, and the app's
Garm owners and collaborators). The route claims the item for 60 s
(`github_issue_claim_at`) before calling GitHub, so two tabs or a double click
make one issue; the second caller gets 409 and the page retries until the
first is done. If the repo is missing, the item is gone, the visitor lacks
access or GitHub fails, the page says so above the inbox and the item is still
there to retry.
```

- [ ] **Step 4: `docs/env-vars.md`:** in the `GITHUB_TOKEN` line, replace "Per-project repo is configured on `projects.github_repo` (set for byside + prntd 2026-07-04, photomirande 2026-10-24)." with "The repo is the Loop app's `apps.github_repo`, set at `/admin/apps/<slug>`. Production only: Preview has no `GITHUB_TOKEN` (checked 2026-11-29), so to-github answers 500 `no_token` there."

- [ ] **Step 5: `docs/changelog.md`:** prepend under the intro, above the 2026-11-29 entry, filling in the PR number at merge:

```markdown
**2026-11-29 (Loop: Make GitHub issue from the email, PR #NNN, PR 2 of #281):** The new-feedback email has a second link under Review, "Make GitHub issue", when the app has a `github_repo`. It opens the item in the inbox (`/admin/apps/<slug>?id=<id>&make=issue`), through sign-in if needed, and the page makes the issue with one POST and goes to it on GitHub; opening it again goes to the same issue (Nico's ruling of 2026-11-28, replacing the spec's "refused if one exists"). The link creates nothing by itself. The to-github route now answers an existing issue before checking the app, repo or token, adds a `code` to its errors, and claims the row in a transaction for 60 s (`github_issue_claim_at`) so two calls at once make one issue (the second gets 409 `in_progress`). The login page's `redirectTo` is now honoured from `/admin/apps/<slug>` and accepts only a same-site path, so the Review link also keeps `?id=` through sign-in (it used to land on the dashboard). Spec item 7 of `docs/superpowers/specs/2026-11-28-loop-states-design.md`, plan `docs/superpowers/plans/2026-11-29-loop-issue-link.md`.
```

- [ ] **Step 6: `CLAUDE.md`, "Next Steps" only.**
  - In the Watch bullet "Loop states (#281)", replace the sentences from "Next: PR 2, the one-click…" to the end of the bullet with: "PR 2 (the one-click "Make GitHub issue" link, PR #NNN) merged <date>. Watch: the next new-feedback email on an app with a repo has the Make GitHub issue line under Review, and one on an app without a repo does not; the first real click lands on a new issue, a second click on the same issue, and the repo has one issue for the item. Not seen anywhere: a real issue made through the link (preview has no `GITHUB_TOKEN`), two tabs at once, and a collaborator who is not a system admin (Eric) using it; his access is checked the first time he does."
  - In "Next", item 4 becomes: "4. Done: Loop states PR 2, the one-click "Make GitHub issue" link (PR #NNN). See Watch, Loop states."

- [ ] **Step 7:** `npm run lint`. Commit: `docs and e2e: Make GitHub issue from the email (#281 PR 2)`.

---

## Verification

Run in the worktree `/Users/nico/src/ibuild4you-loop-issue-link`, build first, all four must pass (do not commit `lib/build-info.json`):

```
NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1 npm run build
npm run type-check
npm run lint
npm test
```

Then the preview check: `git push origin loop-issue-link:preview --force`, wait 1 to 2 minutes for Vercel, run `node scripts/e2e-loop-issue-link.mjs` and read every PASS/FAIL line and the screenshots.

What the preview e2e proves, in a real browser on a real deploy:
1. A visitor with no session (what a mail scanner is) opening the link reaches the sign-in page and causes no to-github POST.
2. Sign-in returns to the same item with the intent intact, and the page makes exactly one POST.
3. `make=issue` is gone from the address bar after it is acted on, and a reload makes no second POST.
4. The page shows a clear message when no issue can be made (the no-repo case) and the item stays on screen.
5. A second click on an item that already has an issue goes to that issue (GitHub is stubbed by `page.route`, so it is never contacted).

What it cannot prove, and what covers it instead:
1. The email itself: preview sets `FEEDBACK_NOTIFY_SUPPRESS=on`, so no notification is sent. The unit tests on `buildFeedbackEmail` and `POST /api/feedback` cover the line, its placement and its HTML link; production is the first real look.
2. A real issue being made: Preview has no `GITHUB_TOKEN` (`vercel env ls`, 2026-11-29: Production only), so to-github answers 500 `no_token` on any app with a repo. The script refuses an app with a repo, so it can never make an issue in a real repository, even if preview gains a token later. Success is covered by the route and component unit tests; production is the first real issue.
3. Two tabs at once: on preview every call stops at the token check, before the claim. Covered by the concurrent-POST unit test.
4. React strict mode double effects: production builds do not double them. Covered by the StrictMode unit test.
5. A collaborator who is not a system admin: the test admin is a system admin. The access rule is unchanged (`requireFeedbackAccess`), and its tests stand.
6. Google sign-in: Playwright cannot drive Google. It returns through the same `redirectTo` state as the password form.

## After merge (the controller hands these to Nico one at a time, each self-contained)

1. The next new-feedback email for an app that has a GitHub repo shows two lines together: `Review: https://ibuild4you.com/admin/apps/<slug>?id=<id>` and under it `Make GitHub issue: https://ibuild4you.com/admin/apps/<slug>?id=<id>&make=issue`. An email for an app without a repo shows only Review.
2. A controlled first use (it makes one real issue, so do it on an app whose repo Nico is happy to hold a test issue, then close the issue on GitHub and archive the item): send a feedback note through that app's widget with a body like "test of the email issue link, safe to close". In the email, click Make GitHub issue. Pass: the inbox opens on the item, "Making the GitHub issue…" shows briefly, and the browser lands on a new GitHub issue whose body quotes the note. Fail: anything else, or a stuck "Making…" box.
3. Click the same link in the same email again. Pass: the browser lands on the same issue, and the repo's issue list has one issue for that note, not two.
4. Signed out (a private window): click the link. Pass: the sign-in page; after signing in, the same item opens and the browser goes to the issue. Fail: the dashboard.
5. When Eric (a collaborator, not a system admin) first uses the link, check it works for him (the spec's "Eric's access is checked when it is first used").
