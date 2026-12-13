# Next session: make a rewrite round land (proposal)

Written 2026-12-13 at the end of a session, for the next one. A proposal, not
an implementation plan: each track below still gets its own spec or plan
before code. Nico's instruction: SDD with Fable sub-agents (`model: fable`
for planners, implementers and reviewers), and a large workload.

## What happened

- L6's brief was 22,638 characters, over the 20,000 budget. Danny answered
  conversation 35 in two sittings on 2026-12-12 Pacific (17 turns, then 9),
  with a note after each.
- The 14:00 UTC daily check on 2026-12-13 drafted the first whole rewrite on
  its own. It failed with `rewrite_over_budget` after one curator call
  (136.6 seconds, 24,002 input and 16,888 output tokens, $0.43).
- The comms agent then rewrote the brief by hand, to an estimated 19,000.
- The comms agent counted about 25 decisions in one session. At that pace
  L6 is over budget every round, so every round is a rewrite: the costliest
  kind, the only kind that can lose content, and so far the kind that fails.

## What the code says (read 2026-12-13, not yet changed)

- `validateRewrite` (`lib/rounds/validate.ts`) fails any rewrite over
  `BRIEF_CHAR_BUDGET` (20,000). The curator is told to aim for
  `BRIEF_WARN_CHARS` (16,000) in `PREAMBLE_REWRITE_SENTENCE`
  (`lib/rounds/curator.ts`).
- The size the rewrite reached is only in the failed draft's `error.message`
  in Firestore. `round_draft_failed` logs `code` and `cost_usd`, no sizes.
- The curator gets one try. Nothing tells it how far over it landed, and
  nothing tells it which list holds the bulk.
- `recordFailure` (`lib/rounds/draft.ts`) stores `round_draft_failed_key`, so
  the cron does not draft again for the same input. A manual press still can.
- The failure email is sent on a cron failure (`sendFailureEmail`). There is
  no log line for a send that worked, only `round_draft_failure_email_failed`
  for one that threw. None was logged on 2026-12-13, so the mail most likely
  went. `emailed` in `round_cron_done` counts approval emails only.
- One curator call took 137 seconds. The route is killed at 300
  (`maxDuration`) and the call times out at 240 (`CURATOR_TIMEOUT_MS`), so two
  calls do not fit in one cron run.
- The import preview already names the decisions a whole-brief paste removes
  (`lib/copy.ts`, "Whole rewrite: removes N decisions"). Not checked: whether
  it names removed queued items and unsettled open risks.

## Decisions for Nico before work starts

1. The budget. Keep 20,000, raise it, or take old shipped batches out of the
   budgeted brief. Recommendation: wait for the numbers from track 1, then
   move shipped batches older than the last few into an archive beside the
   brief if shipped is a large share. Shipped is the one list that only grows.
2. A second try. Recommendation: an over-budget rewrite is retried once, on
   the next run or the next press, with the measured size fed back. Two
   attempts at most for one input, about $0.90.
3. A code-side trim. Recommendation: when a rewrite is over by a small margin,
   the code drops the oldest shipped batches until it fits and lists them in
   the rewrite summary. No other list is ever trimmed by code.

## Tracks

Tracks 2, 5, 6 and 7 are independent and can run in parallel worktrees from
the start. Track 3 waits for track 1's numbers and decisions 2 and 3. Track 4
waits for decision 1.

### 1. See what the failed rewrite did (first; Nico runs one command)

A read-only script, `scripts/inspect-round-draft.mjs`, that prints for a
project's latest drafts: state, trigger, error code and message (the size is
in it), usage, cost, the stamp's counts, and for the live brief the size of
each list in characters, with shipped by batch date. Names and numbers only,
no brief words. It runs through `op run` with the read-only key and writes to
a git-ignored file under `.superpowers/`.

Done when: the session knows how far over the rewrite landed and which lists
hold the bulk.

### 2. Make a failed draft legible

- `round_draft_failed` carries `mode`, and for a rewrite `size_before`,
  `size_after` and `budget`.
- The failed draft document stores the same numbers in a field, not only in a
  sentence.
- The failure email for `rewrite_over_budget` gives both sizes and the budget.
- A log line for a failure email that was sent
  (`round_draft_failure_email_sent`), and a `failure_emailed` count in
  `round_cron_done`.

Done when: one grep of the production log answers "how far over" and "was I
told".

### 3. Make the rewrite land

- The prep's `<current_brief>` block, when over budget, gives a size table:
  characters per list, shipped by batch, and the number of characters to cut
  to reach 16,000.
- The second try from decision 2: the retry prompt states the size the first
  attempt reached and the per-list sizes of that attempt.
- The code-side trim from decision 3.
- An eval, `scripts/eval-round-rewrite.ts`, in the manner of
  `scripts/eval-prep-draft.ts`: it runs the curator in rewrite mode on the
  redacted fixture, grown to over budget with redacted notes, and reports the
  size reached on each run. Nico runs it (it needs `op run`), three runs
  before the change and three after, about $0.45 a run.

Done when: the eval lands under 20,000 on every run after the change, and a
preview run of `scripts/e2e-round-rewrite.mjs` passes.

### 4. Stop the brief growing without bound (after decision 1)

If shipped is the bulk: batches older than the newest few move to an archive
subcollection beside the brief, out of the budgeted size and out of the chat
prompt, still shown on the Brief tab and still served by the brief reader.
Needs a spec: `docs/data-model.md`, the reader (`scripts/mcp-briefs.mjs`), the
prep, the curation guide and `PERSIST_BUSTER` are all touched.

### 5. Nothing leaves a brief unseen

The two builder picks fell out at v74 when the app's first draft dropped an
open risk. Check, then close the gaps:

- A whole-brief paste: the preview names removed queued items and removed
  unsettled open risks, as it does decisions.
- A patch draft: the approval email and the Review page name every open risk
  and queued item the patch drops.

Done when: a test for each path shows the dropped item named before the press.

### 6. Read what a maker said

`scripts/read-conversation.mjs --project <slug> --conversation <n>`: read-only,
through `op run`, writes the conversation and its notes to a git-ignored file
the session reads. On 2026-12-13 the session could see from the logs that
Danny had written, and not what.

### 7. Housekeeping

- The Watch list in `CLAUDE.md`: remove what has now been seen.
- `docs/runbooks.md`, "Round drafts: a rewrite round": the failed-key rule (the
  cron does not retry the same input) and whatever tracks 2 and 3 change.

## Still open from 2026-12-13

- Whether the hand-rewritten brief was imported, and at what size.
- Whether it covered Danny's second sitting and holds the two builder picks
  as queued items.
