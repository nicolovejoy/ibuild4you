# CLAUDE.md

Guidance for Claude Code in this repository. Reference detail lives in `docs/`; read the named file before working in that area.

## What This Is

iBuild4you.com — an AI-powered project intake system. A conversational agent (Sam) guides a non-technical maker through discovery and keeps a structured "living brief" across sessions. Builders review briefs and annotate them; those annotations inform the agent's next session.

Roles: **requester / maker** (has the idea, chats with the agent), **agent** (converses, extracts structure, keeps the brief), **builder** (reviews briefs on a dashboard, annotates).

MVP: conversational intake → living brief → builder review → next session picks up where it left off. Not in MVP: process flow diagrams, data architecture drafts, microservice sketches, comparable app analysis, whiteboard UI mockups.

## Stack

- Next.js App Router on Vercel
- Firestore (`ibuild4you-a0c4d` Firebase project), reached only from API routes with the Admin SDK, never from client components
- Firebase Auth with Google OAuth + email/password login (passcodes are retired; `/api/auth/passcode` answers 410)
- React Query for state management
- Tailwind CSS v4 with @theme inline tokens
- Claude API (Sonnet) for agent conversations via SSE streaming

Architecture is cloned from NoteMaxxing (`/Users/nico/src/notemaxxing`); its patterns are the reference.

## Commands

`npm run dev`, `build`, `lint`, `lint:fix`, `type-check` (`tsc --noEmit`), `format` (Prettier), `test:watch`; `npm test` (vitest).

## Architecture

- `app/` — pages; `app/api/` — API routes, the only path to data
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

Key pattern: clients call `apiFetch()`, which attaches the Firebase Bearer token; API routes call `getAuthenticatedUser(request)` before touching Firestore through `getAdminDb()`.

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

> Shipped history: `docs/changelog.md` (newest first). **Prepend an entry there at session end**; `/handoff` does not touch docs. Live work only here. Backlog: `gh issue list --state open`. Full notes behind every line below: `docs/history.md`, "Next Steps as it stood on 2026-12-12" (and "… 2026-12-03").

