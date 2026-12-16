# A round email short enough to read, and a Review page that opens the same way

Date: 2026-12-16. Status: agreed with Nico in chat, not built. One PR. Goes before the note-risk warning (`2026-12-15-note-risks-reach-brief-design.md`).

## Why

The first real approval email (L6, conversation 38, draft `ekUHgWixtVmAOKYKHQnG`, 2026-12-16) ran to about 2,000 words, most of it the before-and-after text of four decisions. Nico (2026-12-16): "realistically, I'm never going to read an email this long", and the Review page that opens from the link has the same problem. He approved from the link without reading it. An approval nobody reads protects nothing.

All three risks that email listed as dropped were false alarms: two reworded, one closed by a build. The stored risk texts run to 30 words or more, so the list could not be cleared at a glance.

## Rulings (Nico, 2026-12-16)

1. The email is at most about 240 words; about 120 is the target.
2. No repeated label per line. One heading, then one short complete sentence per removed risk, each a link to that item on the Review page.
3. The heading is plain words. "Leaving with no note behind them" and "no note settles" mean nothing to him.
4. Nothing stored changes shape for the worse: the whole round stays one click away.

## The email

In this order, and nothing else:

    Round ready: L6, conversation 38 for Danny            (subject, as today)

    <the curator's summary, at most 90 words>

    4 decisions revised, 2 added · 7 risks added, 6 removed · 2 queued added

    Removed from the brief:
    - The Chord Shells fingering diagram risk was reworded.
    - The ear training generator limit was built on 12/15.
    - The "Builder next" list was reworded for the 12/15 decisions.

    Concerns: 5. First: the built Notes game conflicts with the 12/15 decisions.

    Danny will be asked first: should ear training include 7ths?

    [Approve and send to Danny]   [See the whole round]

Rules:

- **Summary:** the curator's summary. Over 90 words it is cut at the end of the last whole sentence that fits.
- **Counts line:** the line the paste box already shows, with "dropped" reading "removed".
- **Removed from the brief:** open risks and queued items the app finds removed and unanswered (`roundDrops`), one line each, at most 5, then "and N more" as a link. Risks a note settled are not listed here. The section is absent when nothing was removed. Each line links to its item on the Review page.
- **Concerns:** the count and the first concern, cut to 25 words, linking to the concerns on the page. Absent when there are none.
- **First question:** the last sentence of the welcome when it ends in a question mark, cut to 25 words. Otherwise the line is absent. A reminder round has no such line.
- **Buttons:** Approve as today (`/rounds/<id>?approve=1`), and the page without the approve.
- No decision text, no welcome text, no directives, no memory file names, no cost.

A test builds the email for a worst-case round (long summary, 12 removed items, 9 concerns, a long welcome) and counts the words of its text form: at most 240.

## One sentence per removed item

The stored text cannot give a short sentence, so the curator writes it.

- The curator's submission (patch and rewrite) gets one optional list beside the brief: for each open risk or queued item it takes out, the item's text as the brief shows it and one sentence of at most 15 words saying what happened to it ("reworded", "built on 12/15", "merged into …").
- **The app still decides what is listed.** The list comes from `removedFromBrief` as now. A curator sentence is only the display text of an item the app already lists, matched by `matchKey`. A sentence for an item the app does not list is ignored. An item with no sentence shows its first 12 words and an ellipsis.
- The sentences are stored on the draft, never in the brief payload, and never reach `PUT /api/briefs`. A hand paste and the paste preview do not change.
- The email and page say whose words they are: the heading on the page reads "Removed from the brief (the curator's reason for each)". The email keeps the short heading.
- A sentence is plain text from a model: escaped, one line, cut at 15 words.

## The Review page

- The top of the page is the same block as the email: summary, counts, removed items with their sentences, concerns count and first concern, first question. Approve and Dismiss sit directly under it.
- Each removed item shows the curator's sentence and, under it, the stored text in full (this is where the email's links land).
- Everything else is below in sections that start closed: decisions (new, revised with before and after, dropped), risks (new, reassigned, settled), queued and shipped, the welcome, builder directives, all concerns, memory files, cost and provenance.
- A draft stored before this change has no sentences and renders with the 12-word fallback. Its stored email is not re-sent or rewritten.

## Not in this change

- Any change to what a round does, to the validator, or to which items count as removed.
- Shortening the failure email.
- The paste preview on the Brief tab.
- The note-risk warning. After this lands, that plan's email and page task is redone to fit: its items join "Removed from the brief" under their own plain heading, one sentence each.

## Tests

- The email builder: each section present and absent, the cuts, the caps, the links, the 240-word worst case, a reminder round.
- Sentence matching: by key, unmatched ignored, missing falls back, over-long cut, markup escaped.
- The curator's tool schema and prompt carry the new list in both modes; the prompt pins and snapshots that change.
- The Review page: the top block, closed sections, Approve under the block, an old draft.
- Preview: `scripts/e2e-round-draft.mjs` (Nico runs it) sees the short block and opens one section.

## After merge, watch

The next real round email: under 240 words, and each removed line true. A removed line that is wrong about what happened is a prompt fix; the list itself is the app's and stays.
