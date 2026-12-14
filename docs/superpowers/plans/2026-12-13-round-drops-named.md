# Nothing Leaves a Brief Unseen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before an import or an approve is pressed, the builder sees by name every queued item and every unsettled open risk the paste or the drafted round takes out of the brief.

**Architecture:** One pure function, `removedFromBrief` in `lib/brief/removed.ts`, compares the live brief with the brief that would be saved and says what left. The paste preview (`lib/brief/paste-preview.ts`) turns its answer into two new warning lines; the round draft (`lib/rounds/asked-for.ts`) turns it into the `AskedFor` lists the approval email and the Review page show. Settlement comes from the notes the payload folds, never from the model.

**Tech Stack:** TypeScript, Next.js App Router, vitest (jsdom for the two component tests), React Testing Library.

**Spec:** `docs/superpowers/plans/2026-12-13-next-session-proposal.md`, track 5. Background: `docs/project-setup-json.md`, `docs/superpowers/specs/2026-12-03-round-draft-approve-design.md`.

## What exists today (read 2026-12-13; do not rebuild)

- **Whole-brief paste, decisions:** covered. `removedDecisionTopics` (`lib/brief/patch.ts`) feeds the `rewrite` preview line, `copy.brief.wholeRewriteRemoves`. Queued items and open risks a whole brief leaves out: not checked at all.
- **Patch paste by hand:** the `changes` line gives counts only ("1 queued item dropped"), no names.
- **Round draft, queued items:** `AskedFor.queued_dropped` already lists every queued text that left, in full, in the email under "Queued items dropped". It also lists an item that only moved to `shipped`.
- **Round draft, open risks:** `AskedFor.risks_settled` already lists every risk that left, in full, but under the label "Risks settled", whether or not anything settled it. This is the v74 gap: the builder-picks risk was shown as settled.
- **Review page** (`app/rounds/[id]/page.tsx`): shows the stored email text (`approvalPageText`), so it has what the email has. When the draft has no email it shows `preview_lines` only: counts, no names.
- **The brief has no "settled" state.** A risk is settled by leaving the brief. The only record of settlement is `risks_resolved` on a brief note (`BriefNote`, `lib/brief/risks.ts`). A paste folds exactly the notes in its stamp (`_prep_stamp.note_ids`).
- **Identity** in a patch is `matchKey` (`lib/brief/patch.ts`, private today): lower case, punctuation and whitespace removed.
- **French:** none to write. `lib/copy.ts` is English only; `lib/copy-maker.ts` says "Builder-only screens stay English". The paste preview, the approval email and the Review page are builder-only.
- **`PERSIST_BUSTER`:** no bump. Only `approval`, `currentUser` and `projects` are persisted (`lib/query/persist.ts`); `AskedFor` is in none of them.

## Global Constraints

- **Definition of "removed".** Keys are `matchKey(text)`; a text whose key is empty is compared by its exact text.
  - A **queued item** of the live brief is removed when the brief to be saved has no queued item with the same key **and** no shipped item (any batch) with the same key. An item that moved to `shipped` is not removed.
  - An **open risk** of the live brief is removed when the brief to be saved has no open risk with the same key **and** no folded note settles it. A change of owner is not a removal.
  - A risk is **settled** when its key equals the key of a `risks_resolved` text on a note whose id is in the payload's `_prep_stamp.note_ids`. An unstamped paste folds no note, so it settles nothing. A note written after the prep (not in the stamp) settles nothing.
  - A removed item is named by its text as the live brief stores it, whole, never shortened. Queued items and risks have no shorter title, and at v74 the loss was inside one risk's text.
