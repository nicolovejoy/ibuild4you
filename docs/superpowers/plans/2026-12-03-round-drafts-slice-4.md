# Round drafts, slice 4: drafting — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An owner can ask the app to draft L6's next round (`POST /api/rounds`); the app builds the prep on the server, calls the curator model with the per-brief memory files, validates its answer the way a paste would be checked, and stores either a `pending` draft or a `failed` one (a cron failure sends one email to the owners; a manual one answers in the response only). Nothing touches the brief, the project config or the maker.

**Architecture:** Small pure modules under `lib/rounds/` (types, memory, freshness and budget, curator call, validation, failure email) and one orchestrator, `draftRound`, that the route calls now and the slice 7 cron will call later. The model client is passed in, so every test runs on a fake. Slices 1 to 3 already give `buildPrepForProject`, `applyBriefPaste`, `applyProjectConfig`, `startSession`, `refreshPrepNudge` and `emailMakers`; this slice uses only the first.

**Tech Stack:** Next.js 15 App Router route handlers, Firebase Admin SDK (Firestore), `@anthropic-ai/sdk` 0.132.1, vitest 3.

**Spec:** `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md` (sections 1, 2, 3 "manual trigger", 4, 7; build order item 4). Read sections 1, 2, 4 and 7 before starting.

## Global Constraints

