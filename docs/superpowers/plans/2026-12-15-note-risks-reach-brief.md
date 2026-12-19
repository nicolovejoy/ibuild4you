# A Note's New Risk Reaches the Brief Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before an import or an approve is pressed, the builder sees by name every open risk a folded note added that the brief to be saved does not hold (B), and the curator is told to keep a queued item's words when it ships and to carry every note risk into the brief (A and B as prompt sentences).

**Architecture:** One new pure function, `noteRisksMissing` in `lib/brief/removed.ts`, beside `removedFromBrief` and `settledRiskTexts`. The paste preview turns its answer into one more amber line; the round draft stores it as a fifteenth `AskedFor` list, `note_risks_missing`, which the short approval email and the top of the Review page list under their own heading. Two sentences go into the curation guide and the prep's rules. Warns only; nothing is refused, nothing is restored, `matchKey` is not loosened.

**Tech Stack:** TypeScript, Next.js App Router, vitest (jsdom for the component and page tests), React Testing Library, Playwright for the preview check.

**Spec:** `docs/superpowers/specs/2026-12-15-note-risks-reach-brief-design.md` (agreed with Nico; its rulings are not changed here). Builds on `docs/superpowers/plans/2026-12-13-round-drops-named.md` (read its "Changed during execution" section: the wording there is what the code says now).

## No open question

The spec asks the planner to check that sentence A does not fight a build report's "maker can try" ending. It does not:

- `lib/agent/build-reports-prep.ts` renders a live item as `- {what} [checked: …] [maker can try: …]`. `try_it` is only ever that bracketed suffix in the prep; it is never part of `what`.
- The prep's build-status rule already says of it: "Do not copy it into the brief." So `try_it` never reaches a shipped item's text today.
- What makes a shipped item mismatch its queued item is `what` (Code's wording), which the same rule tells the curator to move into `shipped` ("Move each report's live items into `shipped`"). Sentence A narrows that for one case only: when the live item is a queued item shipping, the shipped entry is the queued text. A live item that was not queued still goes in under the report's words. The two rules read together without loosening the match.
- Sentence A goes into the shipped-and-queued rule, which the build-status rule already points at ("as the rule above says"). The build-status bullet is not edited (it is pinned word for word in `lib/agent/__tests__/next-convo-prompt.test.ts`, around line 400).

## What the code does today (read 2026-12-15; the five questions the brief asked)

1. **Who passes notes and note ids.**
   - Paste preview: `BuilderProjectView.tsx` passes `unfoldedNotes={briefNotes?.notes}` (from `useBriefNotes`, `GET /api/briefs/notes`, which lists the unfolded notes) to `<FerryDesk`; `FerryDesk` passes them as the fifth argument of `pastePreview(pasteValue, briefContent, briefVersion, sessionMode, notes)`; `buildPreview` reads the note ids from `payload.stamp?.note_ids` and calls `settledRiskTexts(notes, payload.stamp?.note_ids)`. Nothing new to thread: `buildPreview` already holds `notes` and `payload.stamp`. No change to `FerryDesk.tsx` or `BuilderProjectView.tsx` (FerryDesk renders every line generically with `data-testid="paste-${line.id}"`, amber when `warn`).
   - Round draft: `draftRound` (`lib/rounds/draft.ts`, about line 244) reads `settledRiskTexts(prep.notes, prep.stamp.note_ids)` before the model call (a test, "reads the settled risks before the model call", pins that order), and passes `settledRisks` to `validateSubmission`. `validateSubmission` passes it to `deriveAskedFor(liveBrief, patch, settledRisks)` (patch) or, through `validateRewrite`, to `diffBriefs(liveBrief, dry.content, settledRisks)` (rewrite). `validateSubmission` already receives `stamp: Required<PrepStamp>`, so it has `stamp.note_ids`; it lacks only the notes. New: `draftRound` reads `const notes = prep.notes` next to `settledRisks`, before the model call, and passes `notes` to `validateSubmission`; `validateSubmission` and `validateRewrite` pass `notes` and `stamp.note_ids` on to `deriveAskedFor` / `diffBriefs`, which call `noteRisksMissing(next, notes, noteIds)`.
   - `pastePreviewLines` (the draft's stored `preview_lines`) calls `pastePreview` with no notes, so the new line could never appear there; its id still goes into `DRAFT_LISTS_THESE_LINE_IDS` so that stays true by rule, not by accident.
2. **The one-press import and `splitImportWarnings`** (`lib/builder/import-warnings.ts`, called once in `BuilderProjectView.tsx` around line 1058). It splits only the warnings the import itself raises after the save: ignored project fields, locks kept, unstamped, size. A warning is "unpredicted" (and stops the flow at "Brief updated. Read the note above…") only if the save reports it and the preview's captured `PasteWarnings.kinds` did not include it. The two removed lines carry no `PasteWarningKind`, because `PUT /api/briefs` computes nothing about them (`removedFromBrief` is called only from `lib/brief/paste-preview.ts` and `lib/rounds/*`). The new line is the same: **no `PasteWarningKind`, no change to `splitImportWarnings`, and no server-side check.** It cannot stop the import after the save because the save never reports it. The press still reads "anyway": FerryDesk's `previewWarns` is any line with `warn: true`. A test in Task 2 pins `warnings.kinds` unchanged, and the preview check (Task 6) confirms the button text. Do not add the check to `PUT /api/briefs` or to `BriefPutResult`: that would create an unpredicted warning.
3. **French.** None to write. `lib/copy.ts` is English only; `lib/copy-maker.ts` line 2 says "Builder-only screens stay English". The paste preview, the approval email and the Review page are builder-only, and their neighbouring strings (`removesQueued`, `removesRisks`, `askedLabels`, `dropsLine`, `rounds.page.drops*`) have no translation.
4. **Tests that hold the guide, the prep and the curator prompt.**
   - `lib/agent/__tests__/curation-guide.test.ts`: `docs/brief-curation-guide.md` must contain `BRIEF_CURATION_GUIDE` exactly. Edit both files identically.
   - `lib/agent/__tests__/next-convo-prompt-pin.test.ts`: length and sha256 pins of `NEXT_CONVO_SYSTEM_PROMPT` (`PIN_SYSTEM_LENGTH`, `PIN_SYSTEM_SHA`) and of `buildNextConvoPrompt` on a fixture (`PIN_PROMPT_LENGTH`, `PIN_PROMPT_SHA`). Both change; recompute. The user-content pin (`PIN_USER_REPORTS_*`) does not change (the user content holds no guide and no rules).
   - `lib/agent/__tests__/prep-prompts-snapshot.test.ts` with `__snapshots__/prep-prompts-snapshot.test.ts.snap`: the `buildNextConvoPrompt` snapshots change; update with `-u`. The `buildNewProjectPrompt` snapshot must not change (the guide is not in it; if `-u` rewrites it, stop and look).
   - `lib/agent/__tests__/next-convo-prompt.test.ts`: substring assertions only. The edits append sentences at the end of two bullets, so every existing `toContain` still holds; the build-status bullet (asserted whole) is untouched.
   - `lib/rounds/__tests__/curator.test.ts`: builds the expected curator system prompt from `NEXT_CONVO_PROMPT_BODY` itself (`CURATOR_*_PREAMBLE` + body + memory), so it follows the change with no edit.
   - `lib/agent/__tests__/whats-new-prompt.test.ts`: only asserts the guide's first 80 characters are absent; unchanged.
5. **"maker can try" and sentence A:** reconciled, see "No open question" above.

Also checked: `PERSIST_BUSTER` needs no bump (`AskedFor` is in no persisted query, as on 2026-12-13). No real maker word goes into any test; `lib/rounds/__tests__/fixtures/real-round.ts` is not edited.

## Global Constraints

- **Definition of "missing"** (the spec's, exactly):
  - Folded notes are the notes whose `id` is in the payload's `_prep_stamp.note_ids`. No stamp, no notes, or no note ids: nothing is missing.
  - For each folded note, in the order of the `notes` array, each `risks_added` entry read through `normalizeRisks` (a malformed entry is skipped, a `risks_added` that is not a list reads as empty; never throw).
  - Keys are the file's `keyOf`: `matchKey(text) || '\0' + text`.
  - A risk is **missing** when `next.open_risks` (read through `normalizeRisks`) holds no risk with the same key **and** no folded note's `risks_resolved` text (`settledRiskTexts(notes, noteIds)`) has that key.
  - Output: the missing texts as `riskText` of the normalized entry (trimmed, owner dropped), one per key (the first seen wins), in note order.
- **Separate from `removedFromBrief`.** A new function and a new list; `BriefRemovals` is not changed.
- **Naming, not blocking.** Nothing refused, nothing restored, no failed draft, no server check.
- **Cap:** in the approval email the left-out note risks share the removed items' cap (`REMOVED_EMAIL_CAP`) and the 240-word guard; the paste preview and the Review page do not cap.
- **Old drafts:** a stored `asked_for` without `note_risks_missing` reads as an empty list everywhere (`roundDrops`, `removedLines`), and renders with no note-risk heading.
- **Copy, all in `lib/copy.ts`, English only, exact text:**
  - `copy.brief.leavesOutNoteRisks(items)`: `Leaves out 2 open risks a folded note added (a reworded one counts): "A", "B"`; singular `Leaves out 1 open risk a folded note added (a reworded one counts): "A"`. Place it right after `removesRisks`, with a comment in the voice of the one above `removesQueued`.
  - `copy.rounds.approval.askedLabels.note_risks_missing`: `Open risks a folded note added (not in the brief)` (the `satisfies` forces the key; no reader shows it).
  - `copy.rounds.approval.missingHeading`: `Open risks a note added that the brief leaves out:`
  - `copy.rounds.page.missingHeading`: `Open risks a note added, not in the brief`
  - `copy.rounds.page.removedKind.missing`: `Note risk`
- **Prompt sentences, exact text:**
  - Guide, sentence A: appended to the end of the `"queued"` bullet of "Shipped and queued" (after `…in a patch: see Patch or whole rewrite).`), one space before it:
    `The shipped entry is the queued item's text, word for word, whatever words the note or the build report used for it: that is how the app sees that it shipped.`
  - Guide, sentence B: a new last bullet of "Open risks":
    `- Every new open risk on a note goes into the brief in the note's words, unless a later note settles it. That includes the rest of a risk a note settled only in part.`
  - Prep (`NEXT_CONVO_PROMPT_BODY`), sentence A: appended to the end of the shipped-and-queued rule (the bullet ending `…(the report's \`day\`, else the latest batch's date, else today).`), one space before it:
    `` Its `shipped` entry is the queued item's text, word for word, whatever words the note or the build report used for it: that is how the app sees that it shipped. ``
  - Prep, sentence B: appended to the end of the "Open risks = …" rule (ending `…and the risk's text in \`drop.open_risks\`.`), one space before it:
    `` Every new open risk on a note goes into the brief in the note's words, unless a later note settles it, the rest of a risk a note settled only in part included. In `brief_patch`, send it under `open_risks`. ``
    (The prompt text has plain backticks around `brief_patch` and `open_risks`; in the TS template literal they are escaped as `\``, as the neighbouring text does. The Task 5 test asserts the plain text.)
- Work in a worktree: `git worktree add .worktrees/note-risks-reach-brief -b note-risks-reach-brief` from main, and only there. Never read `.env*` files (except `.tpl`), keys or credentials. No `op`.
- Every commit message ends with the attribution line the session's system reminder gives. Do not push.

## Review Focus

1. A stored draft without `note_risks_missing`: no crash, no note-risk heading in the email or on the Review page (Task 4).
2. In the email a left-out note risk is never counted under "Removed from the brief:", and the worst case stays at most 240 words (Task 4).
3. A note's risk added and settled by two folded notes is not named; a risk added by a note outside the stamp is not named (Task 1).
4. Malformed notes (`risks_added` not a list, entries of the wrong type, a null note in the array) never throw in the preview or the draft (Task 1, Task 2).
5. The new preview line adds no `PasteWarningKind` (Task 2), so a one-press import never stops after the save because of it.
6. The pin hashes were recomputed from the new text and the new-project snapshot did not move (Task 5).

---

### Task 1: The check, `noteRisksMissing`

**Files:**
- Modify: `lib/brief/removed.ts`
- Test: `lib/brief/__tests__/removed.test.ts`

**Interfaces:**
- Produces:

```ts
// The open risks the folded notes added that `next` does not hold and no
// folded note settles. `next` may be untrusted pasted JSON.
export function noteRisksMissing(
  next: BriefContent,
  notes: BriefNote[] | undefined,
  noteIds: string[] | undefined
): string[]
```

- [ ] **Step 1: Write the failing tests** at the end of `lib/brief/__tests__/removed.test.ts`. The file's `note(id, resolved)` helper sets `risks_added: []`; add a second helper beside it:

```ts
const noteWith = (
  id: string,
  added: unknown,
  resolved: BriefNote['risks_resolved'] = []
): BriefNote => ({ ...note(id, resolved), risks_added: added as BriefNote['risks_added'] })

describe('noteRisksMissing', () => {
  const next = (open_risks: unknown): BriefContent => ({ ...live, open_risks: open_risks as BriefContent['open_risks'] })

  it('a note risk the brief holds by key is not missing; an owner and punctuation do not matter', () => {
    const n1 = noteWith('n1', ['Who records the sounds?'])
    expect(noteRisksMissing(next([{ text: 'who records the sounds', owner: 'maker' }]), [n1], ['n1'])).toEqual([])
  })
  it('a note risk the brief does not hold is named as the note stores it', () => {
    const n1 = noteWith('n1', [{ text: '  Rest of the colour question ', owner: 'builder' }, 'Kept one'])
    expect(noteRisksMissing(next(['Kept one']), [n1], ['n1'])).toEqual(['Rest of the colour question'])
  })
  it('a reworded risk is missing', () => {
    const n1 = noteWith('n1', ['Bigger letters at Small'])
    expect(noteRisksMissing(next(['Larger letters at Small']), [n1], ['n1'])).toEqual(['Bigger letters at Small'])
  })
  it('a note risk a folded note settles is not missing, whichever note settles it', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    const n2 = noteWith('n2', [], [{ text: 'tablet speed', resolution: 'Fine' }])
    expect(noteRisksMissing(next([]), [n1, n2], ['n1', 'n2'])).toEqual([])
    const self = noteWith('n3', ['Tablet speed?'], ['Tablet speed?'])
    expect(noteRisksMissing(next([]), [self], ['n3'])).toEqual([])
  })
  it('a settling note outside the stamp settles nothing', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    const n2 = noteWith('n2', [], ['Tablet speed?'])
    expect(noteRisksMissing(next([]), [n1, n2], ['n1'])).toEqual(['Tablet speed?'])
  })
  it('a note that is not folded adds nothing', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    expect(noteRisksMissing(next([]), [n1], ['other'])).toEqual([])
  })
  it('an empty key compares by the exact text', () => {
    const n1 = noteWith('n1', ['???'])
    expect(noteRisksMissing(next(['???']), [n1], ['n1'])).toEqual([])
    expect(noteRisksMissing(next(['!!!']), [n1], ['n1'])).toEqual(['???'])
  })
  it('a malformed entry, a risks_added that is not a list, and a null note are skipped', () => {
    const bad = noteWith('n1', [42, { text: '' }, { foo: 1 }, null, 'Real one'])
    const notList = noteWith('n2', 'not a list')
    const notes = [bad, notList, null as unknown as BriefNote]
    expect(noteRisksMissing(next([]), notes, ['n1', 'n2'])).toEqual(['Real one'])
  })
  it('a risk on two notes is named once, in note order', () => {
    const n1 = noteWith('n1', ['Second?', 'First?'])
    const n2 = noteWith('n2', ['second', 'Third?'])
    expect(noteRisksMissing(next([]), [n1, n2], ['n1', 'n2'])).toEqual(['Second?', 'First?', 'Third?'])
  })
  it('no notes, no stamp, or a wrong-typed open_risks', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    expect(noteRisksMissing(next([]), undefined, ['n1'])).toEqual([])
    expect(noteRisksMissing(next([]), [n1], undefined)).toEqual([])
    expect(noteRisksMissing(next({ a: 1 }), [n1], ['n1'])).toEqual(['Tablet speed?'])
  })
})
```

Import `noteRisksMissing` beside the two existing imports.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/brief/__tests__/removed.test.ts`
Expected: FAIL, `noteRisksMissing` is not exported.

- [ ] **Step 3: Implement** in `lib/brief/removed.ts`, after `settledRiskTexts`:

```ts
// The open risks the folded notes add (risks_added on the notes whose id is in
// noteIds) that the brief to be saved does not hold and that no folded note
// settles. Not part of removedFromBrief: nothing left the brief, something
// never arrived. Same keys (keyOf) and the same settlement (settledRiskTexts)
// as removedFromBrief. Named as the note stores the text, one per key, in note
// order. A malformed note or entry is skipped, never thrown on.
export function noteRisksMissing(
  next: BriefContent,
  notes: BriefNote[] | undefined,
  noteIds: string[] | undefined
): string[] {
  if (!notes || !noteIds) return []
  const folded = new Set(noteIds)
  const held = new Set(normalizeRisks(next.open_risks).map((r) => keyOf(riskText(r))))
  const settled = new Set(settledRiskTexts(notes, noteIds).map(keyOf))
  const seen = new Set<string>()
  const missing: string[] = []
  for (const n of notes) {
    if (!n || !folded.has(n.id)) continue
    for (const risk of normalizeRisks(n.risks_added)) {
      const text = riskText(risk)
      const key = keyOf(text)
      if (seen.has(key)) continue
      seen.add(key)
      if (!held.has(key) && !settled.has(key)) missing.push(text)
    }
  }
  return missing
}
```

Also guard the null note in `settledRiskTexts`: `.filter((n) => !!n && folded.has(n.id))`. Add one line to the file's top comment: "noteRisksMissing names a risk a folded note added that the brief to be saved does not hold and no folded note settles."

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/brief/__tests__/removed.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/brief/removed.ts lib/brief/__tests__/removed.test.ts
git commit -m "feat: name the open risks a folded note added that the brief leaves out"
```

---

### Task 2: The paste preview line

**Files:**
- Modify: `lib/brief/paste-preview.ts`, `lib/copy.ts` (`brief.leavesOutNoteRisks`, after `removesRisks`)
- Test: `lib/brief/__tests__/paste-preview.test.ts`, `components/builder/__tests__/FerryDesk.test.tsx`

**Interfaces:**
- Consumes: `noteRisksMissing` (Task 1).
- Produces: `PastePreviewLine['id']` gains `'note-risks-missing'`, `warn: true`, no `PasteWarningKind`. It comes after the two removed lines. It is in `DRAFT_LISTS_THESE_LINE_IDS`. `copy.brief.leavesOutNoteRisks(items: string[])`.

- [ ] **Step 1: Write the failing tests**

Add to `lib/brief/__tests__/paste-preview.test.ts`:

```ts
describe('pastePreview open risks a folded note added', () => {
  const live = liveBrief({ open_risks: ['Slow imports'] })
  const n1 = { id: 'n1', risks_added: ['Rest of the colour question', 'Slow imports'], risks_resolved: [] } as unknown as BriefNote
  const stamped = (body: Record<string, unknown>, noteIds = ['n1']) =>
    JSON.stringify({ _prep_stamp: { brief_version: 4, note_ids: noteIds }, ...body })

  it('a whole brief that leaves a note risk out names it', () => {
    const r = pastePreview(stamped({ brief: live }), live, 4, undefined, [n1])
    expect(r.lines).toContainEqual({ id: 'note-risks-missing', warn: true, text: copy.brief.leavesOutNoteRisks(['Rest of the colour question']) })
    expect(r.lines.find((l) => l.id === 'note-risks-missing')?.text).toBe(
      'Leaves out 1 open risk a folded note added (a reworded one counts): "Rest of the colour question"'
    )
  })
  it('a patch that leaves it out names it; a patch that adds it does not', () => {
    const left = pastePreview(stamped({ brief_patch: { features: ['x'] } }), live, 4, undefined, [n1])
    expect(ids(left.lines)).toContain('note-risks-missing')
    const added = pastePreview(stamped({ brief_patch: { open_risks: ['Rest of the colour question'] } }), live, 4, undefined, [n1])
    expect(ids(added.lines)).not.toContain('note-risks-missing')
  })
  it('an unstamped paste, or a note outside the stamp, names nothing', () => {
    expect(ids(pastePreview(wholePaste(live, false), live, 4, undefined, [n1]).lines)).not.toContain('note-risks-missing')
    expect(ids(pastePreview(stamped({ brief: live }, []), live, 4, undefined, [n1]).lines)).not.toContain('note-risks-missing')
  })
  it('a first whole brief, with no live brief yet, is checked too', () => {
    const r = pastePreview(stamped({ brief: { ...live, open_risks: [] } }), null, 0, undefined, [n1])
    expect(r.lines).toContainEqual({
      id: 'note-risks-missing',
      warn: true,
      text: copy.brief.leavesOutNoteRisks(['Rest of the colour question', 'Slow imports']),
    })
  })
  it('adds no warning kind, so the one-press import cannot stop on it after the save', () => {
    const r = pastePreview(stamped({ brief: live }), live, 4, undefined, [n1])
    expect(r.warnings?.kinds).toEqual([])
  })
  it('a malformed note does not throw', () => {
    const bad = { id: 'n1', risks_added: 'nope', risks_resolved: 7 } as unknown as BriefNote
    const r = pastePreview(stamped({ brief: live }), live, 4, undefined, [bad])
    expect(ids(r.lines)).not.toContain('note-risks-missing')
  })
})
```

Check the `brief_version` / `briefVersion` pair against the file's other tests; if a stamp version of 4 against a live version of 4 gives other lines (size, ignored fields), the assertions above use `toContainEqual` / `ids` and are not affected. In the "first whole brief" test pass `briefVersion` as the file does for a project with no brief (look at an existing `null` live-brief test; use `null` if that is what they pass).

Add to `components/builder/__tests__/FerryDesk.test.tsx`, beside the two removed-line tests at the end of "FerryDesk paste preview":

```ts
it('names an open risk a folded note added that the pasted brief leaves out, in warning style', () => {
  const n1 = { id: 'n1', risks_added: ['Rest of the colour question'], risks_resolved: [] } as unknown as BriefNote
  renderDesk({
    briefContent: withQueuedAndRisk(),
    pasteValue: JSON.stringify({ _prep_stamp: { brief_version: 4, note_ids: ['n1'] }, brief: withQueuedAndRisk() }),
    unfoldedNotes: [n1],
  })
  const line = screen.getByTestId('paste-note-risks-missing')
  expect(line.textContent).toBe('Leaves out 1 open risk a folded note added (a reworded one counts): "Rest of the colour question"')
  expect(line.className).toContain('text-amber-700')
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/brief/__tests__/paste-preview.test.ts components/builder/__tests__/FerryDesk.test.tsx`
Expected: FAIL, `copy.brief.leavesOutNoteRisks` is not a function.

- [ ] **Step 3: Implement**

- `lib/copy.ts`: `leavesOutNoteRisks` as in Global Constraints, quoting like `removesRisks`.
- `lib/brief/paste-preview.ts`:
  - Add `'note-risks-missing'` to the `PastePreviewLine['id']` union, after `'removed-risks'`.
  - Add it to `DRAFT_LISTS_THESE_LINE_IDS`, and extend that constant's comment: "and the open risks the folded notes added that it leaves out".
  - Import `noteRisksMissing` with the other two.
  - Beside `pushRemoved`, a helper:

    ```ts
    // Open risks a folded note added that the brief to be saved does not hold.
    // A forecast like the removed lines: no warning kind, the import raises nothing for it.
    const pushNoteRisksMissing = (next: BriefContent) => {
      const missing = noteRisksMissing(next, notes, payload.stamp?.note_ids)
      if (missing.length > 0) {
        push({ id: 'note-risks-missing', text: copy.brief.leavesOutNoteRisks(missing), warn: true })
      }
    }
    ```

  - Patch branch: `pushNoteRisksMissing(content)` right after `pushRemoved(live, content)`.
  - Whole branch: `pushNoteRisksMissing(payload.brief as unknown as BriefContent)` right after the `if (live) pushRemoved(…)` line, outside that `if` (a first brief folds notes too).
  - No change to `PasteWarningKind`, `splitImportWarnings`, `FerryDesk.tsx` or `BuilderProjectView.tsx`.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/brief components/builder lib/builder lib/rounds`
Expected: PASS. A pre-existing test that asserts the exact list of line ids for a stamped paste with notes gets the new id only if its notes add a risk; no assertion is weakened.

- [ ] **Step 5: Commit**

```bash
git add lib/brief/paste-preview.ts lib/copy.ts lib/brief/__tests__/paste-preview.test.ts components/builder/__tests__/FerryDesk.test.tsx
git commit -m "feat: the paste preview names a folded note's open risk the brief leaves out"
```

---

### Task 3: The round draft carries `note_risks_missing`

**Files:**
- Modify: `lib/rounds/types.ts`, `lib/rounds/asked-for.ts`, `lib/rounds/validate.ts`, `lib/rounds/draft.ts`, `lib/copy.ts` (`rounds.approval.askedLabels` only)
- Test: `lib/rounds/__tests__/asked-for.test.ts`, `validate.test.ts`, `draft.test.ts`, `real-round.test.ts`, `approval-email.test.ts` (only the `emptyAskedFor` fixture, so `tsc` stays green)

**Interfaces:**
- Consumes: `noteRisksMissing` (Task 1).
- Produces:
  - `AskedFor` gains `note_risks_missing: string[]`, right after `risks_settled` (fifteen lists). Comment: `// Open risks a folded note added that the brief to be saved does not hold and no folded note settles (noteRisksMissing). A draft stored before this list existed has none: read a missing one as empty.` The block comment's "fourteen lists" becomes "fifteen lists".
  - `diffBriefs(live, next, settled: string[] = [], notes: BriefNote[] = [], noteIds: string[] = [])` and `deriveAskedFor(live, patch, settled = [], notes = [], noteIds = [])`; `note_risks_missing: noteRisksMissing(next, notes, noteIds)`.
  - `validateSubmission` args gain `notes?: BriefNote[]` (default `[]`), with the comment `// The notes the prep read (prep.notes); the ones in stamp.note_ids are folded. Without them no note risk is checked.` It passes `notes` and `stamp.note_ids` to `deriveAskedFor` and, through `validateRewrite` (which gains `notes: BriefNote[]`), to `diffBriefs`.
  - `draftRound`: `const notes = prep.notes` read right after `settledRisks`, before `callCurator`, with `settledRisks` reusing it (`settledRiskTexts(notes, prep.stamp.note_ids)`), and `notes` passed to `validateSubmission`.
  - `copy.rounds.approval.askedLabels.note_risks_missing` as in Global Constraints (the `satisfies Record<keyof AskedFor, string>` forces it).

- [ ] **Step 1: Write the failing tests**

`asked-for.test.ts`: the "empty lists" test gains `note_risks_missing: []` and its title says fifteen. Add:

```ts
const noteAdding = (id: string, added: string[]) =>
  ({ id, risks_added: added, risks_resolved: [] }) as unknown as BriefNote

it('a patch that leaves a folded note risk out lists it; one that adds it does not', () => {
  const n1 = noteAdding('n1', ['Who tunes the sounds?'])
  expect(deriveAskedFor(live, {}, [], [n1], ['n1']).note_risks_missing).toEqual(['Who tunes the sounds?'])
  expect(deriveAskedFor(live, { open_risks: ['Who tunes the sounds?'] }, [], [n1], ['n1']).note_risks_missing).toEqual([])
})
it('a rewrite that leaves a folded note risk out lists it', () => {
  const n1 = noteAdding('n1', ['Who tunes the sounds?', 'Will the tablets cope?'])
  expect(diffBriefs(live, { ...live }, [], [n1], ['n1']).note_risks_missing).toEqual(['Who tunes the sounds?'])
})
it('without notes nothing is listed', () => {
  expect(diffBriefs(live, { ...live, open_risks: [] }).note_risks_missing).toEqual([])
})
```

(Import `BriefNote` from `@/lib/types`.)

`validate.test.ts` (its `stamp` has `note_ids: ['n1']`), two tests, one per path:

```ts
it('lists a folded note risk the patch leaves out', () => {
  const n1 = { id: 'n1', risks_added: ['Who tunes the sounds?'], risks_resolved: [] } as unknown as BriefNote
  const r = validateSubmission({ input: { brief_patch: {}, welcome_message: welcome }, stamp, liveBrief, liveVersion: 4, currentMode: 'discover', memory, notes: [n1] })
  expect(r.ok).toBe(true)
  if (!r.ok) return
  expect(r.askedFor.note_risks_missing).toEqual(['Who tunes the sounds?'])
})
```

and the same for the rewrite path using the file's `base({ … })` helper with `notes: [n1]` and a whole brief that does not hold the risk, asserting `askedFor.note_risks_missing`.

`draft.test.ts`: add to the happy-path describe:

```ts
it('passes the prep notes to the check', async () => {
  const n1 = { id: 'n1', risks_added: ['x'], risks_resolved: [] }
  buildPrepForProject.mockResolvedValue(prep({ notes: [n1] }))
  await run(answering(goodAnswer).client)
  expect(validateSubmission.mock.calls[0][0]).toMatchObject({ notes: [n1] })
})
```

(Follow how the file's other tests set `buildPrepForProject` and `validateSubmission`'s mock return; copy the nearest happy-path test's setup.)

`real-round.test.ts`: the expected object gains `note_risks_missing: []` after `risks_settled` (that test passes no notes). `approval-email.test.ts`: `emptyAskedFor` gains `note_risks_missing: []`.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds`
Expected: FAIL on the new tests (`note_risks_missing` undefined).

- [ ] **Step 3: Implement** as in Interfaces. In `asked-for.ts` extend the file's top comment by one sentence: "note_risks_missing comes from noteRisksMissing: the risks the folded notes added that the next brief does not hold."

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds lib/brief app/api/rounds`, then `npm run type-check`
Expected: PASS, no type errors (the worktree has no `.next/types` yet, so this is not the final check; Task 7 is).

- [ ] **Step 5: Commit**

```bash
git add lib/rounds lib/copy.ts
git commit -m "feat: a drafted round lists the folded note risks the brief leaves out"
```

---

### Task 4: The short email and the top of the Review page name them

Rewritten 2026-12-19 to fit the short round email (PR #351). The long email's lists, `dropsLine`, `approvalPageText`, `DROP_LIST_CAP` and the `RoundDrops` box are gone; do not bring any of them back.

**Files:**
- Modify: `lib/rounds/drops.ts`, `lib/rounds/round-top.ts`, `lib/rounds/approval-email.ts`, `components/rounds/RoundTop.tsx`, `lib/copy.ts` (`rounds.approval.missingHeading`, `rounds.page.missingHeading`, `rounds.page.removedKind.missing`)
- Test: `lib/rounds/__tests__/drops.test.ts`, `round-top.test.ts`, `approval-email.test.ts`, `app/rounds/[id]/__tests__/page.test.tsx`

**Interfaces:**
- `roundDrops(askedFor)` returns `{ risks, queued, missing }`; `missing = askedFor?.note_risks_missing ?? []` (a null `asked_for` gives three empty lists). Its comment says the third list is not something approving takes out but something it leaves out, and that a draft without the key reads as empty.
- `lib/rounds/round-top.ts`:
  - `RemovedLine['kind']` becomes `'risk' | 'queued' | 'missing'`.
  - `removedLines` appends the missing risks after the queued items, numbered on from them (the anchor stays `removed-${n}`).
  - A missing line is always the text cut to `FALLBACK_WORDS`, `fromCurator: false`, even when a `removed_reasons` entry has the same text: no curator sentence is about a risk that was never in the live brief. `removedReasons` (`lib/rounds/removed-reasons.ts`) is not changed.
  - Update the comments on `RemovedLine.n` and on `removedLines`.
- Copy, exact text:
  - `copy.rounds.approval.missingHeading`: `Open risks a note added that the brief leaves out:`
  - `copy.rounds.page.missingHeading`: `Open risks a note added, not in the brief`
  - `copy.rounds.page.removedKind.missing`: `Note risk`
- The email (`emailText` in `lib/rounds/approval-email.ts`): the lines shown are still the first `shown` of `top.removed` (so the five-item cap and the word guard count both groups together). They are printed as two groups, each left out when `top.removed` has no line of its kind:
  - the taken-out group (`kind` risk or queued): `approval.removedHeading`, then its shown lines, then, when some of its lines are not shown, `- ${approval.removedMore(left)}` with the `#removed` link, as today;
  - the left-out group (`kind` missing): `approval.missingHeading`, then its shown lines (same `- line` plus `#removed-N` link shape), then, when some of its lines are not shown, `- ${approval.removedMore(left)}` with the `#missing` link.
  - Each group counts its own hidden lines, so a left-out note risk is never counted under "Removed from the brief:". A group with no shown line still prints its heading and its "and N more" line.
  - The word guard loop is unchanged.
- The page (`components/rounds/RoundTop.tsx`): the amber box (`id="removed"`) shows when `top.removed` has any line. Inside it: the existing heading and list for the risk and queued lines, when there are any; then, when there are missing lines, a second heading `<p id="missing" className="font-medium">{t.missingHeading}</p>` and a list of them in the same item shape (`id={`removed-${r.n}`}`, the line, then `{t.removedKind[r.kind]}: {r.text}`). `app/rounds/[id]/page.tsx` needs no change (`withReasons` already reads `fromCurator`).

- [ ] **Step 1: Write the failing tests**

`drops.test.ts`: every `toEqual({ risks, queued })` gains `missing: []`; add:

```ts
it('reads the folded note risks the brief leaves out; a draft without the key has none', () => {
  expect(roundDrops({ note_risks_missing: ['m'] })).toEqual({ risks: [], queued: [], missing: ['m'] })
  expect(roundDrops({ risks_dropped: [], queued_dropped: [] }).missing).toEqual([])
  expect(roundDrops(null)).toEqual({ risks: [], queued: [], missing: [] })
})
```

`round-top.test.ts` (follow the file's own draft helper):

```ts
it('lists the left-out note risks after the queued items, numbered on, never with a curator sentence', () => {
  const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen'
  const lines = removedLines({
    asked_for: { risks_dropped: ['R'], queued_dropped: ['Q'], note_risks_missing: [long, 'R'] },
    removed_reasons: [{ text: 'R', reason: 'Closed by the build.' }],
  })
  expect(lines.map((l) => [l.n, l.kind])).toEqual([[1, 'risk'], [2, 'queued'], [3, 'missing'], [4, 'missing']])
  expect(lines[0]).toMatchObject({ line: 'Closed by the build.', fromCurator: true })
  expect(lines[2]).toMatchObject({ text: long, line: 'one two three four five six seven eight nine ten eleven twelve…', fromCurator: false })
  expect(lines[3]).toMatchObject({ text: 'R', line: 'R', fromCurator: false })
})
it('a draft without note_risks_missing lists none', () => {
  expect(removedLines({ asked_for: { risks_dropped: ['R'], queued_dropped: [] } }).map((l) => l.kind)).toEqual(['risk'])
})
```

`approval-email.test.ts` (use the file's `input`, `draft`, `emptyAskedFor` and its word-count helper; the base URL is whatever the file's other link assertions use):

```ts
it('lists a left-out note risk under its own heading, with a link to it', () => {
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: ['Old risk'], note_risks_missing: ['Rest of the colour question'] } }) }))
  expect(text).toContain(`${approval.removedHeading}\n\n- Old risk\n`)
  expect(text).toMatch(/Open risks a note added that the brief leaves out:\n\n- Rest of the colour question\n  \S+\/rounds\/\S+#removed-2/)
})
it('with only left-out note risks there is no "Removed from the brief:" heading', () => {
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, note_risks_missing: ['Rest of the colour question'] } }) }))
  expect(text).not.toContain(approval.removedHeading)
  expect(text).toContain(approval.missingHeading)
})
it('a draft without note_risks_missing has no such heading', () => {
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: ['Old risk'] } }) }))
  expect(text).not.toContain(approval.missingHeading)
})
it('the cap counts both groups, and each group counts its own hidden lines', () => {
  const four = ['R1', 'R2', 'R3', 'R4']
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: four, note_risks_missing: ['M1', 'M2', 'M3'] } }) }))
  expect(text).toContain('- M1\n')
  expect(text).not.toContain('- M2\n')
  expect(text).toMatch(/- and 2 more\n  \S+#missing/)
  expect(text).not.toMatch(/#removed(?=\s|$)/)
})
it('six taken out and two left out: the left-out heading still shows, with its count', () => {
  const six = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6']
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: six, note_risks_missing: ['M1', 'M2'] } }) }))
  expect(text).toMatch(/- and 1 more\n  \S+#removed(?=\s|$)/m)
  expect(text).toMatch(/Open risks a note added that the brief leaves out:\n\n- and 2 more\n  \S+#missing/)
})
```

Also extend the file's existing worst-case word-limit test (the one that asserts at most `EMAIL_MAX_WORDS`) with a second case that adds twelve `note_risks_missing` texts of twenty words each to the same worst-case draft, and assert the count is still at most 240.

`page.test.tsx` (follow the file's `answer`, `renderPage`, `pendingDraft`, `t`):

```ts
it('names the left-out note risks under their own heading in the top block', async () => {
  answer(200, { ...pendingDraft, draft: { ...pendingDraft.draft, asked_for: { risks_dropped: [], queued_dropped: [], note_risks_missing: ['Rest of the colour question'] } } })
  renderPage()
  const top = await screen.findByTestId('round-top')
  expect(top.textContent).toContain(t.missingHeading)
  expect(top.textContent).toContain(`${t.removedKind.missing}: Rest of the colour question`)
  expect(top.textContent).not.toContain(t.removedHeading)
  expect(document.getElementById('missing')).not.toBeNull()
  expect(document.getElementById('removed-1')).not.toBeNull()
})
it('a draft without note_risks_missing shows no such heading', async () => {
  answer(200, { ...pendingDraft, draft: { ...pendingDraft.draft, asked_for: { risks_dropped: ['Old risk'], queued_dropped: [] } } })
  renderPage()
  const top = await screen.findByTestId('round-top')
  expect(top.textContent).not.toContain(t.missingHeading)
})
```

Note `t.removedHeading` is a prefix of `t.removedHeadingReasons`, so the `not.toContain(t.removedHeading)` assertion covers both.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds "app/rounds/[id]/__tests__/page.test.tsx"`
Expected: FAIL on the new tests only.

- [ ] **Step 3: Implement** as in Interfaces.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds components "app/rounds/[id]/__tests__/page.test.tsx"`
Expected: PASS, with no existing assertion weakened.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds lib/copy.ts components/rounds/RoundTop.tsx "app/rounds/[id]/__tests__/page.test.tsx"
git commit -m "feat: the round email and the top of the Review page name the note risks left out"
```

---

### Task 5: The two prompt sentences

**Files:**
- Modify: `lib/agent/curation-guide.ts`, `docs/brief-curation-guide.md`, `lib/agent/next-convo-prompt.ts`
- Test: `lib/agent/__tests__/curation-guide.test.ts`, `lib/agent/__tests__/next-convo-prompt.test.ts`, `lib/agent/__tests__/next-convo-prompt-pin.test.ts` (recompute), `lib/agent/__tests__/__snapshots__/prep-prompts-snapshot.test.ts.snap` (update)

- [ ] **Step 1: Write the failing tests**

`curation-guide.test.ts`:

```ts
it('keeps the words of a queued item when it ships', () => {
  expect(BRIEF_CURATION_GUIDE).toContain(
    "The shipped entry is the queued item's text, word for word, whatever words the note or the build report used for it: that is how the app sees that it shipped."
  )
})
it('carries every new open risk on a note into the brief', () => {
  expect(BRIEF_CURATION_GUIDE).toContain(
    "- Every new open risk on a note goes into the brief in the note's words, unless a later note settles it. That includes the rest of a risk a note settled only in part."
  )
})
```

`next-convo-prompt.test.ts` (it has `P` for the prompt text used by the merge-rule tests):

```ts
it('keeps the words of a queued item in shipped and carries every note risk', () => {
  expect(P).toContain(
    "else the latest batch's date, else today). Its `shipped` entry is the queued item's text, word for word, whatever words the note or the build report used for it: that is how the app sees that it shipped."
  )
  expect(P).toContain(
    "and the risk's text in `drop.open_risks`. Every new open risk on a note goes into the brief in the note's words, unless a later note settles it, the rest of a risk a note settled only in part included. In `brief_patch`, send it under `open_risks`."
  )
  // The build-status rule is not edited: "maker can try" stays out of the brief.
  expect(P).toContain('Do not copy it into the brief.')
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/agent/__tests__/curation-guide.test.ts lib/agent/__tests__/next-convo-prompt.test.ts`
Expected: FAIL on the new tests only.

- [ ] **Step 3: Implement** the four insertions exactly as in Global Constraints. Copy the guide's two changes into `docs/brief-curation-guide.md` character for character.

- [ ] **Step 4: Update the pins and the snapshot**

Run: `npx vitest run lib/agent/__tests__/next-convo-prompt-pin.test.ts`
Expected: FAIL on the two pins of the system prompt and the fixture prompt. Take the received lengths and hashes from the failure output into `PIN_SYSTEM_LENGTH`, `PIN_SYSTEM_SHA`, `PIN_PROMPT_LENGTH`, `PIN_PROMPT_SHA`. Replace the "Recomputed 2026-12-14…" comment lines with: `// Recomputed 2026-12-19 for two sentences added on purpose: a shipped queued item keeps its queued text, and every new open risk on a note goes into the brief.` The user-content pin must still pass unchanged.

Run: `npx vitest run -u lib/agent/__tests__/prep-prompts-snapshot.test.ts`, then `git diff --stat lib/agent/__tests__/__snapshots__/`.
Expected: only the next-convo snapshots change, and the diff in them is the two sentences (read it). If a new-project snapshot changed, stop: something else moved.

- [ ] **Step 5: Run the prompt suites**

Run: `npx vitest run lib/agent lib/rounds/__tests__/curator.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/agent docs/brief-curation-guide.md
git commit -m "feat: the curator keeps a queued item's words when it ships and carries every note risk"
```

---

### Task 6: The preview check

**Files:**
- Modify: `scripts/e2e-paste-removed.mjs`

No model call: the notes are added to the real `GET /api/briefs/notes` answer by `page.route`, and the case is not pressed (the server would refuse to fold notes it does not hold, and nothing is saved).

- [ ] **Step 1: Extend the script**

- Header comment: add case 4, and change the sentence "A risk settled by a folded note needs a note…" to say that case 4 adds invented notes to the notes answer in the browser only, not pressed.
- Beside `risksLine`, and add `brief.leavesOutNoteRisks` to the "Strings as in lib/copy.ts" comment above them:

```js
const noteRisksLine = (items) =>
  `Leaves out ${items.length} open risk${items.length === 1 ? '' : 's'} a folded note added (a reworded one counts): ${items.map((t) => `"${t}"`).join(', ')}`
```

- `pasteAndWait(payloadFields, buttonName, noteIds = [])`: the stamp's `note_ids` is `noteIds`.
- Invented texts: `N_KEPT = 'Does the menu need photos?'`, `N_LEFT = 'Which card reader does the cafe use?'`, `N_SETTLED = 'Is there a delivery radius?'`.
- Case 4, after case 3, inside the `try`:

```js
// --- 4. A folded note's open risk the patch leaves out (notes added in the browser only) ---
{
  console.log('\n4. a folded note risk left out')
  const fakeNotes = [
    { id: `e2e-n1-${stamp}`, session_id: null, created_at: new Date().toISOString(), folded_at: null, text: 'Invented note.', decisions: [], risks_added: [N_KEPT, N_LEFT, N_SETTLED], risks_resolved: [], lock_reversals: [] },
    { id: `e2e-n2-${stamp}`, session_id: null, created_at: new Date().toISOString(), folded_at: null, text: 'Invented note.', decisions: [], risks_added: [], risks_resolved: [N_SETTLED], lock_reversals: [] },
  ]
  const noteIds = fakeNotes.map((n) => n.id)
  const addNotes = async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const res = await route.fetch()
    const body = await res.json()
    await route.fulfill({ response: res, json: { ...body, notes: [...(body.notes ?? []), ...fakeNotes] } })
  }
  await page.route(/\/api\/briefs\/notes\?/, addNotes)
  try {
    const button = await pasteAndWait(
      { _payload_type: 'next-convo', brief_patch: { open_risks: [{ text: N_KEPT, owner: 'maker' }] } },
      'Import & remind Mara anyway',
      noteIds
    )
    await shot('4-note-risk')
    if (button) await checkLine('paste-note-risks-missing', noteRisksLine([N_LEFT]), 'note risks line')

    const quiet = await pasteAndWait(
      { _payload_type: 'next-convo', brief_patch: { open_risks: [N_KEPT, N_LEFT] } },
      'Import & remind Mara',
      noteIds
    )
    await shot('4-note-risk-carried')
    if (quiet) {
      check((await page.getByTestId('paste-note-risks-missing').count()) === 0, 'no note risks line when both are carried', 'a note risks line showed though the patch carries both')
    }
  } finally {
    await page.unroute(/\/api\/briefs\/notes\?/, addNotes)
  }
}
```

- Last line: `PASS: removed queued items, open risks and left-out note risks are named before the press`.

If the Brief tab shows the invented notes and a stale-prep line or a different button name appears, print the import buttons (as `pasteAndWait` already does on failure) and adjust only the expected button name after reading why; do not press.

- [ ] **Step 2: Syntax check**

Run: `node --check scripts/e2e-paste-removed.mjs`
Expected: exit 0. The run itself is on preview after the branch is pushed there (owner's call): `node scripts/e2e-paste-removed.mjs` (needs `.ibuild4you-bypass` and `.test-admin-password`; no `op`).

- [ ] **Step 3: Commit**

```bash
git add scripts/e2e-paste-removed.mjs
git commit -m "test: a preview check for a folded note's open risk the paste leaves out"
```

---

### Task 7: Docs and verification

**Files:**
- Modify: `docs/data-model.md` (the `round_drafts` line), `docs/runbooks.md` (the "Brief tab: one-press import and its warnings" paragraph), `docs/changelog.md`

- [ ] **Step 1: Docs**

- `docs/data-model.md`, `round_drafts`, in the `asked_for` part: "fourteen text lists" becomes "fifteen text lists"; after the sentence on `risks_settled`, add: "`note_risks_missing` comes from `noteRisksMissing` (same file): the open risks a folded note added that the brief to be saved does not hold and no folded note settles; a draft stored before it has none: read a missing list as empty."
- `docs/runbooks.md`, one-press import paragraph: after the sentence ending "…locked decisions the paste touches.", add: "Three more lines name, as a forecast, the queued items and open risks the paste takes out and the open risks a folded note added that it leaves out; the import raises none of them after the save, so they carry no warning kind and never stop the flow." Change "for the two lines that name removed queued items and open risks" to "for the three lines that name removed queued items, removed open risks and left-out note risks".
- `docs/changelog.md`: prepend (fill the PR number when it exists):

  **2026-12-19 (a folded note's new risk is named when the brief leaves it out; a shipped item keeps its queued words, PR #NNN):** When a conversation settles only part of an open risk, the note lists the old risk as settled and adds a new one for the rest, and the curator was trusted to put that new risk in the brief; if it did not, the remainder was gone with no line anywhere. Now `noteRisksMissing` (`lib/brief/removed.ts`) names every open risk a folded note added that the brief to be saved does not hold and no folded note settles. The paste preview shows it as an amber line ("Leaves out N open risks a folded note added (a reworded one counts)"), with no warning kind, so a one-press import never stops on it after the save. A drafted round stores it as `asked_for.note_risks_missing`; the approval email and the top of the Review page list them under their own heading, one line each. It warns and never refuses. Two prompt sentences, in the curation guide and the prep's rules: a queued item that ships keeps its queued text word for word in `shipped` (a build report's "maker can try" was already kept out of the brief), and every new open risk on a note goes into the brief in the note's words. The `matchKey` comparison is unchanged. Pins and snapshots of the prep recomputed. Preview check: `scripts/e2e-paste-removed.mjs`, case 4. Spec: `docs/superpowers/specs/2026-12-15-note-risks-reach-brief-design.md`.

- [ ] **Step 2: Verify the whole branch**, in this order (build first: a fresh worktree has no `.next/types`; type-check alone is a false green, and build alone skips test files)

```bash
export NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1
npm run build
npm run type-check
npm run lint
npm test
```

Expected: all four exit 0. A `next/font` error in `app/layout.tsx` during the build is a failed font fetch: run the build again.

- [ ] **Step 3: Commit**

```bash
git add docs/data-model.md docs/runbooks.md docs/changelog.md
git commit -m "docs: the folded note risks a brief leaves out, and the two prompt sentences"
```

## Left for after merge (not tasks)

- A Watch line in `CLAUDE.md`: the first real round after a note with a half-settled risk: the remainder is in the brief, or the line names it. A line on a risk that was only reworded means sentence B is not holding: fix the prompt, not the check.
- Run `scripts/e2e-paste-removed.mjs` on preview once the branch is there.
- A pending draft made before the deploy has no `note_risks_missing` and shows none until it is redrafted or expires.