- **Naming, not blocking.** No import and no approve is refused, and nothing is restored. `restoreLocksOnPaste` and the lock lines stay as they are.
- **Cap (approval email only):** `DROP_LIST_CAP = 10` items per list, then one more bullet from `copy.rounds.approval.dropsMore(n)`. The paste preview and the Review page are not capped.
- **Copy, all in `lib/copy.ts`, English only, exact text:**
  - `copy.brief.removesQueued(items)`: `Removes 2 queued items that did not ship: "A", "B"` (singular: `Removes 1 queued item that did not ship: "A"`)
  - `copy.brief.removesRisks(items)`: `Removes 2 open risks that no folded note settles: "A", "B"` (singular: `Removes 1 open risk that no folded note settles: "A"`)
  - `copy.rounds.approval.askedLabels.queued_dropped`: `Queued items dropped (not shipped)`
  - `copy.rounds.approval.askedLabels.risks_settled`: `Risks settled by a note`
  - `copy.rounds.approval.askedLabels.risks_dropped`: `Open risks dropped (no note settles them)`
  - `copy.rounds.approval.dropsLine(risks, queued)`: `Approving takes out of the brief: 1 open risk that no note settles, 2 queued items that did not ship. They are listed below.` Only the parts with a count above 0 appear, joined by `, `; singular and plural as shown.
  - `copy.rounds.approval.dropsMore(n)`: `and 3 more, listed on the Review page`
  - `copy.rounds.page.dropsHeading`: `Approving takes these out of the brief`
  - `copy.rounds.page.dropsRisks`: `Open risks no note settles`
  - `copy.rounds.page.dropsQueued`: `Queued items that did not ship`
- The approval email goes to the builder, so `lib/agent/outbound-rules.ts` (maker invitations) does not bind it. The new lines still carry no praise and no word about time.
- No real maker word in any test. `lib/rounds/__tests__/fixtures/real-round.ts` is not edited.
- Work only in `/Users/nico/src/ibuild4you/.worktrees/round-drops-named`. Never read `.env*` files (except `.tpl`), keys or credentials.
- Every commit message ends with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Do not push.

## Review Focus

1. A draft stored before this change has no `risks_dropped` and holds every departed risk in `risks_settled`: the Review page and `roundDrops` read a missing list as empty and do not crash (Task 3, Task 4).
2. A note settles half a risk and the patch drops the risk without adding the rest: the risk is still named, in full, under "Risks settled by a note", so the builder can see what went (Task 3).
3. A pasted whole brief whose `queued`, `open_risks` or `shipped` is the wrong type: no crash, read as empty, so every live item is named (Task 1, Task 2).
4. A queued item or risk reworded only in case, punctuation or spacing is not removed; a real rewording is (Task 1).
5. A note that settles a risk but is not in the payload's stamp does not hide that risk (Task 1, Task 2).

---

### Task 1: The shared comparison, `removedFromBrief`

**Files:**
- Create: `lib/brief/removed.ts`
- Modify: `lib/brief/patch.ts` (export `matchKey`; no other change)
- Test: `lib/brief/__tests__/removed.test.ts`

**Interfaces:**
- Produces:

```ts
export type BriefRemovals = {
  decisions: string[] // topics, exactly removedDecisionTopics(live, next)
  queued: string[] // live texts: gone from queued and not in shipped
  open_risks: string[] // live texts: gone and not settled
  risks_settled: string[] // live texts: gone and settled by a folded note
}
// `next` may be untrusted pasted JSON: its lists are read through
// normalizeQueued, normalizeRisks and normalizeShipped. `settled` is risk texts.
export function removedFromBrief(live: BriefContent | null, next: BriefContent, settled?: string[]): BriefRemovals
// The risks_resolved texts (resolvedText) of the notes whose id is in noteIds.
export function settledRiskTexts(notes: BriefNote[] | undefined, noteIds: string[] | undefined): string[]
```

- [ ] **Step 1: Write the failing tests** in `lib/brief/__tests__/removed.test.ts`