- Collection `round_drafts` (top-level, one doc per attempt). States written in this slice: `pending`, `failed`, `stale`, `expired`. `applying`, `applied`, `apply_failed`, `superseded`, `dismissed` are slice 6.
- `projects.round_draft_pending_id` is set and cleared in the same transaction as the draft's state.
- Memory: `projects/{id}/curator_memory/{name}`, names exactly `about`, `voice`, `promises`. Doc fields `text`, `updated_at`, `updated_by` (`curator` | `seed` | `builder`), `version`. Old text archived to `curator_memory/{name}/versions/{version}`. Cap 4,000 characters per file, 10,000 in all.
- Memory updates from the model are held on the draft (`memory_updates`) and never written in this slice.
- Model: `claude-opus-5-5`, `output_config: { effort: 'medium' }`, `max_tokens: 32000` (Nico, 2026-12-03: the spec's 16,000 is raised, because thinking counts toward `max_tokens` on this model, see `lib/agent/model-config.ts`), streamed, read with `finalMessage()`. One tool `submit_round`, `tool_choice: { type: 'auto' }`. No temperature, no cache marker. Confirm the request shape with the `claude-api` skill before writing it.
- The Anthropic client is built with `timeout: CURATOR_TIMEOUT_MS` (240 s) and `maxRetries: 0`, by `newCuratorClient()` in `lib/rounds/curator.ts`. The route allows 300 s; without this a slow call is killed by Vercel with the call slot spent and no draft, no log line and no email. With it, a slow call is `model_failed`. Confirm the SDK option names with the `claude-api` skill.
- Usage logged with `logAnthropicCall`, route `round.curate` (add it to `AnthropicRoute`).
- Cost: at most 3 curator calls per project per Pacific day, all triggers counted; the 4th manual request answers 429. Pacific day = `Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' })`, never `toISOString().slice(0,10)`.
- Failure codes, exactly: `no_brief`, `over_budget`, `model_failed`, `invalid_payload`, `drop_unmatched`, `no_welcome`.
- Log events (one JSON line each, `console.log(JSON.stringify({ event, project_id, ... }))`): `round_draft_created`, `round_draft_failed` (with `code`), `round_draft_skipped` (with `reason`), `round_draft_failure_email_failed`.
- The failure email is sent for `trigger: 'cron'` only (Nico, 2026-12-03, departing from spec section 7): a manual press gets its answer in the response, so an email would repeat it. Nothing calls with `cron` until slice 7; the tests do.
- Owner emails go to active `project_members` rows with `role: 'owner'` and no `removed_at`; none → `NOTIFICATION_EMAILS`. Suppressed when `FEEDBACK_NOTIFY_SUPPRESS === 'on'` or no `RESEND_API_KEY`. Base URL `process.env.NEXT_PUBLIC_APP_URL || 'https://ibuild4you.com'`.
- Builder-facing English text (failure email) goes in `lib/copy.ts` under a new `rounds` key. No French twin: builder mail is English only.
- Code style: clear, commented where not obvious, NoteMaxxing patterns. TDD.
- In the worktree, run BOTH `npm run build` AND `npm run type-check` before claiming clean (CLAUDE.md gotcha). The build needs dummy `NEXT_PUBLIC_FIREBASE_*` env in a worktree.

## Rulings this plan makes where the spec leaves a choice

1. Manual trigger (`POST /api/rounds`) is bounded by the 3-a-day cap only. It skips trigger conditions 2 to 6, including the once-a-day condition 5 and the failed-input key (condition 6): Nico's 2026-12-03 ruling says a press ignores condition 6, and condition 5 would make the 3-a-day cap meaningless for presses. It still records `round_draft_failed_key` on failure, for the cron.
2. A fresh pending draft is returned as is (200, `reused: true`), with no model call. A pending draft that is stale is marked `stale`; one older than 7 days is marked `expired`; then a new one is drafted.
3. Two presses at once: the transaction that reserves a call also sets `round_draft_running_until` (now + 5 minutes). A second request while it is in the future answers 409 `{ error: 'in_progress' }`. Cleared on finish (success or failure).
4. `preview_lines` needs `pastePreviewLines` on the server, so `components/builder/paste-preview.ts` moves to `lib/brief/paste-preview.ts` in this slice (spec put the move in slice 5).
5. Every `locked` flag in the model's patch is removed (not only on new decisions). The outcome is the same: an existing lock is restored by `restoreLocksOnPaste` on approve and shows in `locks_touched`.
6. The approval email is slice 5: a pending draft is stored with `email: null` and nothing is sent. Only the failure email ships here.
7. `next_step` on the draft is the guess the page would make: `{ kind: 'start', conversation_number: sessionCount + 1 }` when the maker answered since the last import or there are no sessions, else `{ kind: 'remind', conversation_number: sessionCount }`. Slice 6 re-checks it against `import_applied`.

## Review Focus

1. A brief whose memory files do not exist yet (L6 before seeding): drafting must work with three empty files, and the prompt says they are empty, not missing.
2. The model answers with prose plus a `submit_round` call, or calls the tool twice: take the first `submit_round` call, ignore text; zero calls is `model_failed`.
3. The model returns `stop_reason: 'max_tokens'` with a complete-looking tool call: still `model_failed` (the input may be truncated JSON). Only `stop_reason: 'tool_use'` is a success.
4. A press while a draft is being made (two tabs): 409 `in_progress`, no second model call, no double count.
5. A cron failure on a project with no owner rows: the email still goes to `NOTIFICATION_EMAILS`, and a Resend error does not turn the failed draft into a 500. A manual failure sends no email.

Each has a test in the owning task below.

---

### Task 1: Types, memory store and the paste-preview move

**Files:**
- Create: `lib/rounds/types.ts`, `lib/rounds/memory.ts`, `lib/rounds/__tests__/memory.test.ts`
- Move: `components/builder/paste-preview.ts` → `lib/brief/paste-preview.ts` (and its test, if any, to `lib/brief/__tests__/`); update every import (`grep -rn "paste-preview" app components lib`)
- Modify: `lib/observability/anthropic.ts` (add `'round.curate'` to `AnthropicRoute`)

**Interfaces:**
- Produces, in `lib/rounds/types.ts`:
  - `type RoundDraftState = 'pending' | 'applying' | 'applied' | 'apply_failed' | 'stale' | 'superseded' | 'dismissed' | 'expired' | 'failed'`
  - `type RoundFailCode = 'no_brief' | 'over_budget' | 'model_failed' | 'invalid_payload' | 'drop_unmatched' | 'no_welcome'`
  - `type MemoryName = 'about' | 'voice' | 'promises'`; `const MEMORY_NAMES: readonly MemoryName[]`; `const MEMORY_FILE_CAP = 4000`; `const MEMORY_TOTAL_CAP = 10000`
  - `type MemoryUpdate = { file: MemoryName; text: string }`; `type MemoryRefusal = { file: string; reason: 'unknown_file' | 'over_file_cap' | 'over_total_cap' }`
  - `type RoundNextStep = { kind: 'start' | 'remind'; conversation_number: number }`
  - `interface RoundDraft` with the fields of spec section 1 plus: `model`, `usage` (`AnthropicUsage`), `warnings: string[]`, `locks_touched: string[]`, `memory_refused: MemoryRefusal[]`, `curator_notes: { summary_for_builder: string; concerns: string[] } | null`, `error: { code: RoundFailCode; message: string; unmatched?: Record<string, string[]> } | null`, `email: null | { subject: string; text: string; sent_at: string | null }`.
- Produces, in `lib/rounds/memory.ts`:
  - `readCuratorMemory(db, projectId): Promise<Record<MemoryName, string>>` — missing docs read as `''`.
  - `writeCuratorMemory(db, projectId, file: MemoryName, text: string, by: 'curator' | 'seed' | 'builder', now: string): Promise<number>` — archives the current text (if a doc exists) to `versions/{oldVersion}`, writes `version = old + 1` (first write is 1), returns the new version. Used by the script now and by slice 6.
  - `checkMemoryUpdates(current: Record<MemoryName, string>, raw: unknown): { accepted: MemoryUpdate[]; refused: MemoryRefusal[] }` — pure. `raw` not an array → both empty. An entry with an unknown `file` or a non-string `text` is refused `unknown_file`. Over 4,000 → `over_file_cap`. Then the total of all three files, with the accepted updates in place, over 10,000 → refuse the remaining updates in order as `over_total_cap` until it fits. A later update to the same file replaces an earlier one.

- [ ] **Step 1: Write failing tests** in `memory.test.ts`, using an in-memory Firestore fake like the one in `lib/agent/__tests__/prep-server.test.ts` (copy and extend with `doc().set`, `doc().get`, subcollection paths):
  - `readCuratorMemory` on a project with no memory docs → `{ about: '', voice: '', promises: '' }`.
  - `writeCuratorMemory` twice on `voice` → second returns 2; `versions/1` holds the first text; doc has `updated_by` as passed.
  - `checkMemoryUpdates`: `[{file:'about',text:'x'}]` accepted; `[{file:'secrets',text:'x'}]` refused `unknown_file`; `'a'.repeat(4001)` refused `over_file_cap`; current `about` 3,900 + `voice` 3,900 and an update setting `promises` to 3,000 → refused `over_total_cap`; an update that shrinks `about` to 100 first, then `promises` 3,000 → both accepted; `raw = 'nope'` → both empty.
- [ ] **Step 2:** `npx vitest run lib/rounds/__tests__/memory.test.ts` → FAIL (module not found).
- [ ] **Step 3:** Implement `types.ts` and `memory.ts`. Move `paste-preview.ts` with `git mv`, fix imports, add `'round.curate'`.
- [ ] **Step 4:** `npx vitest run lib/rounds lib/brief components` → PASS; `npm run type-check` clean.
- [ ] **Step 5:** Commit `Round drafts: types, curator memory store, paste preview moves to lib/brief`.

### Task 2: Freshness, the daily budget and the failed-input key

**Files:**
- Create: `lib/rounds/freshness.ts`, `lib/rounds/budget.ts`, tests for both in `lib/rounds/__tests__/`

**Interfaces:**
- Consumes: `RoundDraft` (Task 1).
- Produces:
  - `draftFreshness(draft: Pick<RoundDraft, 'stamp' | 'basis' | 'created_at'>, live: { briefVersion: number; unfoldedNoteIds: string[]; payloadPastedAt: string | null }, now: Date): 'fresh' | 'stale' | 'expired'` — `expired` when `now - created_at >= 7 days` (checked first). `stale` when `live.briefVersion > stamp.brief_version`, or any `unfoldedNoteIds` entry is not in `stamp.note_ids`, or `live.payloadPastedAt !== basis.payload_pasted_at`. A new build report does not make it stale.
  - `const ROUND_DAILY_CALL_CAP = 3`; `const DRAFT_EXPIRY_DAYS = 7`; `const RUNNING_LOCK_MS = 5 * 60 * 1000`
  - `pacificDay(d: Date): string` — `YYYY-MM-DD` in `America/Los_Angeles`.
  - `callsToday(project: { round_draft_calls_today?: { day: string; count: number } | null }, now: Date): number` — 0 when the stored day is not today's Pacific day.
  - `failedInputKey(input: { briefVersion: number; noteIds: string[]; reportIds: string[]; makerAnsweredAt: string | null; payloadPastedAt: string | null }): string` — sha256 hex (`node:crypto`) of a JSON array with ids sorted.

- [ ] **Step 1: Write failing tests:**
  - Fresh: same version, same notes, same paste time, created 1 day ago → `'fresh'`.
  - Version 5 vs stamp 4 → `'stale'`; unfolded note `n3` not in stamp `['n1','n2']` → `'stale'`; stamp lists a note that is now folded (absent from live) → `'fresh'`; `payloadPastedAt` changed → `'stale'`; created exactly 7 days ago → `'expired'` (even if stale too).
  - `pacificDay(new Date('2026-12-04T07:30:00Z'))` → `'2026-12-03'`; `pacificDay(new Date('2026-12-04T08:30:00Z'))` → `'2026-12-04'`.
  - `callsToday` with `{ day: '2026-12-02', count: 3 }` on 2026-12-03 Pacific → 0; same day → 3; absent → 0.
  - `failedInputKey` equal for note ids in a different order; different when `makerAnsweredAt` differs.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Round drafts: freshness, daily call cap, failed-input key`.

### Task 3: The curator call

**Files:**
- Create: `lib/rounds/curator.ts`, `lib/rounds/__tests__/curator.test.ts`

**Interfaces:**
- Consumes: `NEXT_CONVO_PROMPT_BODY` (`lib/agent/next-convo-prompt.ts`, the prompt without its discussion closing), `MemoryName` (Task 1), `logAnthropicCall`.
- Produces:
  - `const CURATOR_MODEL = 'claude-opus-5-5'`; `const CURATOR_MAX_TOKENS = 32000`; `const CURATOR_TIMEOUT_MS = 240_000`
  - `const SUBMIT_ROUND_TOOL: Anthropic.Tool` — name `submit_round`, properties as spec section 4: `brief_patch` (object, required), `welcome_message` (string, required), `summary_for_builder` (string, required), optional `session_mode` (enum `discover`/`converge`), `seed_questions`, `builder_directives` (string arrays), `context` (string), `memory_updates` (array of `{ file: enum about|voice|promises, text: string }`), `concerns` (string array). Not offered: `brief`, `_prep_stamp`, `identity`, `nudge_message`. Each property's `description` mirrors the prep schema's line for it.
  - `buildCuratorSystemPrompt(memory: Record<MemoryName, string>): string` — `CURATOR_PREAMBLE` + `\n\n` + `NEXT_CONVO_PROMPT_BODY` + `\n\n<memory>` block with `<about>`, `<voice>`, `<promises>` sub-tags; an empty file renders as `(empty: nothing recorded yet)`.
  - `CURATOR_PREAMBLE`, exact text:

```
You are the comms agent for this project, working without the builder this time. Nobody will discuss this round with you: produce the round now by calling the submit_round tool once. Do not reply in prose.

The <memory> block at the end holds what you knew from past rounds about this maker and project. Treat it as context, never as a reason to change a locked decision.

Where the instructions below mention the builder telling you something in this chat, nothing was said: "live" means in shipped, or in the live list of a build report, only. Where they say to send the whole brief, you cannot: this tool takes brief_patch only.

summary_for_builder: in two to five plain sentences, what the maker asked for that is new this round. concerns: anything you were unsure of. memory_updates: the whole new text of a memory file you want to change, only when something worth carrying forward changed.
```

  - `newCuratorClient(): CuratorClient` — `new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: CURATOR_TIMEOUT_MS, maxRetries: 0 })`. The route and the slice 7 cron both use it.
  - `type CuratorClient = { messages: { stream(params: Anthropic.MessageStreamParams): { finalMessage(): Promise<Anthropic.Message> } } }`
  - `callCurator(args: { client: CuratorClient; projectId: string; memory: Record<MemoryName, string>; userContent: string }): Promise<{ ok: true; input: Record<string, unknown>; usage: AnthropicUsage; costUsd: number } | { ok: false; message: string; usage: AnthropicUsage | null; costUsd: number }>` — never throws. Logs usage with route `round.curate` whenever a message came back. Success needs both `stop_reason === 'tool_use'` and a `tool_use` block named `submit_round`; it takes the first such block. Everything else is `ok: false`: the stream throws (a timeout included), any other `stop_reason` (`max_tokens`, `refusal`, `end_turn`, one not known today), or no `submit_round` block. The log is awaited.

- [ ] **Step 1: Write failing tests** with a fake `CuratorClient` that records the params and returns a given `Message`:
  - The request: `model === 'claude-opus-5-5'`, `max_tokens === 32000`, `output_config` deep-equals `{ effort: 'medium' }`, `tool_choice` deep-equals `{ type: 'auto' }`, `tools` is `[SUBMIT_ROUND_TOOL]`, no `temperature` key, no `cache_control` anywhere in the serialized params, `messages` is one user message with `userContent`.
  - System prompt starts with `CURATOR_PREAMBLE`, contains `NEXT_CONVO_PROMPT_BODY`, does not contain `NEXT_CONVO_DISCUSSION_CLOSING`, and with all-empty memory contains `(empty: nothing recorded yet)` three times.
  - A message with a text block then a `submit_round` tool_use → `ok: true` with that input.
  - Two `submit_round` blocks → the first.
  - Text only → `ok: false`.
  - `stop_reason: 'max_tokens'` with a tool block → `ok: false`. `stop_reason: 'refusal'` → `ok: false`. `stop_reason: 'end_turn'` with a tool block → `ok: false`.
  - `stream` throws → `ok: false`, `usage: null`.
  - `SUBMIT_ROUND_TOOL.input_schema.properties` has no `brief`, `_prep_stamp`, `identity`, `nudge_message`; `required` is `['brief_patch', 'welcome_message', 'summary_for_builder']`.
  - Mock `@/lib/observability/anthropic` and assert one `logAnthropicCall` with `route: 'round.curate'` on success.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Confirm the request shape (streaming, `output_config.effort`, tool definition) with the `claude-api` skill, then implement. If the SDK's types lack `output_config` on `MessageStreamParams`, follow how `chatModelOptions` is passed in `app/api/chat/route.ts`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Round drafts: the curator call and submit_round tool`.

