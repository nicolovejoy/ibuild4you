# Brief Budget 30,000 Implementation Plan

**Goal:** Raise the brief's size budget from 20,000 to 30,000 characters. The rewrite target (the warn line, 80% of the budget) follows to 24,000 on its own.

**Why (Nico, 2026-12-14):** L6's live brief is 20,950 characters, of which decisions are 13,428 (64%) and shipped only 1,234. Three paid rewrite rounds failed `rewrite_over_budget` on 2026-12-12 to 2026-12-14: the 16,000 target could not be reached without dropping decisions. The next daily check is 2026-12-15 14:00 UTC.

**No spec.** This is one ruling by Nico, recorded above.

## What the code says (read 2026-12-14)

- `lib/agent/brief-size.ts:7` — `export const BRIEF_CHAR_BUDGET = 20000`. `BRIEF_WARN_CHARS = BRIEF_CHAR_BUDGET * 0.8` (line 10) is both the "near" warning line and the rewrite target.
- Every other source file reads the two constants (`lib/rounds/validate.ts`, `size-table.ts`, `size-prompt.ts`, `rewrite-eval.ts`, `approval-email.ts`, `curator.ts`, `lib/agent/next-convo-prompt.ts`, `curation-guide.ts`, `lib/brief/paste-preview.ts`).
- The eval fixture `lib/rounds/__tests__/fixtures/over-budget.ts` grows itself from the constants, so it follows.
- Hard-coded copies of the number: about 25 test files, the snapshot `lib/agent/__tests__/__snapshots__/prep-prompts-snapshot.test.ts.snap`, `app/dashboard/docs/next-conversation/page.tsx:50`, a comment at `lib/api/enrich-projects.ts:25`, and docs.

## Global Constraints

- The budget is 30,000. The warn share stays 0.8, so the warn line and rewrite target are 24,000. No other behaviour changes.
- Change the one constant. Do not add a second constant, an env var or a per-project setting.
- Not every `20000`, `20,000`, `20_000`, `16000` or `16,000` in the repo is the brief budget. Leave alone: `PREP_REFRESH_TIMEOUT_MS = 20_000` in `lib/rounds/approve.ts` and tests of it, anything under `lib/feedback/` and `app/api/admin/feedback/`, timeouts in `scripts/e2e-*.mjs`, `max_tokens` values, and the note writer's caps. Read each hit before changing it.
- A test that hard-codes a brief size to land on one side of a line must still land on the same side (under warn, near, over budget). Prefer deriving from `BRIEF_CHAR_BUDGET` / `BRIEF_WARN_CHARS` where the test already imports them; otherwise update the literal. Do not weaken or delete an assertion.
- Historical docs keep their numbers: `docs/changelog.md`, `docs/history.md`, everything under `docs/superpowers/` except this plan. Do not edit `CLAUDE.md` (the controller does).
- A stored `round_drafts` doc keeps the budget "as it stood at the time" (`lib/rounds/types.ts:42`). No migration.
- Reader-facing text lives in `lib/copy.ts`, not components. Code style: clear and plain, comments where not obvious.
- Commit messages end with: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`
- Never read any `.env*` file. Never run a script that calls the Claude API or touches Firestore.

## Review Focus

- A literal that was the budget or the target and was missed (grep the diff's absence: `20,000`, `20000`, `16,000`, `16000` in `lib`, `app`, `components`, `docs/*.md`).
- A literal that was not the budget and got changed.
- A test whose fixture size no longer sits on the side of the line its name claims.

### Task 1: Raise the budget to 30,000

**Files:** `lib/agent/brief-size.ts`, its test `lib/agent/__tests__/brief-size.test.ts`, the tests and snapshot that hard-code the number, `app/dashboard/docs/next-conversation/page.tsx`, `lib/api/enrich-projects.ts` (comment), `docs/brief-curation-guide.md`, `docs/runbooks.md`, `docs/data-model.md`, `docs/project-setup-json.md`.

**Steps:**

1. Test first. In `lib/agent/__tests__/brief-size.test.ts` make the expectations say budget 30,000 and warn line 24,000 (for example a 25,000-character brief is `near`, 30,001 is `over`, 23,999 is `none`). Run `npx vitest run lib/agent/__tests__/brief-size.test.ts` and see it fail.
2. Set `BRIEF_CHAR_BUDGET = 30000` in `lib/agent/brief-size.ts`. Update the comment above it only if it states the number.
3. Run `npx vitest run`. For each failing test, read it, decide whether the literal is the brief budget or target, and fix it per Global Constraints. Update the snapshot with `npx vitest run lib/agent/__tests__/prep-prompts-snapshot.test.ts -u` and read the snapshot diff: only budget and target numbers may change.
4. Grep for survivors: `grep -rnE "20[,_]?000|16[,_]?000" lib app components docs/*.md --include=*.ts --include=*.tsx --include=*.snap --include=*.md`. Every remaining hit is either not the budget (say which, in the report) or in a historical doc.
5. `app/dashboard/docs/next-conversation/page.tsx:50` hard-codes "over 20,000 characters": build the sentence from `BRIEF_CHAR_BUDGET.toLocaleString('en-US')` so it cannot drift again, in the smallest way that fits the file.
6. Docs: `docs/brief-curation-guide.md:12` (it is checked against `lib/agent/curation-guide.ts` by `curation-guide.test.ts`, keep them equal), `docs/runbooks.md` ("Round drafts: a rewrite round": 30,000 budget, 24,000 target), `docs/data-model.md` and `docs/project-setup-json.md` where they state the budget as current fact.
7. In `docs/runbooks.md`, in the rewrite-round paragraph, add one sentence: "The budget was 20,000 until 2026-12-14; three rewrites of L6 failed over budget because decisions alone were 13,428 characters."
8. Verify, in this order, from the worktree root: `NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1 npm run build`, then `npm run type-check`, `npm run lint`, `npm test`. All four must pass. Never commit `lib/build-info.json`.
9. Commit: `Brief budget raised to 30,000 characters (rewrite target 24,000)`.

## Left out, on purpose

- A second try for a rewrite that comes back over budget (Nico, 2026-12-14: wait).
- Trimming or archiving shipped batches (Nico, 2026-12-14: dropped; shipped is 1,234 characters of L6's brief).