```ts
import { describe, expect, it } from 'vitest'
import { removedFromBrief, settledRiskTexts } from '../removed'
import type { BriefContent, BriefNote } from '@/lib/types'

const live: BriefContent = {
  problem: 'p', target_users: 't', features: ['f1'], constraints: '', additional_context: '',
  decisions: [{ topic: 'Hosting', decision: 'Vercel' }, { topic: 'Billing', decision: 'Stripe' }],
  open_risks: ['Slow imports?', { text: 'Who picks the colours', owner: 'builder' }],
  queued: ['Add a timer', 'Bigger letters'],
  shipped: [{ date: '2026-11-01', items: ['Level one'] }],
}
const note = (id: string, resolved: BriefNote['risks_resolved']): BriefNote =>
  ({ id, session_id: null, created_at: '', folded_at: null, text: '', decisions: [], risks_added: [], risks_resolved: resolved, lock_reversals: [] }) as BriefNote

describe('removedFromBrief', () => {
  it('nothing is removed from an unchanged brief, or when there is no live brief', () => {
    const none = { decisions: [], queued: [], open_risks: [], risks_settled: [] }
    expect(removedFromBrief(live, live)).toEqual(none)
    expect(removedFromBrief(null, live)).toEqual(none)
  })
  it('names a queued item and a risk left out, by their stored text', () => {
    const next = { ...live, queued: ['Add a timer'], open_risks: ['Slow imports?'] }
    const r = removedFromBrief(live, next)
    expect(r.queued).toEqual(['Bigger letters'])
    expect(r.open_risks).toEqual(['Who picks the colours'])
    expect(r.risks_settled).toEqual([])
  })
  it('a queued item that moved to shipped is not removed', () => {
    const next = { ...live, queued: ['Add a timer'], shipped: [{ date: '2026-12-01', items: ['bigger letters.'] }] }
    expect(removedFromBrief(live, next).queued).toEqual([])
  })
  it('a risk a folded note settles is settled, not removed', () => {
    const next = { ...live, open_risks: [] }
    const r = removedFromBrief(live, next, ['slow imports'])
    expect(r.risks_settled).toEqual(['Slow imports?'])
    expect(r.open_risks).toEqual(['Who picks the colours'])
  })
  it('case, punctuation and an owner change are not a removal; a rewording is', () => {
    const next = { ...live, queued: ['add a timer!', 'Larger letters'], open_risks: [{ text: 'slow imports', owner: 'maker' as const }, 'Who picks the colours'] }
    const r = removedFromBrief(live, next)
    expect(r.queued).toEqual(['Bigger letters'])
    expect(r.open_risks).toEqual([])
  })
  it('wrong-typed lists in the next brief read as empty, so everything live is named', () => {
    const next = { ...live, queued: 'x', open_risks: { a: 1 }, shipped: 7 } as unknown as BriefContent
    const r = removedFromBrief(live, next)
    expect(r.queued).toEqual(['Add a timer', 'Bigger letters'])
    expect(r.open_risks).toEqual(['Slow imports?', 'Who picks the colours'])
  })
  it('decisions are what removedDecisionTopics gives', () => {
    expect(removedFromBrief(live, { ...live, decisions: [{ topic: 'hosting', decision: 'x' }] }).decisions).toEqual(['Billing'])
  })
})

describe('settledRiskTexts', () => {
  const notes = [note('n1', [{ text: 'Slow imports?', resolution: 'Fine' }]), note('n2', ['Who picks the colours'])]
  it('reads only the notes the stamp folds', () => {
    expect(settledRiskTexts(notes, ['n1'])).toEqual(['Slow imports?'])
    expect(settledRiskTexts(notes, ['n1', 'n2'])).toEqual(['Slow imports?', 'Who picks the colours'])
  })
  it('no notes or no stamp settles nothing', () => {
    expect(settledRiskTexts(undefined, ['n1'])).toEqual([])
    expect(settledRiskTexts(notes, undefined)).toEqual([])
  })
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/brief/__tests__/removed.test.ts`
Expected: FAIL, cannot resolve `../removed`.

- [ ] **Step 3: Implement**