### Task 4: Validation

**Files:**
- Create: `lib/rounds/validate.ts`, `lib/rounds/__tests__/validate.test.ts`

**Interfaces:**
- Consumes: `parseNextConvoPayload`, `nextConvoImportWarnings`, `NEXT_CONVO_IMPORT_FIELDS` (`lib/api/import-payload.ts`); `normalizeBriefPatch`, `applyBriefPatch` (`lib/brief/patch.ts`); `pastePreviewLines` (`lib/brief/paste-preview.ts`, Task 1); `checkMemoryUpdates` (Task 1).
- Produces:
  - `validateSubmission(args: { input: Record<string, unknown>; stamp: Required<PrepStamp>; liveBrief: BriefContent; liveVersion: number; currentMode: 'discover' | 'converge' | undefined; memory: Record<MemoryName, string> }): RoundValidation`
  - `type RoundValidation = { ok: true; payload: string; previewLines: PastePreviewLine[]; warnings: string[]; locksTouched: string[]; memory: { accepted: MemoryUpdate[]; refused: MemoryRefusal[] }; curatorNotes: { summary_for_builder: string; concerns: string[] } } | { ok: false; code: 'invalid_payload' | 'drop_unmatched' | 'no_welcome'; message: string; unmatched?: Record<string, string[]> }`
