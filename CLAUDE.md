# CLAUDE.md

Guidance for Claude Code in this repository. Reference detail lives in `docs/`; read the named file before working in that area.

## What This Is

iBuild4you.com — an AI-powered project intake system. A conversational agent (Sam) guides a non-technical maker through discovery and keeps a structured "living brief" across sessions. Builders review briefs and annotate them; those annotations inform the agent's next session.

Roles: **requester / maker** (has the idea, chats with the agent), **agent** (converses, extracts structure, keeps the brief), **builder** (reviews briefs on a dashboard, annotates).

MVP: conversational intake → living brief → builder review → next session picks up where it left off. Not in MVP: process flow diagrams, data architecture drafts, microservice sketches, comparable app analysis, whiteboard UI mockups.

## Stack

- Next.js App Router on Vercel
- Firestore (`ibuild4you-a0c4d` Firebase project) — all DB access through API routes using Firebase Admin SDK, never from client components
- Firebase Auth with Google OAuth + email/password login (passcodes are retired; `/api/auth/passcode` answers 410)
- Shared `apiFetch()` client helper with Bearer tokens
- React Query for state management
- Tailwind CSS v4 with @theme inline tokens
- Claude API (Sonnet) for agent conversations via SSE streaming

Architecture is cloned from NoteMaxxing (`/Users/nico/src/notemaxxing`). NoteMaxxing patterns are the reference for how things should be done here.

## Commands

```
npm run dev          # Start dev server
npm run build        # Production build
npm run lint         # ESLint
npm run lint:fix     # ESLint with auto-fix
npm run type-check   # TypeScript check (tsc --noEmit)
npm run format       # Prettier format all files
npm test             # Run tests (vitest)
npm run test:watch   # Run tests in watch mode
```

## Architecture

- `app/` — Next.js App Router pages and API routes
- `app/api/` — All data access goes through API routes using Firebase Admin SDK
- `lib/firebase/` — Client SDK (`client.ts`), Admin SDK (`admin.ts`), `apiFetch()` helper
- `lib/s3/` — S3 client for file storage (`ibuild4you-files` bucket)
- `lib/api/` — Server-side auth helpers (`getAuthenticatedUser`, `requireAdmin`)
- `lib/hooks/`, `lib/query/`, `lib/types/` — React hooks, React Query config and hooks, entity types
- `lib/copy.ts` — All user-facing text centralized in one file
- `lib/agent/` — Agent system prompt, prep prompt, welcome message generator, constants
- `components/ui/` — Reusable UI primitives; `components/builder/` — builder project view (Brief, Conversations, Settings tabs); `components/maker/` — maker project view (chat, brief card)
- `lib/email-in/` + `app/api/webhooks/resend/inbound/` — project email (email-in): the address, the sender check, the store and the new-text filter. Runbook: `docs/runbooks.md`, "Project email"
- `lib/integration/` + `app/api/integrations/` — stars-demo round-two integration
- **Loop** — the feedback mechanism: a widget embedded on host apps → `/api/feedback` → admin inbox at `/admin/feedback` (per-app at `/admin/apps/<slug>`) → optional GitHub issue. Overview and how to embed: `docs/loop.md`. Wire contract: `lib/feedback/README.md`.

Key pattern: clients call `apiFetch()` which attaches the Firebase Bearer token. API routes call `getAuthenticatedUser(request)` to verify the token server-side before accessing Firestore via `getAdminDb()`.

## Data Model

One line per collection. Fields, limits and history are in `docs/data-model.md`; read it before changing a collection.