**Round drafts (the app drafts L6's round, Nico approves with one tap).** All seven slices shipped (PRs #326 to #333); code in `lib/rounds/`. Spec: `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md`. Runbook: `docs/runbooks.md`, "Round drafts: the daily check".
- State: daily check at 14:00 UTC, on for L6 since 2026-12-08. Emergency stop: `scripts/set-round-autodraft.mjs l6-shapes-positions-game off --apply` (Nico runs it).
- L6 is at conversation 39 (started by the approve of 2026-12-20), brief v80; v78 was 20,950 characters: decisions 13,428, shipped 1,234. Three rewrites failed `rewrite_over_budget` (2026-12-12 to 2026-12-14) because the 16,000 target was out of reach.
- The budget is 30,000 since 2026-12-14 (target and warn line 24,000; `BRIEF_CHAR_BUDGET`, one constant). L6 is under it, so its next round is a patch. Rewrites: PR #343, size table PR #348; a failed draft's sizes are on the draft and in the log (PR #345); look with `scripts/inspect-round-draft.ts`.
- The rewrite eval ran once (2026-12-14, `scripts/eval-round-rewrite.ts`, Nico runs it: it needs `op run`; command in its header, with the eval key from 1Password item `ibuild4you-anthropic-eval`): 33,488 characters came back validated at 20,801 for $0.29 in 73 seconds; decisions 95 to 98, queued 17 to 17, shipped items 125 to 14, features 33 to 3. The features and shipped items it folded are the fixture's near-identical padding, which the curation guide says to merge, so the run does not show that a rewrite keeps distinct features. No prompt change. The `ANTHROPIC_API_KEY` in the laptop's local env file is still dead (401).
- On the first real rewrite draft, open the Review page's closed sections (Decisions; Queued, features and shipped) and read what it drops before approving.
- Waiting (Nico, 2026-12-14): a second try for a rewrite that comes back over budget, until a brief nears 30,000. Dropped: trimming or archiving shipped batches.
- **The short round email** (PR #351, merged 2026-12-19): the email is at most 240 words and the Review page opens with the same block, the rest in closed sections; the curator writes one sentence (`removed_items`, stored as `removed_reasons`) for each risk or queued item the app lists as removed. Code: `lib/rounds/round-top.ts`. Preview check with mocked drafts, no `op`: `node scripts/e2e-round-page.mjs` (passed 2026-12-19). Not run: `scripts/e2e-round-draft.mjs` (Nico, `op run`). Watch: the next real email is under 240 words and each removed line is true (a wrong line is a prompt fix, `PREAMBLE_OUTRO`); "The welcome" section reads right without the language name. Left as is: no character cap on a reason; a many-word maker name could pass 240.
- Second real round (2026-12-20): the draft waiting since 12-17 was dismissed and redrafted (patch, $0.29), approved 6 minutes after its email: brief v80, conversation 39 started, no failure line. The email was about 165 words. Its one removed line was the reason alone ("Reworded with 12/16 build status."), again a reworded risk the matcher cannot follow. No note-risk heading. `welcome_posted: false` on an approve that starts a new conversation is expected: that line is logged against the answered conversation.
- **A removed line names its item** (PR #354, merged 2026-12-20): the item's first six words (`NAME_WORDS`), a colon, then the curator's reason, in the email and at the top of the Review page. Watch: the next real email's removed lines.
- **A shipped entry leaves off the end status note** (PR #355, merged 2026-12-20): the word-for-word rule put "(merged 12/14, not live)" into v80's `shipped`. One prompt sentence in the curation guide and the prep's rules, and `removedFromBrief` matches a queued item to a shipped one with or without one bracketed note at its end. Watch: the next round that ships a queued item with a status note drops the note and lists no removed queued item for it. For Nico: v80's shipped item "iPad sideways fit for Practice" still carries the note; cut it on the Brief tab or leave it to a round.
- **The note-risk warning** (PR #352, merged 2026-12-20): an open risk a folded note added that the brief to be saved does not hold is named before the press, in the paste preview (an amber line, no warning kind) and, for a drafted round (`asked_for.note_risks_missing`), under its own heading in the short email and at the top of the Review page. It warns and never refuses. Two prompt sentences: a shipped item keeps the queued item's words; a note's new risk goes in as written. Code: `noteRisksMissing` in `lib/brief/removed.ts`. Spec: `docs/superpowers/specs/2026-12-15-note-risks-reach-brief-design.md`. Both preview checks passed 2026-12-19 (`scripts/e2e-paste-removed.mjs` case 4, `scripts/e2e-round-page.mjs`). Watch: the first real round after a note with a half-settled risk has the remainder in the brief, or the line names it; a line on a risk that was only reworded means the prompt sentence is not holding (fix the prompt, not the check). Left as is: a risk a note re-raises and the patch drops shows under both headings; a settling note counts whatever its order. A pending draft made before the deploy has no list until it is redrafted.
- **Next to build:** nothing agreed. Candidates are in the Queue below.
- The paste preview's dropped-items lines pass on preview (`scripts/e2e-paste-removed.mjs`, 2026-12-19). The Review page's removed list is seen only from mocked drafts: look at the first real draft that removes something.
- Rulings (Nico): approval is his yes on scope, for good; a dismissed draft does not come back for the same input; a claimed send that died is mailed once more after 15 minutes, two mails at most; a draft whose store fails four times is lost (`round_draft_store_failed`), no second store; failure email on cron failures only.
- First real draft and first approve from the email's link (2026-12-16): a patch for $0.31 in 92 seconds, approved, brief v79, conversation 38 started, Danny's invitation sent, no failure line. Its three "dropped" risks were false alarms (two reworded, one closed by a build); a half-settled risk came through with its remainder as a new risk. Not confirmed: that conversation 38 opens with the welcome (the import logged `welcome_posted: false` against the answered conversation).
- Not seen yet: a real rewrite draft that succeeds (the eval's did).
- For Nico to settle on L6: Reading Intervals now shows the key name in bold, against the "No Key of ... label" decision; v79's Reading Intervals decision no longer mentions the tempo dial or "Same Phrase Again" (v78 has them).
- Two builder picks fell out of the brief at v74 and are not built (l6-music, 2026-12-12): a larger whole-song level, and larger answer letters at Small and Medium. Ruling (Nico, 2026-12-12): both go back as queued items. Check the rewritten brief's queued list holds both before importing.
- Preview checks `scripts/e2e-round-cron.mjs` and `scripts/e2e-round-draft.mjs` need `op run`, so Nico runs them. The curator fixture `lib/rounds/__tests__/fixtures/real-round.ts` is redacted; no real word goes back in.
- Deferred: the Loop-feedback tool for the reader.

**Watch.** Shipped, not yet seen in real use. What to look for; where to look if wrong.
- F4FC notes (PR #267; F4FC is Danny's, slug `l6-shapes-positions-game`): a half-answered risk is settled with its answer plus one new risk for the rest.
- Paste (PRs #268, #294): nothing refused for a non-matching drop text; `apply_import` logs `welcome_posted`, no `apply_import_failed`.
- Prep (PR #270): `Sessions so far:` is the real number or absent. 0 means the sessions endpoint returned an empty list.
- `try_it` (PR #275): the first real build report with one; the next welcome bases its test steps on it.
- Loop (#281, PRs #304, #312, #321, #323): an old-value or spam row in the inbox; the issue line only for apps with a repo; a second click lands on the same issue; a non-admin collaborator (Eric). Checks: `docs/superpowers/plans/2026-11-29-loop-issue-link.md`, "After merge".
- Stale paste (PR #280): the box says the brief moved; Import gives the "out of date" dialog.
- Notes (PRs #288, #338): headings "Email of …" and "Conversation and email of …"; pleasantries log `brief.note_empty` and write nothing (fix by prompt example, not a text match); `write_note_max_tokens` means the 8,000 cap is too low.
- Welcome and reminders (PR #292): one welcome on an import into an unanswered conversation; the strip says when the next reminder is due. Late maker replies: `useRealtimeMessages` first.
- Access (PR #294): slug lookup answers 404 to a non-member. A brief gone for a member: `removed_at` on their `project_members` row first.
- Slow refusals (PR #300): probably the mutation default `retry: 1`; only four hooks were changed.
- Invitation draft (PR #301): two sentences, names the maker's page, no time estimate. Rules: `lib/agent/outbound-rules.ts`; read drafts with `scripts/eval-prep-draft.ts`.
- Dashboard (PRs #302, #303, #308): if slow, time `/api/projects` first. Bump `PERSIST_BUSTER` in `lib/query/persist.ts` when the `Project` shape changes.
- Maker email counts as an answer (PRs #307, #316): the card flips to Your turn with "emailed", reminders pause; Bill's next import starts a new conversation.
- "Also signs in as" (PRs #310, #318): Bill signs in with Gmail and sees his brief; his AOL email is stored as his; no `[garm-dual-write] sync failed` on removing such a row. No Garm aliases from the People panel.
- Nico's two addresses (PRs #313, #314): a Garm alias, for him only. Gmail never goes back on a member row (409, and it counts in the reconcile's `missing_count`).
- One-press import (PRs #315, #344): start and "anyway" seen 2026-12-12. Not seen: "Import & remind NAME" (requester only). A stop after the save means the preview missed a warning (`splitImportWarnings`).
- L6 feedback through Sam (PRs #317, #320): a conversation that decides on a report closes it with Danny's words and does not raise it again; the first "N older open reports are not shown".
- Copy what's new (PR #339): a short block the comms agent accepts. After a one-tap approve, use the full prep.
- Answered conversation never reused (2026-12-08): the button reads "Import & start conversation N" once the maker has written or emailed. Rule: `lib/sessions/maker-replied.ts`.
- Conversation strip (PR #342): the latest number in view, sideways scroll; add an edge fade if the hint is too weak. Check: `scripts/e2e-conversation-strip.mjs` (Nico runs it).
- Project email (PR #269): an inline reply under one line of a maker email. `docs/runbooks.md`, "Project email".

**CI flakes.** A build failure with a `next/font` error in `app/layout.tsx` is a failed Google font fetch: rerun. A "Post-deploy auth e2e" failure at "Failed to install browsers" with a 403 from `packages.microsoft.com` is the runner's apt source, not sign-in (seen 2026-12-20): `gh run rerun <run-id> --failed`. If it keeps coming back, remove that apt source in the workflow before the Playwright install.

**SDD default** (since 2026-11-23): Opus plans and reviews, Sonnet implements, the session model briefs and gates, a headless preview pass after the last fix. Left for Nico's eye: the stored-email viewer and the file preview.

**Queue.**
- Relay efficiency (spec `docs/superpowers/specs/2026-11-15-relay-efficiency-design.md`): projects 1 to 5 done. Project 6 on ice (Nico, 2026-11-28; #217 stays closed) until a maker's test result is found missing or wrong in a note. prntd has no build status key; byside is archived.
- Home page: parked under "Later" in `docs/superpowers/plans/2026-11-09-home-page-mocks.md`.

## Gotchas and runbooks

**🔴 In a worktree, run BOTH `npm run build` AND `npm run type-check` before claiming clean.** Either alone is a false green: `type-check` validates route exports only through `.next/types`, absent in a fresh worktree (an `export const` in a `route.ts` passed three reviews this way); `build` skips test files (a badly typed test mock fails CI's `tsc`, PR #176).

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

<!-- SHARED-CONVENTIONS:BEGIN v=ca40cc916ccf — auto-managed, do not edit here; source: prompt-lab/workflow/claude-md-shared.md (edit + re-sync) -->
## Shared conventions

<!-- These are Nico's cross-repo output rules. They're materialized into each repo's
CLAUDE.md so every agent (local, cloud, headless) sees them as plain text. Source of
truth: prompt-lab/workflow/claude-md-shared.md — edit there and re-sync, never here. -->

Reasons and incidents: `prompt-lab/docs/shared-conventions-detail.md`.

- **Bare URLs.** Print the full `https://…` or `http://localhost:…` URL. Never a page name alone, never a markdown `[label](url)` link.

- **Number multiple questions** (1., 2., 3.). A single question needs no number. Ask no more than 3 to 5 at a time when they are complicated.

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