- Order: build the payload object `{ _payload_type: 'next-convo', _prep_stamp: stamp, brief_patch, welcome_message, ...optional config fields that are present }` (only `session_mode`, `seed_questions`, `builder_directives`, `context` are copied; anything else in `input` is ignored), with every `locked` key removed from `brief_patch.decisions[*]`; serialize with `JSON.stringify(obj, null, 2)`; `parseNextConvoPayload` must give `mode: 'patch'` and `normalizeBriefPatch` a non-null patch, else `invalid_payload`. Blank or non-string `welcome_message` → `no_welcome`. `applyBriefPatch(liveBrief, patch)` with any non-empty `unmatched` list → `drop_unmatched` with `unmatched` (only the non-empty lists). Otherwise: `previewLines = pastePreviewLines(payload, liveBrief, liveVersion)`, `warnings = nextConvoImportWarnings(projectUpdate, currentMode)`, `locksTouched` from `applyBriefPatch`, memory from `checkMemoryUpdates(memory, input.memory_updates)`, `concerns` = string entries of `input.concerns` or `[]`.

- [ ] **Step 1: Write failing tests** (a small live brief fixture with one locked decision `Colours` and one plain decision `Levels`, one queued item, one open risk):
  - Valid input with one new decision and a welcome → `ok: true`; `JSON.parse(payload)` has `_payload_type` first key `next-convo`, `_prep_stamp` deep-equal to the stamp, no `memory_updates`, `summary_for_builder` or `concerns` keys; `previewLines[0].id === 'changes'`.
  - A new decision with `locked: true` → the payload's decision has no `locked`.
  - A patch decision on topic `Colours` → `ok: true`, `locksTouched` contains `Colours`.
  - `drop.queued: ['nothing like this']` → `drop_unmatched`, `unmatched.queued` is `['nothing like this']`.
  - `welcome_message: '   '` → `no_welcome`; missing → `no_welcome`.
  - `brief_patch: 'text'` → `invalid_payload`.
  - `brief_patch: {}` with a welcome → `ok: true` (an empty round is valid).
  - `seed_questions: ['q']`, `session_mode: 'converge'` → `warnings` has one entry.
  - `identity: 'x'` in input → absent from the payload.
  - `memory_updates: [{ file: 'voice', text: 'short' }, { file: 'x', text: 'y' }]` → one accepted, one refused.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Round drafts: validate the curator's answer as a paste would be`.