- **users** — identity, auto-populated from Google sign-in
- **approved_emails** — per-email approval. Not the sign-in gate (Garm is), but an input to the Garm grant
- **project_members** — roles owner, builder, apprentice, maker. Nobody can edit their own row. A row may carry one second sign-in address, `also_signs_in_as`
- **projects** — one per maker engagement: agent config, requester, tracking fields, `maker_waiting_since`, `thumbs_down_count`
- **sessions** — one conversation between maker and agent; snapshots agent config at creation
- **messages** — role (user/agent), timestamp, optional `file_ids`, `kind`, and the maker's `rating`
- **files** — metadata in Firestore, bytes in S3
- **briefs** — the living brief, versioned (`briefs/{id}/versions`), with `briefs/{id}/notes`: one short note per conversation stretch, folded in at the next curated paste. The app does not rewrite the brief after a conversation; the comms agent curates it at each paste
- **project_emails** — mail members sent to a project's email address; the note writer reads it with the chat. The address never sends
- **reviews** — builder annotations on a brief
- **apps**, **loop_read_keys**, `loop_signing_secrets` — Loop host apps and their keys. App admins live only in Garm
- **build_status_keys**, **projects/{id}/build_reports** — the per-repo key and the status reports Claude Code posts from a build repo
- **round_drafts** — the app's drafts of a brief's next round, one doc per attempt (`pending`, `failed`, `stale`, `expired` so far); the curator's three memory files live at `projects/{id}/curator_memory/{name}`
- **garm_denials** — counts-only sign-in denials, no addresses
- **integration_groups / _participants / _messages / _ops** — stars-demo round two, server-to-server only, kept apart from `messages` on purpose

## Project Setup JSON

