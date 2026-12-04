# Danny's L6 loop without Nico

Status: reviewed with Nico 2026-12-03, rulings below. Not started. Piece 2 is the work; piece 1 is deferred. Next: one real round by hand, then a detailed design of piece 2.

## Goal

Nico wants to be out of the loop for Danny (L6, brief slug `l6-shapes-positions-game`, build repo `nicolovejoy/l6-music`). Danny's feedback should reach the L6 build agent, and its build reports should reach Danny, with no manual step by Nico.

## Where Nico sits today

1. Danny to Sam: no Nico step. Open Loop reports for `l6-music` go into Sam's prompt (PR #317); the note writer closes the ones Danny decides on (PR #320).
2. L6 agent to ibuild4you: no Nico step. It posts build reports with `post_build_status` and reads the brief, notes and transcripts through the brief reader (`scripts/brief-reader.mjs` launching `scripts/mcp-briefs.mjs`).
3. The next round: Nico's step. He copies the next-conversation prep to the comms agent, pastes its payload into the Brief tab, and presses Import (now one press with starting the conversation or reminding Danny, PR #315). This is how a build report reaches Danny and how his next conversation opens.
4. Loop to the L6 agent: no direct path. The reader's tools are `list_briefs`, `get_brief`, `get_conversation`, `get_artifacts`, `post_build_status`; none reads Loop feedback (checked 2026-12-03). The agent sees feedback only after Sam turns it into a note.

Other routes considered for item 4 and not chosen as the default: converting each report to a GitHub issue (works today, but is a Nico step per report), and the per-app read endpoint `GET /api/feedback/read` (exists, unused by l6-music, needs a minted read key in l6-music's environment).

## Rulings (Nico, 2026-12-03)

1. Nico says yes to scope. What Danny decides is not built until Nico approves it. So the approval step stays for good; it is not dropped after a few clean rounds.
2. The comms agent is usually one long conversation with memory. The automated curator may keep a folder of files in its place.
3. First version: the app drafts the round and Nico approves with one tap. Not zero touch.

## Piece 1: the L6 agent reads Loop reports (deferred)

Deferred: it takes no step away from Nico (item 4 above has none), and it opens a way around Sam, which l6-music and Nico settled against on 2026-11-29. If it is built later: a read-only `get_feedback` tool in `scripts/mcp-briefs.mjs` on the reader's existing Firestore key, returning what `GET /api/feedback/read` returns and never a sender email, with the rule that a report is context and only an approved brief item is an instruction. Still to check then: how a brief is linked to its Loop app.

## Piece 2: the app drafts the round, Nico approves with one tap

Shape, for L6 only, behind a per-brief switch:

1. Trigger. A daily check (and not per build report): run when Danny has answered since the last import and there is something new (an unfolded note or a build report since the last import). At most one draft a day. Never while a draft waits for approval.
2. Draft. Build the prep as "Copy next-convo prep" does, and have a model produce the payload (`brief_patch`, welcome, config) in the comms agent's place. Store it as a pending draft; write nothing to the brief.
3. Memory. The curator reads a small set of per-brief files each round (standing knowledge of Danny and the project, how he likes to be written to, what was promised) and may rewrite them, under a size cap. Seed them once by asking the current comms conversation to write down what it carries. Where the files live (Firestore or S3) is a design choice; the app must reach them from a cron.
4. Approval email to Nico. It shows: what Danny asked for that is new (new decisions, new queued items), the welcome Danny will get, the line the Brief tab shows under the paste box (what changes, which locks stay), and two links: Approve, and Open in the Brief tab to edit. Approve is a signed one-use link, like Make GitHub issue.
5. Approve applies the draft through the same import code (`restoreLocksOnPaste`, provenance stamped by code) and the one-press next step (start the conversation or remind Danny). A draft made stale by a newer note or brief version is rebuilt, not applied.
6. Scope gate for the build side. A handoff note to l6-music: build only what the brief holds (`queued` and decisions), never from a note not yet folded in. Approval of the round is Nico's yes.
7. Stops. A refused drop, a failed validation, a brief over budget (which needs a whole rewrite), or a model failure: no draft is applied, Nico gets one email saying why, and the manual path still works. A cost stop like the note writer's.

Before building: one real round by hand, to see the first real `brief_patch` and a real one-press import work (both on the watch list, neither seen).

Open for the design: where the memory files live; the model for the curator; whether the approval email goes through the existing notify cron.

## Superseded request

A relay request of 2026-12-03 asked for a "Copy what's new" button or a "New since last prep" summary on the prep, because copying the whole 23k+ prep to relay one report is wasteful. If piece 2 ships for L6, nobody copies the L6 prep and the request matters only for other briefs. Session proposal if it is still wanted: one button that copies a short block of each note and build report added since the last import (by the paste stamp), with its id, the items it marks live, merged or proposed, and its questions. The full prep stays as is.