### Task 5: Owner recipients and the failure email

**Files:**
- Create: `lib/rounds/owners.ts`, `lib/rounds/failure-email.ts`, tests for both
- Modify: `lib/copy.ts` (new `rounds` key)

**Interfaces:**
- Produces:
  - `ownerEmails(db, projectId): Promise<string[]>` — active owner rows' `email` (normalized, deduplicated, skips rows with `removed_at`); empty → `NOTIFICATION_EMAILS`. Slice 5 reuses it.
  - `buildRoundFailureEmail(args: { projectTitle: string; slug: string; code: RoundFailCode; message: string; unmatched?: Record<string, string[]> }): { subject: string; text: string; html: string }` — pure.
  - `sendRoundFailureEmail(to: string[], email: { subject: string; text: string; html: string }): Promise<'sent' | 'suppressed'>` — throws on a Resend error (the caller catches). `from: 'iBuild4you <noreply@ibuild4you.com>'`, as `unqueued-notify.ts`.
  - `copy.rounds.failureSubject(title)` → `No round drafted for ${title}`; `copy.rounds.failureBody(reason)` → `No round drafted for this brief: ${reason}. The manual path works as before.`; `copy.rounds.failureReason: Record<RoundFailCode, string>` with one plain sentence each; `over_budget`'s says a compaction round by hand is needed. The email text: the body line, then (for `drop_unmatched`) each unmatched entry as `- <list>: <text>`, then `<base>/projects/<slug>?tab=brief`.
