# A note's new risk reaches the brief, and a shipped item keeps its words

Date: 2026-12-15. Status: agreed with Nico in chat, not built. One PR.

## Why

Two gaps left over from "nothing leaves a brief unseen" (PR #347).

**B, the silent one.** When a conversation settles only part of an open risk, the note writer lists the old risk under `risks_resolved` and adds one new risk to `risks_added` for what is left (`lib/agent/note-prompt.ts`). The curator is then trusted to put that new risk in the brief. If it does not, the old risk shows as settled (true), the note is folded and never shown to a curator again, and the remainder is gone. No line anywhere says so. The same holds for any risk a note adds, not only a remainder.

**A, the noisy one.** A queued item counts as moved to shipped only when a shipped item has the same `matchKey` (`lib/brief/removed.ts`). Nothing tells the curator to keep the words, and a build report's live item is in Code's wording, so a shipped item is often reworded and the amber "removes N queued items" line is then a false alarm.

## Rulings (Nico, 2026-12-15)

1. B is a code check that warns and never refuses. It covers every risk a folded note adds, not only remainders.
2. A is a prompt sentence only. The match in `removedFromBrief` is not loosened.
3. Built under the usual SDD split.

## B: the check

A new pure function next to `removedFromBrief` in `lib/brief/removed.ts`:

- Input: the brief to be saved (`next`), the project's notes, and the payload's stamped `note_ids`.
- For each folded note (id in `note_ids`), each `risks_added` entry, read through `normalizeRisks`.
- The risk is **missing** when `next.open_risks` holds no risk with the same key (the file's `keyOf`: `matchKey`, or the exact text when the key is empty) and no folded note's `risks_resolved` text has that key.
- Output: the missing texts as the note stores them, in note order, one per key.
- No stamp, no notes or no `note_ids`: an empty list. A malformed note entry is skipped, never thrown on.

It is a separate function, not a new field of `removedFromBrief`'s result: nothing was removed from the brief, something never arrived.

## B: where it shows

The same three places the dropped lists show, with the same weight (amber, before the press):

- **Paste preview** (`lib/brief/paste-preview.ts`): one more line, for a whole brief and for a patch.
- **Round draft**: a new `AskedFor` list, `note_risks_missing: string[]` (`lib/rounds/types.ts`, `asked-for.ts`, `validate.ts`, `draft.ts`). A stored draft without the key reads as an empty list.
- **Approval email and Review page** (`lib/rounds/approval-email.ts`, `lib/rounds/drops.ts`, `app/rounds/[id]/page.tsx`): named with the drops, capped in the email by `DROP_LIST_CAP`, all shown on the page.

Copy, in `lib/copy.ts`, in the voice of the lines beside it:

    Leaves out N open risk(s) a folded note added (a reworded one counts): "…", "…"

The one-press import must treat the new line as a warning the preview shows before the press (`splitImportWarnings`), so an import does not stop after the save because of it.

## The prompt sentences

In the curation guide (`lib/agent/curation-guide.ts` and `docs/brief-curation-guide.md`, pinned equal by a test) and in the prep's matching rules (`lib/agent/next-convo-prompt.ts`):

- **A:** when a queued item ships, the shipped entry is the queued item's text, word for word, whatever words the note or the build report used for it.
- **B:** every new open risk on a note goes into the brief in the note's words, unless a later note settles it.

The planner checks what a build report's "maker can try" ending does to a shipped item's text, and words A so the two rules do not fight. If they cannot be reconciled in a sentence, stop and ask; do not loosen the match.

## Not in this change

- Loosening `matchKey` or a prefix match for shipped items.
- Refusing a paste or failing a draft for a missing risk.
- The same check for a note's decisions or lock reversals.
- Any change to the note writer.

## Tests

- The new function: present by key, missing, settled by a folded note, added by a note that is not folded, an empty key, a malformed entry, a risk on two notes.
- `deriveAskedFor` and `diffBriefs` carry the list for a patch and for a rewrite.
- Paste preview shows the line for a whole brief and a patch, and not for an unstamped paste.
- The approval email and the Review page name the risks; an old draft without the key shows none.
- The prompt pins and snapshots that hold the guide and the prep.
- Preview: extend `scripts/e2e-paste-removed.mjs` with one paste that leaves a note's risk out.

## After merge, watch

The first real round after a note with a half-settled risk: the remainder is in the brief, or the line names it. A line on a risk that was only reworded means sentence B is not holding; fix the prompt, not the check.
