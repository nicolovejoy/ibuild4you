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

**Next to build: the one-press import shows its warnings before the press** (ruled by Nico, 2026-12-11). Any warning after the save stops the import before the next step, and L6 warns on size every time: on 2026-12-11 an L6 import saved the brief and started nothing until a second press. Spec: `docs/superpowers/specs/2026-12-11-one-press-import-warnings-design.md`. No plan yet: write it, then build by SDD.

**In progress: the app drafts Danny's L6 round and Nico approves with one tap** (since 2026-12-03). Rulings (Nico, 2026-12-03): his approval is his yes on scope and stays for good; the curator keeps per-brief memory files; he can run the check at will from a "Draft the round now" button on the Brief tab; every recommendation in the spec's open questions accepted; `max_tokens` 32,000; failure email on cron failures only.
- Spec: `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md` (seven slices in "Build order"). Plan and rulings: `docs/superpowers/plans/2026-12-03-danny-loop-without-nico.md`. Explainer page for Nico: https://claude.ai/artifact/5hNi2p4iasQ1BvXcserTqG
- Done: slice 1 (PR #326, `buildPrepForProject` in `lib/agent/prep-server.ts`), slice 2 (PR #327, `applyBriefPaste` in `lib/brief/apply-paste.ts`, `applyProjectConfig` in `lib/projects/apply-config.ts`), slice 3 (PR #328, `startSession`, `refreshPrepNudge`, `emailMakers`), slice 4 (PR #329, `draftRound` in `lib/rounds/draft.ts`, `POST /api/rounds`, `GET /api/rounds/[id]`; nothing in the UI or a cron calls it yet), slice 5 (PR #330, `deriveAskedFor` in `lib/rounds/asked-for.ts`, `buildApprovalEmail` in `lib/rounds/approval-email.ts`, `sendApprovalEmail` in `lib/rounds/send-approval.ts`; a pending draft stores its approval email and mails the owners), slice 6 (PR #331, `approveRound` in `lib/rounds/approve.ts`, `POST /api/rounds/[id]/approve` and `/dismiss`, the `/rounds/[id]` page, the pending line and "Draft the round now" on the Brief tab), slice 7 (PR #333: `cronDecision` in `lib/rounds/trigger.ts`, `runRoundDraftsCron` in `lib/rounds/cron.ts`, `GET /api/cron/round-drafts` at 14:00 UTC, the approval email's send claim, `scripts/set-round-autodraft.mjs`). Drafting on demand and one-tap approve are live on production; the daily check is live too (merged 2026-12-04) and does nothing until a brief is switched on.
- Next: the switch is on for L6 since 2026-12-08; read the first daily check in the logs, then the first round it drafts by itself. Seen on production, 2026-12-05, with no brief switched on: one `round_cron_done` line with `checked: 0` at 14:00 UTC and no 401 on any cron route, so production has the rotated secret (`api_usage` was not read; with `checked: 0` no curator call is made). Runbook: `docs/runbooks.md`, "Round drafts: the daily check".
- Rulings on the slice 7 review (Nico, 2026-12-04), built on the slice 7 branch: a dismissed draft does not come back the next morning (#332, `round_draft_dismissed_key`, skip reason `same_dismissed_input`); a send that died after its claim is mailed once more when the claim is 15 minutes old (`email.resend_claimed_at`, two mails at most, ever). Calls 1 and 4 stand; call 3's budget is 45 seconds.
- Seen on preview, 2026-12-04: `scripts/e2e-round-cron.mjs` ALL PASS after the cron secret was rotated (the 1Password item `ibuild4you-cron-secret` held a placeholder; reference and rotation steps in `docs/env-vars.md`). Nico runs it, since it needs `op run`: `op run` with the ops and preview templates as `--env-file`, then `node scripts/with-preview-env.mjs node scripts/e2e-round-cron.mjs`. Vercel's Development environment got the same value on 2026-12-11. Loose end: the ops template's comment above its `CRON_SECRET` line still says the secret is prod-only with no item; the secrets hook keeps that file out of the agent's hands, so the edit is Nico's.
- Left open: a good draft whose store fails four times (pauses of 1, 5 and 15 seconds) is still lost, and stays so by ruling (Nico, 2026-12-05: longer pauses, no second store); it logs `round_draft_store_failed` with its cost (the retry logs `round_draft_store_retried` when it saves one). Not seen: an approve that runs from the email's link (the first real round, 2026-12-08, was approved on the page). A curator memory write was seen on preview on 2026-12-04 (`memory_written: ["about"]` in the approve result); on production the first approve was due to rewrite `promises` and logged no `round_memory_write_failed`, but the stored result was not read. The preview check `scripts/e2e-round-draft.mjs` failed three grades ("1 unfolded note (got 0)") when the note writer wrote no note for the test admin's message (`brief.note_empty`); it now sends its chat messages as the test-cast originator, on the brief as an apprentice (a maker row would get the approve email, which preview really sends to `@ibuild4you.com`). Seen on preview, 2026-12-04: ALL PASS, the note written, the approve ran as `start` with conversation 2, and only the example.com maker in the send list.
- Before the switch goes on for L6. Done on 2026-12-04: the curator memory seeded on production (`about`, `voice`, `promises` at version 1, `seed`; the comms conversation's answer minus Danny's address, two other people, the by-hand payload mechanics and two stale or off-topic lists); the owner check (the switch script's dry run counts 1 active owner); one real round by hand, the first real `brief_patch` (stamped, `features`, `open_risks`, `shipped`, `queued`, `drop`), imported as v70 at 18,425 characters. The import stopped after the brief on the size note ("Brief updated. Read the note above, then continue.", by design when the import has a warning), so conversation 32 and Danny's email needed a second press of "Start conversation 32 & email Danny". A message flashed by at the import and was not read; most likely the amber "Brief moved from v69 to v70 … Import will stop and ask" line, which showed while the import was still running (its brief save refetches the brief before the project PATCH answers). The lines under the paste box are no longer shown during an import. Conversation 32 started and Danny was mailed (Nico, 2026-12-04). The round is the curator test fixture in a redacted form (`lib/rounds/__tests__/fixtures/real-round.ts`; the method is IP-sensitive, so no real word goes back in). Danny answered conversation 32 on 2026-12-05; its note failed three times on the 3,000-token cap and was written by hand on 2026-12-06 after the cap went to 8,000 (three Loop reports closed from it, the first real ones). Done on 2026-12-08: the first round the app drafted on production (L6, from v73, 1 note, $0.18), approved by Nico on the Review page; the brief went to v74, conversation 33 started with the draft's welcome and Danny was mailed (`round_approve_applied`, `step` `start`, no `*_failed` line). The approval email arrived through Resend; its link, opened after the approve, showed the round as already approved. The switch went on for L6 the same session (`scripts/set-round-autodraft.mjs l6-shapes-positions-game on --apply`, run by Nico: `round_autodraft false -> true`, 1 active owner, `Written.`). Emergency stop: the same script with `off --apply`. Left: read the next 14:00 UTC run in the logs (`round_cron_done` with `checked: 1`; `maker_not_answered` until Danny answers conversation 33). To look at in v74: whether the two items held in the dropped builder-picks risk (larger whole-song level; larger answer letters at Small and Medium) are still in the brief, and its size (the curator put it near 19.8k). The scope note to l6-music (build only what the brief holds) was sent on 2026-12-05. The Loop-feedback tool for the reader is deferred.

**Watch.** Shipped, not yet seen in real use. One line each: what to look for, then where to look if it is wrong.
- F4FC notes (PR #267; F4FC is Danny's, slug `l6-shapes-positions-game`): a half-answered risk is settled with its answer plus one new risk for what is left; no topic is a risk's text.
- F4FC brief size: v63 may be over the 20,000 budget again. Read the size line in the next prep.
- Rewrite round (PR #343, merged 2026-12-11): L6 is over the budget now. Read in the production logs on 2026-12-11: a press on 2026-12-09 and the daily checks of 2026-12-10 and 2026-12-11 (`checked: 1`, so Danny has answered conversation 33) each failed with `over_budget`, before the merge. The last failure left its `round_draft_failed_key`, so the daily check skips L6 as `same_failed_input` until something new arrives; a press of "Draft the round now" on the Brief tab drafts the rewrite regardless. Nico then did the round by hand on 2026-12-11 (a paste, conversation 34 started), which changes the input, so the daily check drafts again once Danny answers conversation 34. The first L6 draft after the brief passes 20,000 is a rewrite, not a failure email; read its counts and the Decisions dropped list before approving. Spec: `docs/superpowers/specs/2026-12-09-round-rewrite-over-budget-design.md`.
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
- Copy what's new (PR #339): the first real press on L6 copies a short block the comms agent accepts; the line under the buttons says why it is off and does not flash during an import. After a one-tap approve, use the full prep. Plan: `docs/superpowers/plans/2026-12-06-copy-whats-new.md`.
- Note cap (PR #338, 8,000 tokens since 2026-12-05): a long conversation writes its note on the first try; `write_note_max_tokens` in the logs again means the cap is still too low.
- An answered conversation is never reused (2026-12-08): after a maker has written or emailed in a conversation, the Brief tab button reads "Import & start conversation N", never "Import & remind". A brief whose header changed from Nudge to Start at this deploy was re-opened under the old rule. Rule: `lib/sessions/maker-replied.ts`; `docs/agent-behavior.md`, "Who speaks first". Seen once, 2026-12-08: the L6 approve started conversation 33 and did not remind into 32. The button's wording is not seen yet.
- Conversation number strip (PR #342): on L6 the Conversations tab opens with 33 in view and the numbers scroll sideways. If the hint that earlier numbers exist is too weak (a clipped number at the left edge and a thin scrollbar the headless screenshots did not show), add an edge fade. Check: `scripts/e2e-conversation-strip.mjs`, which needs `op run` with the preview template, so Nico runs it.
- Project email (PR #269): an inline reply under one line of a maker email. Limits and logs: `docs/runbooks.md`, "Project email".

**CI flakes.** A build-step failure with a `next/font` error in `app/layout.tsx` is a failed Google font fetch: rerun the job.

**Default way of working for SDD tasks** (since 2026-11-23): Opus plans and reviews, Sonnet implements, the session model briefs and gates, and a headless preview pass after the last fix is part of it. Left for Nico's eye: the stored-email viewer and the file preview.

**Queue.**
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
- A route that fails soft cannot be verified by its status code. Grep `vercel logs --deployment <deployment>` for the `*_failed` event.
- UptimeRobot watches `/api/health`. Do not add a cron workflow for it.

## Env vars

What each one does, where its value lives in 1Password and what happens when it is unset: `docs/env-vars.md`. Read it before adding, changing or debugging one.

Names: `CRON_SECRET`, `ANTHROPIC_API_KEY`, `CHAT_MODEL` (optional), `RESEND_API_KEY`, `RESEND_INBOUND_SECRET`, `RESEND_INBOUND_FETCH_URL` (optional), `FEEDBACK_INBOX_HOST` (optional), `FEEDBACK_NOTIFY_SUPPRESS`, `GITHUB_TOKEN`, `GARM_URL`, `GARM_KEY`, `GARM_ADMIN_KEY`, `GARM_LOOP_KEY`, `GARM_DUAL_WRITE`, `LOOP_SENDER_TAG_SECRET`, `STARS_INTEGRATION_SECRET`.

Rules to keep in view:
- Never set `GARM_LOOP_KEY` on Preview. Garm has no preview instance, so preview would change real production apps and grants.
- `FEEDBACK_NOTIFY_SUPPRESS=on` is set on Preview on purpose, and never on prod.
- `GARM_URL` or `GARM_KEY` unset means sign-in denies. `GARM_DUAL_WRITE` must be exactly `on`.
- A model id in `CHAT_MODEL` needs a row in `lib/observability/anthropic-pricing.ts`, or every call logs `$0`.

<!-- SHARED-CONVENTIONS:BEGIN v=633863b706bb — auto-managed, do not edit here; source: prompt-lab/workflow/claude-md-shared.md (edit + re-sync) -->
## Shared conventions

<!-- These are Nico's cross-repo output rules. They're materialized into each repo's
CLAUDE.md so every agent (local, cloud, headless) sees them as plain text. Source of
truth: prompt-lab/workflow/claude-md-shared.md — edit there and re-sync, never here. -->

Reasons and incidents: `prompt-lab/docs/shared-conventions-detail.md`.

- **Bare URLs.** Print the full `https://…` or `http://localhost:…` URL. Never a page name alone, never a markdown `[label](url)` link.

- **Number multiple questions** (1., 2., 3.). A single question needs no number.

- **Never ask Nico to recall a past event.** Look it up (history DB, git, logs), then propose something concrete. This overrides the brainstorming skill's "walk me through the last time" questions.

- **Recaps carry no issue numbers, PR numbers or commit hashes.** Lead with the change, then what is live, in flight and owed. If he needs one to act, give one full URL. Numbers belong in CLAUDE.md, PR bodies, handoff notes and the session record.

- **Smoke-test instructions stand alone.** Restate the full URL, the steps in order, and what pass and fail look like.

- **Store UTC; bucket and display days in `America/Los_Angeles`.** Implementation: `prompt-lab/web/day_helper.py`.

- **Above a command block, a plain-text label ending in a colon.** Never a bullet, dash, asterisk or number. For anything Nico pastes elsewhere, put a `================` ruler above the label and below the closing fence, outside the fence, each with a blank line before it. Loud copy targets lead the label with `📋` and bold `COPY THE BELOW`.

- **No backslash in a command block.** Write `';'` for `\;`, and one long line in place of a trailing `\`.

- **Reader-facing text lives in content or copy files, not components.** Where a repo ships French (selected-projects, ibuild4you), every string gets its translation and every English edit updates it. Glossary: `prompt-lab/workflow/localization/fr-glossary.md`.

- **A review another agent must act on is a PR comment** (`gh pr comment`). In-session reviews stay in chat. There is no devlog.md; the history DB is the session record.

- **Browser tests run headless, on Edge** (`channel: 'msedge'`). Never `headless: false`, `--headed`, `--debug`, `--ui` or `PWDEBUG` unless Nico asks in this session. For a visual check, take a screenshot or a trace. Only the Claude-in-Chrome extension drives his real Chrome.

- **WebKit on a Mac records no frames.** For local runs set `trace: { mode: 'retain-on-failure', screenshots: false }` (any mode) and leave video off. CI on Linux may keep them. `page.screenshot` is fine. Never `caffeinate -d` for this.
<!-- SHARED-CONVENTIONS:END -->
