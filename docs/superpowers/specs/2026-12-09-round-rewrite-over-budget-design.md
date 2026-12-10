# The curator rewrites an over-budget brief

Date: 2026-12-09. Status: approved by Nico 2026-12-09, with every recommendation under "Rulings asked of Nico" accepted. It reverses one line of `2026-12-03-round-draft-approve-design.md`, "What is not in scope": "Whole-brief rewrites and compactions by the curator."

## Why now

The daily round draft is switched on for L6 since 2026-12-08. The curator put brief v74 near 19,800 of the 20,000 budget. Once a brief is over the budget, `draftRound` stops before any model call with `over_budget` (`lib/rounds/draft.ts`), mails "a compaction round by hand is needed", and the loop is back on Nico: full prep, comms conversation, paste. A patch cannot get out of this by itself: it cannot merge or remove `shipped` batches or clear a text field, and at "close" the curator is only told to drop before it adds.

## What exists (checked in the code on 2026-12-09)

- `prepSizeMode` (`lib/agent/next-convo-prompt.ts`) gives `over_budget` above 20,000 characters, and the prep's mode line then reads "Over budget: this round, send the whole "brief", rewritten and trimmed to fit." The prompt body and the curation guide already hold the rules for a whole rewrite.
- `CURATOR_PREAMBLE` (`lib/rounds/curator.ts`) cancels that: "this tool takes brief_patch only". `SUBMIT_ROUND_TOOL` offers no `brief`.
- `parseNextConvoPayload` already reads a payload with a whole `brief` as mode `multi`. `applyBriefPaste` already takes `content` with a stamp: it restores every lock from the live brief (`restoreLocksOnPaste`), stamps provenance by topic, carries risk owners and folds the stamped notes and reports. The Brief tab's by-hand paste uses this path.
- `validateSubmission` (`lib/rounds/validate.ts`) and `approveRound` (`lib/rounds/approve.ts`, `readAndParse`) both refuse any mode but `patch`.
- `deriveAskedFor` (`lib/rounds/asked-for.ts`) compares the live brief with the patched one by exact text. Only its first line knows about a patch.
- `mergeLockedDecisions` keeps a new decision that arrives with `locked: true`, and `normalizeWholeBrief` keeps provenance fields a payload carries. Both are right for a builder's paste and wrong for a model's answer.

## Design

1. **Mode.** `draftRound` picks `rewrite` when `prep.sizeMode === 'over_budget'`, else `patch`. Nothing else triggers a rewrite. The `over_budget` failure is no longer produced; the code stays in the type for stored drafts.
2. **The call.** Same model, effort, `max_tokens`, timeout and tool name. In rewrite mode the tool has `brief` (the nine fields) where `brief_patch` was, and the preamble's "you cannot" sentence is replaced by the rewrite instruction: fold the notes in, trim to at most 16,000 characters (`BRIEF_WARN_CHARS`, so the following rounds have room), never drop a decision in force, an unsettled risk or an unshipped queued item, keep topics exactly, copy locks. Patch mode is unchanged byte for byte.
3. **The check.** Code removes `locked`, the two contest fields and the four provenance fields from every decision in the model's brief, then runs a dry run of the whole-brief paste against the prep's brief: normalize, restore locks, carry risk owners. The stored payload carries that dry-run brief, not the model's raw one, so the email, the Brief tab's edit link and the approve all see the brief that will be saved. Failures: `invalid_payload` (not a usable whole brief), `no_welcome`, and the new `rewrite_over_budget` when the dry-run brief is still above 20,000.
4. **What the owner sees.** The draft stores `rewrite`: size before and after, entry counts before and after (decisions, features, open risks, queued, shipped items), and the locked topics the model left out or reworded (kept as they were). The approval email says in its subject and first line that the whole brief is replaced, gives the sizes and counts, then the same change lists as a patch round under the heading "What the rewrite changes", with a note that a reworded entry shows as one dropped and one new. One list is added, "Shipped items removed". Shipped items are compared by text across all batches, so an item that only moved to a merged batch is not listed.
5. **Approve.** `approveRound` accepts a `multi` payload and passes its brief as `content` with the draft's stamp. Everything after the save is as today.

## Rulings asked of Nico

1. The rewrite and the round are one draft and one approve, as the by-hand compaction round is today. The other option is a separate approval for the rewrite alone, with no conversation started: two taps and, with one automatic call a day, two days. Recommendation: one.
2. The curator aims at 16,000 characters and code accepts up to 20,000. Recommendation: as written.
3. A rewrite that drops unlocked decisions is shown (the "Decisions dropped" list and the counts), not refused: a superseded decision is a fair thing to drop. Recommendation: show.
4. No way to ask for a rewrite while the brief is under budget. Recommendation: leave it out until wanted.

## Not in scope

- A rewrite on demand under budget, and a rewrite of a brief with no content (`no_brief` still fails).
- Any change to the by-hand prep, the Brief tab or the cron conditions.
- A side-by-side view of the old and new brief on the `/rounds/[id]` page. Brief History already holds every version.

## Verification

Unit tests per task in the plan. Then a preview check, `scripts/e2e-round-rewrite.mjs`, one curator call: a throwaway brief above 20,000 characters with one locked decision, one maker message and note, `POST /api/rounds`, expect a pending draft whose payload carries `brief`, `rewrite.size_after` at or under 20,000 and the lock word for word; approve through the page; the live brief is one version up, at or under 20,000, lock intact, note folded, conversation 2 started. On production: the first L6 draft after the brief passes 20,000 is a rewrite round, not a failure email.

Not checked: whether a 20,000-character rewrite at `effort: 'medium'` finishes inside the 240-second deadline. The preview check's `round.curate` duration is the first reading.