Projects are created by JSON (`POST /api/projects`, only `title` required; the dashboard's "Import JSON" tab takes the same payload) and updated by `PATCH /api/projects` (a fixed field list). The full schema, participants, `language`, `model`, locked and contested decisions, decision provenance and open-risk owners are in `docs/project-setup-json.md`. Read it before touching payloads, locks or `PUT /api/briefs`.

Rules to keep in view:
- A stamped ferry-desk paste cannot drop, reword or unlock a locked decision; the server restores locks (`restoreLocksOnPaste`).
- Code stamps decision provenance and never trusts the model's.
- `seed_questions` reach the agent only in `discover` mode and `builder_directives` only in `converge`. Guardrails for every session go in `context`.
- The brief stays in English whatever the maker's `language`.

## Agent Behavior Rules

- Neutral, non-opinionated tone; slightly mirrors the maker's writing style
- Plain language only — never UX jargon like "user journeys" or "microservices"
- Early sessions: broad discovery. Later sessions: more specific as the brief fills in
- At natural checkpoints, summarize back for validation ("So you want X and Y but not Z, right?")
- Sam asks the maker about maker-owned open risks when it fits, and does not push them on builder-owned ones
- The system prompt carries the living brief, builder annotations, prior session history and the notes not yet folded into the brief
- Owners and builders can write in the conversation; their messages are labelled Builder, as guidance rather than the maker's own words
- A conversation opens with the builder's `welcome_message` word for word when it is new for this round. Otherwise, on session 2+, the agent greets through kickoff (maker-only), or posts a canned "nothing queued yet" note when no paste is queued

The full rules, including who speaks first: `docs/agent-behavior.md`. Read it before changing chat, kickoff or welcome code.

## Testing & Deployment

- **Preview**: `preview.ibuild4you.com` follows the `preview` git branch. To put a feature branch there: `git push origin <branch>:preview --force` (Vercel rebuilds in 1–2 min).
- Risky changes ship by PR and a preview test. Trivial or doc-only changes can go direct to main.
- **CI/CD**: GitHub Actions runs `type-check`, `lint`, `build`, `test` on PRs and pushes to main. Vercel deploys (preview per branch, prod on main).
- **TDD when possible**: write tests before implementation. Skip only when it does not fit (pure UI layout, exploratory prototyping).
- **Agent-driven e2e**: headless Playwright through `scripts/lib/preview-login.mjs` (`launchLoggedIn()`, password login; Playwright cannot drive Google). It needs the gitignored `.ibuild4you-bypass` and `.test-admin-password`. The test admin resolves to `owner`, so maker-only behaviour (the kickoff greeting) needs a test-cast identity. Setup, overrides and rebuilding on a new machine: `docs/runbooks.md`.

## Code Style

Clarity over cleverness: clear and straightforward code, no clever abstractions, comments where it is not obvious, NoteMaxxing patterns.

## Next Steps

> Shipped history lives in `docs/changelog.md` (newest first). **Prepend an entry there at session end**; `/handoff` does not touch docs. This section is live work only. Backlog: `gh issue list --state open`. The full note behind each Watch line: `docs/history.md`, "Next Steps as it stood on 2026-12-03".

**In progress: the app drafts Danny's L6 round and Nico approves with one tap** (since 2026-12-03). Rulings (Nico, 2026-12-03): his approval is his yes on scope and stays for good; the curator keeps per-brief memory files; he can run the check at will from a "Draft the round now" button on the Brief tab; every recommendation in the spec's open questions accepted; `max_tokens` 32,000; failure email on cron failures only.
- Spec: `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md` (seven slices in "Build order"). Plan and rulings: `docs/superpowers/plans/2026-12-03-danny-loop-without-nico.md`. Explainer page for Nico: https://claude.ai/artifact/5hNi2p4iasQ1BvXcserTqG
- Done: slice 1 (PR #326, `buildPrepForProject` in `lib/agent/prep-server.ts`), slice 2 (PR #327, `applyBriefPaste` in `lib/brief/apply-paste.ts`, `applyProjectConfig` in `lib/projects/apply-config.ts`), slice 3 (PR #328, `startSession`, `refreshPrepNudge`, `emailMakers`), slice 4 (PR #329, `draftRound` in `lib/rounds/draft.ts`, `POST /api/rounds`, `GET /api/rounds/[id]`; nothing in the UI or a cron calls it yet), slice 5 (PR #330, `deriveAskedFor` in `lib/rounds/asked-for.ts`, `buildApprovalEmail` in `lib/rounds/approval-email.ts`, `sendApprovalEmail` in `lib/rounds/send-approval.ts`; a pending draft stores its approval email and mails the owners), slice 6 (PR #331, `approveRound` in `lib/rounds/approve.ts`, `POST /api/rounds/[id]/approve` and `/dismiss`, the `/rounds/[id]` page, the pending line and "Draft the round now" on the Brief tab), slice 7 (PR #333: `cronDecision` in `lib/rounds/trigger.ts`, `runRoundDraftsCron` in `lib/rounds/cron.ts`, `GET /api/cron/round-drafts` at 14:00 UTC, the approval email's send claim, `scripts/set-round-autodraft.mjs`). Drafting on demand and one-tap approve are live on production; the daily check is live too (merged 2026-12-04) and does nothing until a brief is switched on.
- Next: the "Before the switch goes on for L6" line. On production on the morning of 2026-12-05, with no brief switched on, `vercel logs` shows one `round_cron_done` line with `checked: 0` and `api_usage` has no new `round.curate` row. Runbook: `docs/runbooks.md`, "Round drafts: the daily check".
- Rulings on the slice 7 review (Nico, 2026-12-04), built on the slice 7 branch: a dismissed draft does not come back the next morning (#332, `round_draft_dismissed_key`, skip reason `same_dismissed_input`); a send that died after its claim is mailed once more when the claim is 15 minutes old (`email.resend_claimed_at`, two mails at most, ever). Calls 1 and 4 stand; call 3's budget is 45 seconds.
- Seen on preview, 2026-12-04: `scripts/e2e-round-cron.mjs` ALL PASS after the cron secret was rotated (the 1Password item `ibuild4you-cron-secret` held a placeholder; reference and rotation steps in `docs/env-vars.md`). Nico runs it, since it needs `op run`: `op run` with the ops and preview templates as `--env-file`, then `node scripts/with-preview-env.mjs node scripts/e2e-round-cron.mjs`. Not yet seen: a production cron run with the new secret (the 2026-12-05 check above covers it; a 401 in `vercel logs` on any cron route means production missed the new value). Loose ends: the ops template's comment above its `CRON_SECRET` line still says the secret is prod-only with no item, and Vercel's Development environment keeps the old value.
- Left open: a good draft whose store fails three times (1 second apart) is usually still lost; it logs `round_draft_store_failed` with its cost (the retry logs `round_draft_store_retried` when it saves one). Not seen: a real approval email through Resend and an approve from it (preview suppresses). A curator memory write was seen on preview on 2026-12-04 (`memory_written: ["about"]` in the approve result); none on production yet. The preview check `scripts/e2e-round-draft.mjs` failed three grades ("1 unfolded note (got 0)") when the note writer wrote no note for the test admin's message (`brief.note_empty`); it now sends its chat messages as the test-cast originator, on the brief as an apprentice (a maker row would get the approve email, which preview really sends to `@ibuild4you.com`). Seen on preview, 2026-12-04: ALL PASS, the note written, the approve ran as `start` with conversation 2, and only the example.com maker in the send list.
- Before the switch goes on for L6. Done on 2026-12-04: the curator memory seeded on production (`about`, `voice`, `promises` at version 1, `seed`; the comms conversation's answer minus Danny's address, two other people, the by-hand payload mechanics and two stale or off-topic lists); the owner check (the switch script's dry run counts 1 active owner); one real round by hand, the first real `brief_patch` (stamped, `features`, `open_risks`, `shipped`, `queued`, `drop`), imported as v70 at 18,425 characters. The import stopped after the brief on the size note ("Brief updated. Read the note above, then continue.", by design when the import has a warning), so conversation 32 and Danny's email needed a second press of "Start conversation 32 & email Danny"; not confirmed pressed. A message flashed by at the import and was not read. Left: confirm conversation 32 started and Danny was mailed (`apply_import` log line, `welcome_posted`); the payload, kept uncommitted at `.superpowers/l6-round-payload.json`, made into the curator test fixture in a redacted form (the method is IP-sensitive); after Danny next answers, "Draft the round now" on L6 for one real approval email and an approve from it; then the switch with `--apply`. The Loop-feedback tool for the reader is deferred.

**Watch.** Shipped, not yet seen in real use. One line each: what to look for, then where to look if it is wrong.
- F4FC notes (PR #267; F4FC is Danny's, slug `l6-shapes-positions-game`): a half-answered risk is settled with its answer plus one new risk for what is left; no topic is a risk's text.
- F4FC brief size: v63 may be over the 20,000 budget again. Read the size line in the next prep.
- F4FC next paste (PRs #268, #294): the first real `brief_patch`; the line under the paste box matches what it meant; nothing refused for a drop text that does not match; the `apply_import` log line carries `welcome_posted` with no `apply_import_failed`.
- F4FC next prep (PR #270): `Sessions so far:` has the real number or is left out. 0 again means the sessions endpoint returns an empty list.
- `try_it` (PR #275): the first real build report with one, and the next prep's welcome bases its test steps on it.
- Loop (#281, PRs #304, #312, #321, #323): an old-value or spam row in the production inbox; the Make GitHub issue line only in emails for apps with a repo; a first click makes one issue and a second lands on it; a collaborator who is not a system admin (Eric). Checks: `docs/superpowers/plans/2026-11-29-loop-issue-link.md`, "After merge".
- Stale paste (PR #280): the line under the box says the brief moved and to re-copy the prep, the preview says the changes were not evaluated, Import gives the "out of date" dialog.
- Note names and empty notes (PR #288): headings "Email of …" and "Conversation and email of …"; pleasantries write no note and log `brief.note_empty`. If a "nothing relevant" note still arrives, the fix is a stronger prompt example, not a text match in code. Plan: `docs/superpowers/plans/2026-11-23-note-names-and-empty-notes.md` (Verification).
- Welcome and reminders (PR #292): on an import into an unanswered conversation, one welcome, Nudge offered with no Start window, and the strip says when the next reminder is due. Maker replies not appearing until a reload: look at `useRealtimeMessages` first.
- Access (PR #294): the slug lookup answers 404 to a signed-in non-member. A member reports a brief gone: look at `removed_at` on their `project_members` row first.
- Slow refusals (PR #300): a refusal that shows late is probably the mutation default `retry: 1`; only four hooks were changed.
- Invitation draft (PR #301): two sentences, names the maker's page from the brief title, no time estimate or "whenever". Rules: `lib/agent/outbound-rules.ts`. Read drafts first with `scripts/eval-prep-draft.ts`.
- Dashboard (PRs #302, #303, #308): if cards feel slow, time `/api/projects` in the browser's resource timings before changing anything. Bump `PERSIST_BUSTER` in `lib/query/persist.ts` when the `Project` shape changes.
- A maker's email counts as an answer (PRs #307, #316): the next maker email flips the card to Your turn with "emailed" and the reminder strip says paused; Bill's next import starts a new conversation, not into the open one.
- "Also signs in as" (PRs #310, #318): Bill signs in with Gmail and sees his brief; his next AOL email is stored as his; no `[garm-dual-write] sync failed` line on removing a row with a second address. Garm aliases are global, so none from the People panel.
- Nico's two addresses (PRs #313, #314): a Garm alias, Gmail to me.com, for him only. Gmail must not go back on a member row as a second address (the grant write answers 409 and the row counts in the reconcile's `missing_count`). Not seen: a quote of his Gmail address credited to him.
- One-press import (PR #315): a real press of "Import & start conversation N" or "Import & remind NAME" and the email each sends. An unstamped payload always warns, so it takes a second press. The reminder goes to the requester only.
- L6 feedback through Sam (PRs #317, #320): Danny's next conversation that decides on a report closes it in the inbox with his words in its notes, lists it on the note, and does not raise it again; the first real prompt that says "N older open reports are not shown".
- Project email (PR #269): an inline reply under one line of a maker email. Limits and logs: `docs/runbooks.md`, "Project email".

**CI flakes.** A build-step failure with a `next/font` error in `app/layout.tsx` is a failed Google font fetch: rerun the job.

**Default way of working for SDD tasks** (since 2026-11-23): Opus plans and reviews, Sonnet implements, the session model briefs and gates, and a headless preview pass after the last fix is part of it. Left for Nico's eye: the stored-email viewer and the file preview.

**Queue.**
- Builder Settings tab (PRs #273, #274), open from the mock: switches for the two Sam checkboxes; the help text under the Sam controls is still cool grey.
- Relay efficiency (spec `docs/superpowers/specs/2026-11-15-relay-efficiency-design.md`): projects 1 to 5 are done. Project 6 is on ice (Nico, 2026-11-28; #217 stays closed): reopen when a test result the maker gave is found missing or wrong in a note. prntd has no build status key, so its reports go to Nico. byside is archived.
- Home page (Nico, 2026-11-10), parked under "Later" in `docs/superpowers/plans/2026-11-09-home-page-mocks.md`: the shipped-work grid (waits for five or six projects with client OK per tile), the Tideline real-conversation variant (gated on the maker's OK), and whether the signed-in dashboard and maker chat get a redesign.

## Gotchas and runbooks

**🔴 `npm run type-check` is NOT equivalent to `npm run build` in a worktree.** `type-check` is `tsc --noEmit`, and tsconfig includes `.next/types/**/*.ts` — absent in a fresh worktree, so Next's route-signature validation silently checks **nothing** (a branch with `export const` in a `route.ts` passed three reviews this way). **In a worktree, run BOTH `npm run build` AND `npm run type-check` before claiming clean**: `build` skips test files (a badly typed test mock passes `build` and fails CI's `tsc`, PR #176); `type-check` skips route-export validation without `.next/types`. Either alone is a false green.

The rest is in `docs/runbooks.md`. Read the matching section before working in that area:
- Note-writer cost runaway (how to find it, the emergency stop script)
- Garm (false denials, aliasing, the listing contract, the Loop admin check)
- Brief reader for build repos (launcher, `--check`, `post_build_status`, the 1Password items)
- Prod diagnostics, email links, stars-demo, monitoring
- Preview gotchas and the agent-driven e2e harness

Rules to keep in view:
- Garm is the fail-closed sign-in gate, with no env-var escape hatch. Never fix an aliasing case by adding a second `project_members` row.
- A route that fails soft cannot be verified by its status code. Grep `vercel logs <deployment> --expand` for the `*_failed` event.
- UptimeRobot watches `/api/health`. Do not add a cron workflow for it.

## Env vars

What each one does, where its value lives in 1Password and what happens when it is unset: `docs/env-vars.md`. Read it before adding, changing or debugging one.

Names: `CRON_SECRET`, `ANTHROPIC_API_KEY`, `CHAT_MODEL` (optional), `RESEND_API_KEY`, `RESEND_INBOUND_SECRET`, `RESEND_INBOUND_FETCH_URL` (optional), `FEEDBACK_INBOX_HOST` (optional), `FEEDBACK_NOTIFY_SUPPRESS`, `GITHUB_TOKEN`, `GARM_URL`, `GARM_KEY`, `GARM_ADMIN_KEY`, `GARM_LOOP_KEY`, `GARM_DUAL_WRITE`, `LOOP_SENDER_TAG_SECRET`, `STARS_INTEGRATION_SECRET`.

Rules to keep in view:
- Never set `GARM_LOOP_KEY` on Preview. Garm has no preview instance, so preview would change real production apps and grants.
- `FEEDBACK_NOTIFY_SUPPRESS=on` is set on Preview on purpose, and never on prod.
- `GARM_URL` or `GARM_KEY` unset means sign-in denies. `GARM_DUAL_WRITE` must be exactly `on`.
- A model id in `CHAT_MODEL` needs a row in `lib/observability/anthropic-pricing.ts`, or every call logs `$0`.

<!-- SHARED-CONVENTIONS:BEGIN v=5450946fc053 — auto-managed, do not edit here; source: prompt-lab/workflow/claude-md-shared.md (edit + re-sync) -->
## Shared conventions

<!-- These are Nico's cross-repo output rules. They're materialized into each repo's
CLAUDE.md so every agent (local, cloud, headless) sees them as plain text. Source of
truth: prompt-lab/workflow/claude-md-shared.md — edit there and re-sync, never here. -->

- **Clickable URLs.** When pointing at any web destination (dashboard, repo, PR, deploy, settings, docs, localhost), print the full bare URL — `https://example.com` or `http://localhost:8080` — on its own, never just the page's name and never a markdown `[label](url)` link. Nico's terminal auto-linkifies raw `https://` text, so a bare URL is one-click and stays copyable.

- **Number your questions.** Any time you ask Nico more than one question, present them as a numbered list (1., 2., 3.) so he can answer by number with no ambiguity. A single standalone question needs no number.

- **Never ask Nico to recall a past moment.** No "think of the last time X happened", "walk me through the last time…", or any question he can only answer by remembering an event. Look the history up yourself (the prompt-history DB, git, logs, the data), then propose something concrete for him to react to, or ask directly what he wants. This overrides the brainstorming skill's "walk me through the last time" question style (Nico, 2026-11-03).

- **Recaps carry no issue or PR numbers.** Session summaries and recaps written for Nico are plain mental models: lead with the theme or the user-facing change, then what is live, what is in flight, what is owed. No GitHub issue or PR numbers and no commit hashes, unless he is working on that exact item right now; if he needs one to act, give one full URL. Numbers still belong in CLAUDE.md, PR bodies, handoff notes and the session record, where the next agent needs them (Nico, 2026-10-17, from musicforge).

- **Self-contained smoke-test instructions.** When you ask Nico to manually test or verify an app or website, assume zero carried-over context — he should never scroll back or recall a URL/path/credential from earlier. Always include: the exact URL (full `https://…` or `http://localhost:…`, restated even if mentioned above), the precise steps in order, and what a pass vs. fail looks like. Repetition here is a feature, not clutter.

- **UTC at rest, Pacific on display.** Timestamps are stored in UTC, always. A *calendar day* shown to a human is `America/Los_Angeles` — Nico's day, and the clock the work actually happened on. The two rules that follow are the ones that get broken: never form a date bucket with `new Date(…).toISOString().slice(0,10)` (that is UTC, so every chart axis and "today" silently rolls over at 5pm Pacific — it put a phantom tomorrow bar on the Prompt Lab dashboard), and never bucket UTC-stamped rows with a bare `date(col)` in SQL. Use `Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' })` in JS and an explicit zone in SQL/Python. Storage in local time is also wrong — it can't be migrated across a DST boundary without loss.

- **No marker before a copy-paste command block.** Nico's terminal renders markdown bullets (`-`, `*`, `•`) as `●`, which breaks paste into zsh. The line directly above a fenced command block must be a plain-text label ending in a colon — never a bullet, dash, asterisk, or number. For loud copy targets, lead the label with `📋` + bold `COPY THE BELOW`, then a colon, then the block. Bracket anything Nico will paste elsewhere (a prompt for another agent, a multi-line command) with a ruler line of `================` above the label and below the closing fence. Rulers go outside the fence so they aren't copied, each with a blank line before it (a `===` line directly under text renders as a heading).

- **No bare backslash in a copy-paste command block.** A `\` is load-bearing shell syntax that renders invisibly and gets silently dropped somewhere between the markdown render, the clipboard, and zsh. `find … -exec test -e {} \; -delete` arrived in the terminal as `… {} ; -delete`, which zsh split into two commands and reported as `find: -exec: no terminating ";"` plus `command not found: -delete` (2026-09-20). Quote it instead — `';'` is exactly equivalent to `\;` and survives any copy path. For the same reason never break a command across lines with a trailing `\`: write one long line, however wide it wraps.

- **Reader-facing text lives in content or copy files, not inline in components.** Some repos ship French alongside English (selected-projects mirrors the site under `/fr`; ibuild4you has French public pages). There, every new string goes in the repo's strings/copy module or content folder, with its translation, and an English copy edit means updating the French twin too. Elsewhere, keeping text out of components is what makes `/localize` cheap later. Terms and register: `prompt-lab/workflow/localization/fr-glossary.md`.

- **A review another agent must act on goes on the PR.** A review that another agent must act on, or that must outlive the session, is posted as a PR comment (`gh pr comment`), where the next session or agent finds it. Live, in-session reviews between Nico and the agent stay in chat. There is no devlog.md: the history DB is the one session record.

- **Browser testing runs headless.** A headed browser takes focus on Nico's Mac. Run Playwright headless, with Edge (`channel: 'msedge'`) for desktop runs wherever a config picks a browser. Never use `headless: false`, `--headed`, `--debug`, `--ui` or `PWDEBUG` unless Nico asks for it in this session. For a visual check, take a screenshot or record a trace (`trace: 'on-first-retry'` or `'on'`) instead of opening a window. The Claude-in-Chrome extension is the one thing that drives Nico's real Chrome, on purpose.

- **WebKit test runs record no frames on a Mac.** While the display is asleep, macOS WindowServer keeps every captured window buffer until a display wakes, and at 65,536 it aborts and ends the login session (2026-11-09; https://github.com/microsoft/playwright/issues/43066). Playwright's WebKit trace screenshots and video capture 25 times a second. In any config with a WebKit project, set `screenshots: false` on the trace for local runs (`trace: { mode: 'retain-on-failure', screenshots: false }`, any mode) and leave video off; CI on Linux may keep them. With that set, `--trace on` stays safe. Plain `page.screenshot` is fine, and Edge and Chromium are unaffected. Do not use `caffeinate -d` for this: it cannot wake a sleeping display and has no time limit around a command. Healthy reading: `ioclasscount IOSurface` between 400 and 900.
<!-- SHARED-CONVENTIONS:END -->