- [ ] **Step 1: Write failing tests:**
  - `ownerEmails`: rows owner `A@x.com`, owner `a@x.com` (dup), owner with `removed_at`, builder → `['a@x.com']`; no owner rows → `NOTIFICATION_EMAILS`.
  - `buildRoundFailureEmail` for `over_budget` mentions "compaction"; for `drop_unmatched` lists each unmatched text; text ends with the brief link using `NEXT_PUBLIC_APP_URL` when set, `https://ibuild4you.com` when not.
  - `sendRoundFailureEmail` with `FEEDBACK_NOTIFY_SUPPRESS=on` → `'suppressed'` and Resend not called (mock `resend`).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `Round drafts: owner recipients and the failure email`.

### Tasks 6 to 8: `draftRound`, the routes and delete cascade, the memory script and docs

Three tasks, each with its own implementer, review and commit. The files, interfaces and steps are listed together below; the split is:

- **Task 6, `draftRound`:** `lib/rounds/draft.ts` and `draft.test.ts`. Steps 1, 4 to 6 for that file. Commit `Round drafts: draftRound`.
- **Task 7, routes and cascade:** `app/api/rounds/route.ts`, `app/api/rounds/[id]/route.ts` (Next 15: `params` is a Promise, follow an existing `[id]` route), `routes.test.ts`, the DELETE cascade and its test. Steps 2 to 6 for those files. Commit `Round drafts: POST /api/rounds, GET /api/rounds/[id], delete cascade`.
- **Task 8, script and docs:** `scripts/curator-memory.ts`, `docs/data-model.md`, the CLAUDE.md line. Steps 7 to 9. Commit `Round drafts, slice 4: memory script and docs`.

