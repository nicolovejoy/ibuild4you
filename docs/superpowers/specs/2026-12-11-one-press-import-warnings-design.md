# One-press import: warnings show before the press

Date: 2026-12-11. Ruled by Nico the same day: build this version, and the stale-paste dialog stays a hard stop.

## The problem

The Brief tab's Import button also runs the next step ("Import & start conversation N", "Import & remind NAME"). After the brief is saved, any warning stops the flow at "Brief updated. Read the note above, then continue." and the next step waits for a second press (`components/builder/BuilderProjectView.tsx`, `handleImportJson`, the `warnings.length > 0` branch).

Seen on production on 2026-12-11: an L6 import saved the brief, stopped on a warning, and the builder left for the dashboard believing conversation 34 had started. No conversation was created and the maker was not emailed. The same happened on 2026-12-04. L6 is over its size budget, so every L6 paste warns and the one press never works for it. An unstamped payload also always warns.

The stop comes too late to be useful: the brief is already saved, so the warning cannot change the paste. It only delays the next step.

## The change

Every warning the import can raise is shown under the paste box before the press. The press is then the builder's yes, and the flow runs through: save, config, next step, hand-over. The flow stops after the save only when the server reports a warning the preview did not show.

### 1. The preview shows all four warnings

`pastePreviewLines` (`lib/brief/paste-preview.ts`) already shows, before the press: the patch summary, drops that match nothing, locks the patch touches, a whole rewrite that removes decisions, and "not evaluated" for a patch written against an older brief. It gains three lines, each with `warn: true`:

- `size`: the brief as it will be after this paste is at or over the warn share of the budget. For a patch, measure the merged brief `applyBriefPatch` produces; for a whole brief, measure the pasted brief. Use `briefSizeChars` and the thresholds in `lib/agent/brief-size.ts` (`BRIEF_WARN_CHARS`, `BRIEF_CHAR_BUDGET`). New copy, worded as a forecast, with the size and whether it is near or over.
- `ignored-fields`: what `nextConvoImportWarnings` (`lib/api/import-payload.ts`) returns for the payload's project fields and the brief's current session mode. One line per warning. The preview needs the project's `session_mode`, passed in by `FerryDesk`; while the project is not loaded, the line is left out (as the import does today).
- `unstamped`: the payload has no prep stamp, so no notes fold. New copy worded as a forecast ("will not fold"); the existing `pasteNotFromPrep` is past tense and stays for the hand-over.

The function stays pure and still returns `[]` on any failure.

`pastePreviewLines` also returns, or a sibling function returns, the set of warning kinds it showed, so the import can compare. Kinds: `size-near`, `size-over`, `locks` (with the topics), `ignored-fields`, `unstamped`.

### 2. The button says when warnings show

When any preview line has `warn: true`, the primary Import button uses a warning style (amber) and its label gains "anyway": "Import & start conversation 34 anyway", "Import & remind Mara anyway", "Import anyway". New copy keys in `lib/copy.ts` next to `importAndStart` and `importAndRemind`. The secondary "Import without starting" and "Import without emailing" buttons are unchanged.

### 3. After the save: stop only on a surprise

After the brief save and the config PATCH, the import builds its warnings as today, then splits them:

- predicted: the preview showed this kind at the press;
- unpredicted: it did not.

Rules per kind:

- Size: `PUT /api/briefs` gains `size_chars` in its answer (`lib/brief/apply-paste.ts`, next to `size_warning`), the size of the brief as saved. The client derives the level (none, near, over) with the same thresholds. Unpredicted when the server's level is higher than the preview's. The comparison is by level, never by text: the saved brief can differ from the preview's by a few characters (locks restored, risk owners carried).
- Locks: unpredicted when `locks_kept` holds a topic the preview's lock line did not name.
- Ignored fields and unstamped: computed from the payload alone on both sides, so always predicted when the project was loaded at the press. If the project was not loaded then, they are unpredicted.
- No preview at all (the preview returned no lines, or "not evaluated"): every warning is unpredicted.

With no unpredicted warning, `runFollowUp` runs as if there were no warnings. With one or more, the flow stops as today, showing all warnings (predicted ones too), the stay hint and the continue button.

The kinds shown at the press are captured when the press happens, not read again after the save: the paste box is cleared on success and the live brief has changed by then.

### 4. The hand-over repeats what was passed

`ImportedPayload` gains `passedWarnings: string[]`: the past-tense text of each predicted warning. The Conversations hand-over shows them under the line that says what was started or who was reminded, in warning style. A plain import (no follow-up) with only predicted warnings also hands over to Conversations with them, in place of the stay hint.

The Brief tab's standing size line (`sizeNotice`) is unchanged.

## Not changed

- The stale-paste dialog (409 `stale_prep`, "out of date") stays a hard stop with its own Save anyway (Nico, 2026-12-11).
- A refused paste (`patch_drop_unmatched`, no brief for a patch, validation errors) stays an error.
- `followUpMatchesImport`: the next step still runs only when the server's `import_applied` agrees with the button.
- One-tap approve of an app draft (`lib/rounds/approve.ts`) runs on the server and has no stop on warnings. Confirm that in the code during the build; change nothing there.
- The retry path of a paste whose brief already saved (`savedBriefRef`) keeps `size_chars` with the other saved fields.

## Tests

Unit (vitest, written first):

- `lib/brief/__tests__/paste-preview`: each new line appears and is absent when it should be; size for a patch is measured on the merged brief; near and over; ignored fields for both modes and with the mode unknown; unstamped for patch and whole brief; the returned kinds.
- A pure function for the split (suggested home `lib/builder/import-warnings.ts`): predicted and unpredicted for each kind, size by level, locks by topic, no preview.
- `lib/brief/__tests__/apply-paste`: the answer carries `size_chars`.
- Copy: the "anyway" labels and the forecast lines.

Fixtures hold no word of a real brief.

Preview (headless, Edge), by extending `scripts/e2e-import-one-press.mjs` or a sibling script:

1. A test brief over 20,000 characters and a stamped patch: the size line shows under the box, the button reads "… anyway", one press starts conversation 2 and lands on Conversations with the size note under the hand-over line.
2. An unstamped payload: the unstamped line shows, one press runs through.
3. A payload with no warnings: the button has no "anyway" and behaves as before.
4. A surprise: hard to stage from the browser; cover it in the unit tests of the split and say so in the script header.

Gates: `npm run build`, `npm run type-check`, `npm run lint`, `npm test`, both build and type-check in the worktree.

## Docs to update in the same pull request

- `CLAUDE.md` Watch line "One-press import (PR #315)": drop "An unstamped payload always warns, so it takes a second press".
- `docs/runbooks.md` or `docs/agent-behavior.md`, wherever the import's stop is described.
- `docs/changelog.md` entry at the end.

## Open points for the plan

- Whether the kinds come back from `pastePreviewLines` (a changed return shape, with `FerryDesk` and its tests updated) or from a second pure function that shares its helpers. Prefer whichever keeps the preview and the kinds from disagreeing: one computation, two readers.
- Where the captured kinds live between the press and the save: `FerryDesk` computes the preview, `BuilderProjectView` runs the import. Either lift the preview's computation to the parent or pass the kinds through `onImport`.