In `lib/brief/patch.ts` add `export` to `function matchKey`. In `lib/brief/removed.ts` write the two functions. The key of a text is `matchKey(text) || '\0' + text` (the convention `uniqueByKey` in `patch.ts` already uses). Read both briefs' lists through `normalizeQueued`, `normalizeRisks`, `normalizeShipped`; `decisions` is `removedDecisionTopics(live, next)` when `next.decisions` is a list or absent, else `[]`. A file comment states the definition of "removed" from Global Constraints.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/brief/__tests__/removed.test.ts lib/brief/__tests__/patch.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/brief/removed.ts lib/brief/patch.ts lib/brief/__tests__/removed.test.ts
git commit -m "feat: one comparison for what a paste takes out of a brief"
```

---

### Task 2: The paste preview names removed queued items and risks

**Files:**
- Modify: `lib/brief/paste-preview.ts`, `lib/copy.ts` (next to `wholeRewriteRemoves`), `components/builder/FerryDesk.tsx`, `components/builder/BuilderProjectView.tsx` (the `<FerryDesk` call near line 1160)
- Test: `lib/brief/__tests__/paste-preview.test.ts`, `components/builder/__tests__/FerryDesk.test.tsx`

**Interfaces:**
- Consumes: `removedFromBrief`, `settledRiskTexts` (Task 1).
- Produces:
  - `PastePreviewLine['id']` gains `'removed-queued' | 'removed-risks'`; both lines have `warn: true` and no `PasteWarningKind` (like `rewrite`: they are a forecast, the import raises nothing for them, so `splitImportWarnings` does not change).
  - `pastePreview(pasteValue, briefContent, briefVersion = null, sessionMode?, notes: BriefNote[] = [])`.
  - `pastePreviewLines` (used by round drafts) never returns the two new lines: a draft lists the same items through `AskedFor` (Task 3), with settlement known.
  - `FerryDesk` prop `unfoldedNotes?: BriefNote[]`.
  - `copy.brief.removesQueued(items: string[])`, `copy.brief.removesRisks(items: string[])`, text as in Global Constraints.

- [ ] **Step 1: Write the failing tests**

Add to `lib/brief/__tests__/paste-preview.test.ts` (it has `liveBrief`, `wholePaste`, `patchPaste`, `ids`, and `stamp` with `note_ids: []`):

```ts
describe('pastePreview removed queued items and risks', () => {
  const live = liveBrief({ queued: ['Add a timer', 'Bigger letters'], open_risks: ['Slow imports', 'Builder picks: a, b'] })
  const noteStamp = { brief_version: 4, note_ids: ['n1'] }
  const n1 = { id: 'n1', risks_resolved: [{ text: 'Slow imports', resolution: 'Fine' }] } as unknown as BriefNote

  it('a whole brief names each queued item and unsettled risk it leaves out', () => {
    const r = pastePreview(wholePaste({ ...live, queued: ['Add a timer'], open_risks: ['Slow imports'] }), live, 4)
    expect(r.lines).toContainEqual({ id: 'removed-queued', warn: true, text: copy.brief.removesQueued(['Bigger letters']) })
    expect(r.lines).toContainEqual({ id: 'removed-risks', warn: true, text: copy.brief.removesRisks(['Builder picks: a, b']) })
    expect(r.lines.find((l) => l.id === 'removed-risks')?.text).toBe(
      'Removes 1 open risk that no folded note settles: "Builder picks: a, b"'
    )
  })
  it('a queued item moved to shipped and a risk settled by a stamped note are not named', () => {
    const next = { ...live, queued: ['Add a timer'], shipped: [{ date: '2026-12-01', items: ['Bigger letters'] }], open_risks: ['Builder picks: a, b'] }
    const paste = JSON.stringify({ _prep_stamp: noteStamp, brief: next })
    expect(ids(pastePreview(paste, live, 4, undefined, [n1]).lines)).not.toContain('removed-queued')
    expect(ids(pastePreview(paste, live, 4, undefined, [n1]).lines)).not.toContain('removed-risks')
  })
  it('a note outside the stamp, or an unstamped paste, settles nothing', () => {
    const next = { ...live, open_risks: ['Builder picks: a, b'] }
    expect(pastePreview(wholePaste(next), live, 4, undefined, [n1]).lines).toContainEqual(
      { id: 'removed-risks', warn: true, text: copy.brief.removesRisks(['Slow imports']) })
    expect(ids(pastePreview(wholePaste(next, false), live, 4, undefined, [n1]).lines)).toContain('removed-risks')
  })
  it('a patch that drops by name is named too', () => {
    const r = pastePreview(patchPaste({ drop: { queued: ['bigger letters'], open_risks: ['builder picks a b'] } }), live, 4)
    expect(r.lines).toContainEqual({ id: 'removed-queued', warn: true, text: copy.brief.removesQueued(['Bigger letters']) })
    expect(r.lines).toContainEqual({ id: 'removed-risks', warn: true, text: copy.brief.removesRisks(['Builder picks: a, b']) })
  })
  it('a whole brief with a wrong-typed queued list names every live queued item and does not throw', () => {
    const r = pastePreview(wholePaste({ ...live, queued: 'x' }), live, 4)
    expect(r.lines).toContainEqual({ id: 'removed-queued', warn: true, text: copy.brief.removesQueued(['Add a timer', 'Bigger letters']) })
  })
  it('adds no warning kind, and the round drafts do not get the lines', () => {
    const paste = wholePaste({ ...live, queued: [], open_risks: [] })
    expect(pastePreview(paste, live, 4).warnings?.kinds).toEqual([])
    expect(ids(pastePreviewLines(paste, live, 4))).not.toContain('removed-queued')
    expect(ids(pastePreviewLines(paste, live, 4))).not.toContain('removed-risks')
  })
})
```

(Import `BriefNote` from `@/lib/types`.)

Add to `components/builder/__tests__/FerryDesk.test.tsx`, beside the `paste-rewrite` tests and using that file's own render helper and live brief fixture (give the live brief `queued: ['Add a timer']` and `open_risks: ['Slow imports']` through the helper's override):

```ts
it('names a queued item and a risk a whole brief leaves out, before Import', () => {
  // render with a pasted whole brief equal to the live brief minus queued and open_risks
  expect(screen.getByTestId('paste-removed-queued').textContent).toBe('Removes 1 queued item that did not ship: "Add a timer"')
  expect(screen.getByTestId('paste-removed-risks').textContent).toBe('Removes 1 open risk that no folded note settles: "Slow imports"')
})
it('does not name a risk a stamped unfolded note settles', () => {
  // same paste with _prep_stamp.note_ids ['n1'] and unfoldedNotes=[{ id: 'n1', risks_resolved: ['Slow imports'] }]
  expect(screen.queryByTestId('paste-removed-risks')).toBeNull()
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/brief/__tests__/paste-preview.test.ts components/builder/__tests__/FerryDesk.test.tsx`
Expected: FAIL, `copy.brief.removesQueued` is not a function.

- [ ] **Step 3: Implement**

- `lib/copy.ts`: the two functions, quoting each item as `wholeRewriteRemoves` does.
- `lib/brief/paste-preview.ts`: thread `notes` from `pastePreview` to `buildPreview`. `const settled = settledRiskTexts(notes, payload.stamp?.note_ids)`. In the patch branch, after the `locks` line: `removedFromBrief(live, content, settled)`. In the whole branch, inside `if (live && next)`, after the `rewrite` line: `removedFromBrief(live, next, settled)`. In both, push `removed-queued` then `removed-risks` when the list is not empty, with no kind. `pastePreviewLines` filters out the two ids as well as `AFTER_SAVE_LINE_IDS` (a second constant with a comment saying why), and keeps its three-argument signature.
- `FerryDesk.tsx`: the `unfoldedNotes` prop, passed as the fifth argument of `pastePreview` and added to the `useMemo` dependencies. The existing `preview.lines.map` renders the lines; no layout change.
- `BuilderProjectView.tsx`: `unfoldedNotes={briefNotes?.notes}` on `<FerryDesk`.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/brief components/builder lib/builder lib/rounds`
Expected: PASS. A pre-existing test that drops a queued item or a risk and asserts the exact set of preview lines gets the new line added to its expectation; no assertion is weakened.

- [ ] **Step 5: Commit**

```bash
git add lib/brief/paste-preview.ts lib/copy.ts components/builder/FerryDesk.tsx components/builder/BuilderProjectView.tsx lib/brief/__tests__/paste-preview.test.ts components/builder/__tests__/FerryDesk.test.tsx
git commit -m "feat: the paste preview names removed queued items and unsettled risks"
```

---

### Task 3: A drafted round separates dropped from settled, and the approval email says so

**Files:**
- Create: `lib/rounds/drops.ts`
- Modify: `lib/rounds/types.ts` (`AskedFor`), `lib/rounds/asked-for.ts`, `lib/rounds/validate.ts`, `lib/rounds/draft.ts` (the `validateSubmission` call in `makeDraft`), `lib/rounds/approval-email.ts`, `lib/copy.ts` (`rounds.approval`), `docs/data-model.md` (the `round_drafts` line, where it describes `asked_for`)
- Test: `lib/rounds/__tests__/drops.test.ts`, `asked-for.test.ts`, `validate.test.ts`, `approval-email.test.ts`, `real-round.test.ts`

**Interfaces:**
- Consumes: `removedFromBrief`, `settledRiskTexts` (Task 1).
- Produces:
  - `AskedFor` gains `risks_dropped: string[]` (fourteen lists). Meanings: `queued_dropped` = `removedFromBrief(...).queued`; `risks_dropped` = `.open_risks`; `risks_settled` = `.risks_settled`. Every other list is computed as today.
  - `diffBriefs(live, next, settled: string[] = [])`, `deriveAskedFor(live, patch, settled: string[] = [])`.
  - `validateSubmission` args gain `settledRisks?: string[]` (default `[]`), passed to both the patch and the rewrite path. `draft.ts` passes `settledRiskTexts(prep.notes, prep.stamp.note_ids)`.
  - `lib/rounds/drops.ts` (no server-only import; the client page uses it):

```ts
export const DROP_LIST_CAP = 10
// The first `cap` items, then `more(n)` as one last item when n = items.length - cap > 0.
export function capList(items: string[], cap: number, more: (n: number) => string): string[]
// The two lists a draft takes out of the brief unanswered. A missing list or a null asked_for reads as empty.
export function roundDrops(askedFor: Partial<AskedFor> | null | undefined): { risks: string[]; queued: string[] }
```

  - Copy: `askedLabels` (three texts), `dropsLine`, `dropsMore`, as in Global Constraints.

- [ ] **Step 1: Write the failing tests**

`lib/rounds/__tests__/drops.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { DROP_LIST_CAP, capList, roundDrops } from '../drops'

const more = (n: number) => `and ${n} more`
describe('capList', () => {
  it('leaves a list at the cap alone', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `q${i}`)
    expect(capList(ten, DROP_LIST_CAP, more)).toEqual(ten)
  })
  it('cuts past the cap and says how many more', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `q${i}`)
    expect(capList(twelve, DROP_LIST_CAP, more)).toEqual([...twelve.slice(0, 10), 'and 2 more'])
  })
})
describe('roundDrops', () => {
  it('reads the two lists', () => {
    expect(roundDrops({ risks_dropped: ['r'], queued_dropped: ['q'], risks_settled: ['s'] })).toEqual({ risks: ['r'], queued: ['q'] })
  })
  it('a draft stored before risks_dropped existed, or with no asked_for, has empty lists', () => {
    expect(roundDrops({ queued_dropped: ['q'], risks_settled: ['s'] })).toEqual({ risks: [], queued: ['q'] })
    expect(roundDrops(null)).toEqual({ risks: [], queued: [] })
  })
})
```

`asked-for.test.ts` (its `live` has risks `'Will the tablets cope?'`, `'Who records the sounds?'` and queued `'Add sound effects'`):

```ts
it('a dropped risk no note settles is dropped, not settled', () => {
  const asked = deriveAskedFor(live, { drop: { open_risks: ['who records the sounds'] } })
  expect(asked.risks_dropped).toEqual(['Who records the sounds?'])
  expect(asked.risks_settled).toEqual([])
})
it('a dropped risk a folded note settles is settled, still by its full text', () => {
  const asked = deriveAskedFor(live, { drop: { open_risks: ['who records the sounds'] } }, ['Who records the sounds?'])
  expect(asked.risks_settled).toEqual(['Who records the sounds?'])
  expect(asked.risks_dropped).toEqual([])
})
it('a queued item dropped and added to shipped is not listed as dropped', () => {
  const asked = deriveAskedFor(live, { drop: { queued: ['Add sound effects'] }, shipped: [{ date: '2026-12-01', items: ['Add sound effects'] }] })
  expect(asked.queued_dropped).toEqual([])
  expect(asked.shipped_added).toEqual(['2026-12-01: Add sound effects'])
})
it('a rewrite that leaves a queued item and a risk out names both', () => {
  const d = diffBriefs(live, { ...live, queued: [], open_risks: ['Will the tablets cope?'] })
  expect(d.queued_dropped).toEqual(['Add sound effects'])
  expect(d.risks_dropped).toEqual(['Who records the sounds?'])
})
```

Update in the same file: the "empty lists" test gains `risks_dropped: []` (and its title says fourteen); `'drops are listed by what they removed'` and `'a risk dropped and added again reworded is settled once'` assert the same texts under `risks_dropped`, with `risks_settled` `[]`.

`validate.test.ts`: one test that `validateSubmission({ ..., input: { brief_patch: { drop: { open_risks: ['Will the tablets cope?'] } }, welcome_message: welcome }, settledRisks: ['Will the tablets cope?'] })` gives `askedFor.risks_settled` `['Will the tablets cope?']` and `risks_dropped` `[]`, and without `settledRisks` the reverse.

`real-round.test.ts` line 104: the expectation's key becomes `risks_dropped` and `risks_settled` is `[]` (that test passes no notes). The fixture file is not edited.

`approval-email.test.ts` (add `risks_dropped: []` to `emptyAskedFor`; put `risks_dropped` in the order test between `risks_reassigned` and `risks_settled`):

```ts
it('names a dropped risk and a dropped queued item, and says so before the lists', () => {
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: ['Builder picks: a, b'], queued_dropped: ['Add a timer', 'Bigger letters'] } }) }))
  const line = 'Approving takes out of the brief: 1 open risk that no note settles, 2 queued items that did not ship. They are listed below.'
  expect(text).toContain(line)
  expect(text.indexOf(line)).toBeLessThan(text.indexOf(approval.newFrom('Danny')))
  expect(text).toContain(`${approval.askedLabels.risks_dropped}\n\n- Builder picks: a, b`)
  expect(text).toContain(`${approval.askedLabels.queued_dropped}\n\n- Add a timer\n- Bigger letters`)
})
it('has no such line when nothing is dropped, and names only the kind that is', () => {
  expect(buildApprovalEmail(input()).text).not.toContain('Approving takes out of the brief')
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, queued_dropped: ['Add a timer'] } }) }))
  expect(text).toContain('Approving takes out of the brief: 1 queued item that did not ship. They are listed below.')
})
it('caps each dropped list at ten and says how many more', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `Queued ${i + 1}`)
  const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, queued_dropped: twelve } }) }))
  expect(text).toContain('- Queued 10\n- and 2 more, listed on the Review page')
  expect(text).not.toContain('Queued 11')
  expect(text).toContain('12 queued items that did not ship')
})
```

(Match the name `input()` gives the maker; use that name in `approval.newFrom`.)

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds`
Expected: FAIL: `../drops` not found; `risks_dropped` missing from `AskedFor`.

- [ ] **Step 3: Implement**

- `types.ts`: add `risks_dropped` after `risks_reassigned`, fix the three comments and the count in the block comment.
- `asked-for.ts`: one `removedFromBrief(live, next, settled)` call replaces the two `notIn` calls for `queued_dropped` and `risks_settled` and fills `risks_dropped`. `new_queued` and `new_risks` stay as they are.
- `validate.ts`, `draft.ts`: thread `settledRisks` as in Interfaces.
- `drops.ts`: as in Interfaces.
- `copy.ts`: the labels (`satisfies Record<keyof AskedFor, string>` forces `risks_dropped`), `dropsLine`, `dropsMore`.
- `approval-email.ts`: `ASKED_ORDER` gets `'risks_dropped'` between `'risks_reassigned'` and `'risks_settled'`. After the first line (and after the two rewrite paragraphs when there are any), push `approval.dropsLine(risks.length, queued.length)` when `roundDrops(draft.asked_for)` has anything; the counts are the uncapped ones. In the list loop, `queued_dropped` and `risks_dropped` go through `capList(items, DROP_LIST_CAP, approval.dropsMore)` before `bullets`; no other list is capped.
- `docs/data-model.md`: one sentence on `risks_dropped` and the two changed meanings.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds lib/brief app/api/rounds`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds lib/copy.ts docs/data-model.md
git commit -m "feat: the approval email names what a round drops unanswered"
```

---

### Task 4: The Review page lists every dropped item, and the branch is verified

**Files:**
- Modify: `app/rounds/[id]/page.tsx`, `lib/copy.ts` (`rounds.page`)
- Test: `app/rounds/[id]/__tests__/page.test.tsx`

**Interfaces:**
- Consumes: `roundDrops` (Task 3); `copy.rounds.page.dropsHeading`, `dropsRisks`, `dropsQueued` (Global Constraints).
- Produces: a box with `data-testid="round-drops"`, above the email text box, shown for a draft in any state when either list is not empty. Heading, then for each non-empty list its label and a `<ul>` of the full texts, uncapped. Amber warning style as the stale version line on the Brief tab uses; nothing else on the page moves.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx` (it has `pendingDraft`, `answer`, `renderPage`)

```ts
it('names every dropped risk and queued item above the buttons, past the email cap', async () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `Queued ${i + 1}`)
  answer(200, { ...pendingDraft, draft: { ...pendingDraft.draft, asked_for: { risks_dropped: ['Builder picks: a, b'], queued_dropped: twelve, risks_settled: ['Settled one'] } } })
  renderPage()
  const box = await screen.findByTestId('round-drops')
  expect(box.textContent).toContain(t.dropsHeading)
  expect(box.textContent).toContain('Builder picks: a, b')
  expect(box.textContent).toContain('Queued 12')
  expect(box.textContent).not.toContain('Settled one')
  expect(screen.getByText(t.approveButton)).toBeTruthy()
})
it('shows no such box when nothing is dropped, or for a draft stored without the lists', async () => {
  answer(200, pendingDraft)
  renderPage()
  await screen.findByText(t.approveButton)
  expect(screen.queryByTestId('round-drops')).toBeNull()
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run "app/rounds/[id]/__tests__/page.test.tsx"`
Expected: FAIL, no element with test id `round-drops`.

- [ ] **Step 3: Implement** the three copy strings and the box in `RoundBody`, from `roundDrops(draft.asked_for)`.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run "app/rounds/[id]/__tests__/page.test.tsx"`
Expected: PASS.

- [ ] **Step 5: Verify the whole branch**, in this order (build first: a fresh worktree has no `.next/types`)

```bash
export NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1
npm run build
npm run type-check
npm run lint
npm test
```

Expected: all four exit 0. A `next/font` error in `app/layout.tsx` during the build is a failed font fetch: run the build again.

- [ ] **Step 6: Commit**

```bash
git add "app/rounds/[id]/page.tsx" "app/rounds/[id]/__tests__/page.test.tsx" lib/copy.ts
git commit -m "feat: the Review page lists what a round takes out of the brief"
```

## Left for after merge (not tasks)

- `docs/changelog.md` entry at session end; a Watch line in `CLAUDE.md`: the first real round that drops a risk shows it under "Open risks dropped (no note settles them)".
- A pending draft made before the deploy keeps its old email (every departed risk under "Risks settled") until it expires or is redrafted.

## Changed during execution (2026-12-13)

The code differs from the text above in these places. The code is right.

- **Copy.** The whole-branch review showed that "that did not ship" states something a text comparison cannot know: on the repo's real round a queued item shipped under longer wording and a risk was only reworded, and both are named as removed. The strings now say "not found in shipped" and "(a reworded one counts)", the count line ends "Listed below; an item that was only reworded is listed too.", and the Review page has a hint line, `copy.rounds.page.dropsHint`. The exact strings are in `lib/copy.ts`.
- **Malformed input.** `removedFromBrief` passes on only decision entries with a string topic. `settledRiskTexts` reads notes through `normalizeResolvedRisks`. `makeDraft` reads the settled risks before the model call.
- **A paste whose `decisions` is not a list** still gets the removed-queued and removed-risks lines.
- **Old drafts.** A draft stored before this change has no `risks_dropped` key; `roundDrops` reads its `risks_settled` as dropped, so the Review page never says a note settled them.

Not built, for a ruling: the curator is not told to reuse a queued item's text when it ships or to leave a reworded risk in place; and when a note settles part of a risk, nothing checks that the rest (the note's `risks_added`) reaches the next brief.