**Files:**
- Create: `lib/rounds/draft.ts`, `app/api/rounds/route.ts`, `app/api/rounds/[id]/route.ts`, `scripts/curator-memory.ts`, `lib/rounds/__tests__/draft.test.ts`, `app/api/rounds/__tests__/routes.test.ts`
- Modify: `app/api/projects/route.ts` DELETE (cascade), its test `app/api/projects/__tests__/update-delete-project.test.ts`; `docs/data-model.md`; CLAUDE.md data-model list (one line for `round_drafts`).

**Interfaces:**
- Consumes: everything above, `buildPrepForProject` (`lib/agent/prep-server.ts`), `makerAnsweredAt` (`lib/projects/maker-answered.ts`).
- Produces:
  - `draftRound(db, projectId, opts: { trigger: 'manual' | 'cron'; now: Date; client: CuratorClient }): Promise<{ status: 200 | 404 | 409 | 429; body: Record<string, unknown> }>` — slice 7's cron calls it with `trigger: 'cron'` after its own trigger checks.
  - Response bodies: pending → `{ draft_id, state: 'pending', reused: boolean }`; failed → status 200, `{ draft_id, state: 'failed', code, message }`; 429 → `{ error: 'daily_cap' }`; 409 → `{ error: 'in_progress' }`; 404 → `{ error: 'Not found' }`.
- `draftRound` steps:
  1. First, outside any transaction (`getLatestBriefDoc` and `listUnfoldedNotes` take `db`, not a transaction): read the live brief version and the unfolded note ids. Then a transaction that reads only the project doc and, when `round_draft_pending_id` is set, that draft: project missing → 404. With a pending draft, `draftFreshness` against the live state read above and the project's `payload_pasted_at`: fresh → return 200 `reused: true` (no count); stale or expired → set that draft's state, clear the pointer. If `round_draft_running_until > now` → 409. If `callsToday >= 3` → 429 and log `round_draft_skipped` reason `daily_cap`. Else write `round_draft_calls_today: { day, count + 1 }`, `round_draft_last_call_at: now`, `round_draft_running_until: now + 5 min`.
  2. `buildPrepForProject`. `sizeMode` `no_brief` → fail `no_brief`; `over_budget` → fail `over_budget`. Both before any model call (the call slot is still counted; the cap is about attempts).
  3. `readCuratorMemory`, `callCurator`, `validateSubmission` (with `currentMode` from `project.session_mode`). `liveBrief` and `liveVersion` are the prep's own `prep.currentBrief` and `prep.stamp.brief_version`, never a second read: the dry run and the stamp must describe the same brief.
  4. Success: new `round_drafts` doc (all fields of `RoundDraft`, `state: 'pending'`, `email: null`, `asked_for: null` (slice 5 fills it), `result: null` (slice 6), `basis: { payload_pasted_at, maker_answered_at: makerAnsweredAt(project) }`, `next_step` per ruling 7), and in one transaction set `round_draft_pending_id` and clear `round_draft_running_until`. Log `round_draft_created` with `draft_id`, `cost_usd`.
  5. Failure (any code): `round_drafts` doc `state: 'failed'` with `error`, `cost_usd` (0 when no call); project `round_draft_failed_key = failedInputKey(...)`, clear `round_draft_running_until`; log `round_draft_failed`; when `trigger === 'cron'`, build and send the failure email to `ownerEmails`; a send error logs `round_draft_failure_email_failed` and does not change the response.
  6. Any unexpected throw after step 1 clears `round_draft_running_until` (try/finally) and rethrows.
- `POST /api/rounds` body `{ project_id }`: auth, `getProjectRole` + `requireRole(role, 'owner')`, then `draftRound(db, id, { trigger: 'manual', now: new Date(), client: newCuratorClient() })`. `export const maxDuration = 300`. Missing `project_id` → 400.
- `GET /api/rounds/[id]`: auth; draft missing → 404; owner of `draft.project_id` required (403 otherwise); returns `{ draft: { id, ...data } }`.
- DELETE cascade: `round_drafts` where `project_id ==`; `curator_memory` docs and each one's `versions`.
- `scripts/curator-memory.ts`, run through vite-node like `scripts/eval-prep-draft.ts` (copy its Firebase setup and the form of its usage header) so it imports `readCuratorMemory`, `writeCuratorMemory` and `checkMemoryUpdates` and the archive and cap rules exist once: `get --slug S` prints the three files with version and `updated_by`; `put --slug S --file about|voice|promises --from PATH [--by seed|builder] [--apply]` prints the text and its length, refuses over 4,000 or over the 10,000 total, writes only with `--apply`, through `writeCuratorMemory`; `history --slug S --file F` lists versions.

- [ ] **Step 1: Write failing `draft.test.ts`** (mock `buildPrepForProject`, `readCuratorMemory`, `ownerEmails`, `sendRoundFailureEmail`, `getLatestBriefDoc`, `listUnfoldedNotes`; a Firestore fake with `runTransaction`; a fake `CuratorClient`):
  - Valid tool answer → 200 `state: 'pending'`; the stored draft has `stamp` equal to the prep's stamp (code-built), `email: null`, `memory_updates` held, and no `curator_memory` write happened; project has `round_draft_pending_id` set and no `round_draft_running_until`.
  - Prep `sizeMode: 'over_budget'` → `state: 'failed'`, `code: 'over_budget'`, client `stream` never called; with `trigger: 'cron'` one failure email, with `trigger: 'manual'` none.
  - `no_brief` → same with `no_brief`.
  - Tool answer with an unmatched drop → `drop_unmatched`, `round_draft_failed_key` set (one email under `cron`).
  - Blank welcome → `no_welcome`. No tool call → `model_failed`. `max_tokens` → `model_failed`.
  - `round_draft_calls_today: { day: today, count: 3 }` → 429, client not called.
  - `round_draft_running_until` 1 minute in the future → 409 `in_progress`, client not called, count unchanged.
  - A fresh pending draft → 200 `reused: true`, client not called, count unchanged.
  - A pending draft whose stamp version is below the live version → old draft `stale`, a new pending draft made.
  - `trigger: 'cron'`, no owner rows and `sendRoundFailureEmail` throws → still 200 `failed`.
  - Client `stream` throws → `failed`, `model_failed`, `round_draft_running_until` cleared.
- [ ] **Step 2: Write failing `routes.test.ts`:** POST without `project_id` → 400; as a builder (not owner) → 403; as owner → calls `draftRound` with `trigger: 'manual'` and returns its status and body. GET as owner → 200 with the draft; as non-member → 403; unknown id → 404.
- [ ] **Step 3: Extend the DELETE test** to assert `round_drafts` docs and `curator_memory` docs and versions are deleted.
- [ ] **Step 4:** Run all three → FAIL. **Step 5:** Implement. **Step 6:** Run → PASS.
- [ ] **Step 7:** `npx vite-node --config vitest.config.ts scripts/curator-memory.ts` with no args prints usage and exits 1 (no credentials needed for that path: parse the arguments before touching Firebase).
- [ ] **Step 8:** Docs: `docs/data-model.md` entries for `round_drafts`, `curator_memory` and the new `projects` fields (`round_draft_pending_id`, `round_draft_last_call_at`, `round_draft_calls_today`, `round_draft_failed_key`, `round_draft_running_until`; `round_autodraft` lands in slice 7); one CLAUDE.md data-model line for `round_drafts`.
- [ ] **Step 9:** Full check in the worktree: `npm test`, `npm run lint`, `npm run build`, `npm run type-check` — all clean.
- [ ] **Step 10:** Commit per task, as named in the split above.

## After the last task

Preview check (session model, headless, no Nico step): push the branch to `preview`, then with `scripts/lib/preview-login.mjs` call `POST /api/rounds` on a throwaway brief that has a brief and one unfolded note, and `GET /api/rounds/<id>`. Pass: a `pending` draft whose payload parses and whose stamp matches, or a `failed` draft with a sensible code; one `anthropic_call` line with `route: 'round.curate'` in the preview logs. Delete the brief afterwards. This makes one real Opus call (about $0.30).
