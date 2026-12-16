# A Short Round Email and a Review Page That Opens the Same Way: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The approval email is at most 240 words: the curator's summary, the counts line, one short sentence per removed open risk or queued item (each a link to that item on the Review page), the concern count with the first concern, the maker's first question, and two buttons. The Review page opens with the same block, Approve and Dismiss right under it, and everything else in sections that start closed.

**Architecture:** One new pure module, `lib/rounds/round-top.ts`, turns a stored draft into the short block (summary, counts line, removed lines, concerns, first question). The email (`buildApprovalEmail`) renders it as text and the Review page renders it as JSX, so they cannot disagree. The curator gets one new optional tool property, `removed_items` (`{ text, reason }[]`). `validateSubmission` matches it by `matchKey` against the items the app already lists as removed and returns only the matches. `draftRound` stores them on the draft as `removed_reasons`, never in the payload. The page stops reading the stored email text. It builds everything from the draft's fields, so a draft stored before this change renders the new way with the 12-word fallback.

**Tech Stack:** TypeScript, Next.js App Router, vitest (jsdom for the page test), React Testing Library, Playwright for the preview check.

**Spec:** `docs/superpowers/specs/2026-12-16-short-round-email-design.md` (agreed with Nico; its rulings are not changed here). Goes before `docs/superpowers/plans/2026-12-15-note-risks-reach-brief.md`; the last section of this plan says what in that plan's Task 4 must be redone.

## What the code does today (read 2026-12-16; the six questions the brief asked)

1. **Where the Review page gets its content.** Both sources. `app/rounds/[id]/page.tsx` renders:
   - an amber `RoundDrops` box from the draft's fields: `roundDrops(draft.asked_for)` (`lib/rounds/drops.ts`), uncapped;
   - under it, the stored email text, `draft.email.text`, passed through `approvalPageText` (`lib/rounds/approval-email.ts`), or `draft.preview_lines` when there is no email.
   `approvalPageText` strips the two link paragraphs (a label line and its URL; the page has its own buttons). When the draft drops something, it also strips the `dropsLine` paragraph and the dropped-risks and dropped-queued labels with their lists, because the amber box names them whole and the email caps them at 10. It finds them by exact text, so an older email keeps all of its text.
   **Therefore:** the new page reads nothing from `draft.email.text`. Every part of the old email has a field on the draft (`asked_for`, `payload`, `preview_lines`, `curator_notes`, `memory_updates`, `memory_refused`, `warnings`, `rewrite`, `next_step`, `stamp`, `cost_usd`), except the contested-lock topics, which `draftRound` computes from the live brief and passes only to the email. This plan stores those as `contested_topics` (see Choices). The top block and the closed sections are built from fields. A draft stored before this change has all of those fields but no `removed_reasons`, so it renders the same way, with each removed item cut to its first 12 words. Its long stored email is never shown, re-sent or rewritten. `approvalPageText` is deleted.
2. **Where the email's parts live on a draft.** Summary: `draft.curator_notes.summary_for_builder`. Concerns: `draft.curator_notes.concerns`. Welcome: `JSON.parse(draft.payload).welcome_message`. Counts line: the stored `draft.preview_lines` entry that starts with `Changes: ` (made by `copy.brief.patchPreview` through `pastePreviewLines`). A rewrite has no such line; its counts are `draft.rewrite.counts` and `size_before` / `size_after`. Removed items: `roundDrops(draft.asked_for)`, which is `risks_dropped` (unsettled risks only) and `queued_dropped`, and reads an old draft's `risks_settled` as dropped. Next step: `draft.next_step.kind`. The only new model output is the per-item sentence.
3. **The new curator output.**
   - Name and shape: `removed_items`, an optional array of `{ text: string, reason: string }`, both required within an item. It goes in `SUBMIT_ROUND_TOOL.input_schema.properties`, after `concerns`. `SUBMIT_REWRITE_TOOL` already copies every patch-tool property except `brief_patch` (`answerOutsideBrief` in `lib/rounds/curator.ts`), so it gets the same property with no second edit. The existing test "Everything but the brief is the patch tool's own" checks that.
   - It is kept out of the payload because `validateSubmission` and `validateRewrite` build the payload object field by field (`_payload_type`, `_prep_stamp`, `brief_patch` or `brief`, `welcome_message`, then only `OPTIONAL_CONFIG_FIELDS`). `removed_items` is never copied, so it never reaches the stored payload, the stamped paste, `PUT /api/briefs`, a hand paste or the paste preview. A test pins this. The real-round test's exact payload key list pins it too.
   - Where it is stored: `validateSubmission` returns `removedReasons: RemovedReason[]`, the curator's entries matched by `matchKey` against `[...askedFor.risks_dropped, ...askedFor.queued_dropped]`. Each entry is stored under the app's own stored text, with the reason cleaned to one line and cut at 15 words. `draftRound` stores it as `draft.removed_reasons`. Unmatched entries are dropped there and never stored.
4. **Pins, snapshots and fixtures that change.**
   - `lib/rounds/__tests__/curator.test.ts`: "offers the spec properties" gains `removed_items`. New tests check the property's shape and the new preamble sentence in both modes. The rewrite-tool test ("Everything but the brief is the patch tool's own") passes unchanged and now covers the new property.
   - The sentence goes in `PREAMBLE_OUTRO` (`lib/rounds/curator.ts`), which both preambles share. It does **not** touch `NEXT_CONVO_PROMPT_BODY`, so `lib/agent/__tests__/next-convo-prompt-pin.test.ts` and `lib/agent/__tests__/__snapshots__/prep-prompts-snapshot.test.ts.snap` do not change. If either fails, something else moved: stop.
   - `lib/rounds/__tests__/draft.test.ts` and `lib/rounds/__tests__/rewrite-eval.test.ts` compare the tools and the system prompt with the constants themselves (`toBe` / `toEqual(SUBMIT_REWRITE_TOOL)`, `buildCuratorSystemPrompt(...)`), so they follow with no edit.
   - `lib/rounds/__tests__/real-round.test.ts`: the redacted fixture has no `removed_items`. The schema-fit test still passes (no key outside the schema, every required key present), and the exact payload key list stays as it is. The fixture is not edited: no real word goes back in.
   - The rewrite eval (`lib/rounds/rewrite-eval.ts`, `scripts/eval-round-rewrite.ts`): no code change. Its next run sends the new tool and prompt; the model writes a few more output tokens. Its report does not print the sentences.
   - `lib/rounds/__tests__/approval-email.test.ts` is mostly rewritten (Task 6); `lib/rounds/__tests__/drops.test.ts` loses the `capList` tests; `app/rounds/[id]/__tests__/page.test.tsx` is mostly rewritten (Task 5). `lib/rounds/__tests__/send-approval.test.ts` passes unchanged: its text is an old-shape approve paragraph, which still renders.
   - `scripts/e2e-round-draft.mjs` grades change (Task 7). `scripts/e2e-round-rewrite.mjs` still passes: its only text grade is `characters before`, which the rewrite counts line keeps on purpose. `scripts/e2e-round-cron.mjs` only checks that subject and text are strings.
5. **In-page links land on an open item.** The removed items sit in the open top block (`id="removed-1"`, `removed-2`, …, and `id="removed"` on the block for "and N more"). The concerns link goes to `id="concerns"`, a closed `<details>`. The page fetches the draft after sign-in, so the element does not exist when the browser first reads the fragment, and the native jump does nothing. A new effect in `RoundBody` runs once the draft is in. It reads `window.location.hash`, finds the element, sets `open` on the `<details>` that holds it (or on the element itself), and scrolls it into view. The sign-in redirect now keeps the fragment (`pathname + search + hash`; `safeRedirectPath` accepts `#`), so a reader who must sign in first still lands on the item.
6. **The email's two forms.** The text is built and stored, and the HTML is rebuilt from it by `approvalEmailHtml` at send time (`lib/rounds/send-approval.ts`), as now.
   - **Text form:** a link is a URL on its own line under the line it belongs to. A removed bullet is `- <sentence>` with the URL indented on the next line. The concerns line has its URL on the next line. Each button is a `Label:` line then the URL.
   - **HTML form:** `approvalEmailHtml` turns "a line followed by a line that is only an in-page link of this draft (`/rounds/<id>#…`)" into one link whose text is that line, so each sentence is itself the link. The button label lines are dropped and the URLs labelled, as today, with a third label for the page link.
   - **The 240-word test counts the text form.** A word is a whitespace-separated token that has a letter or a digit and is not a URL. A reader does not read a URL, and the HTML shows none; a bullet `-` or a `·` is not a word.

## Choices made where the spec was open

1. **The caps do not add up to 240 on their own.** At their limits, summary 90 + heading 4 + five 15-word sentences 75 + "and N more" 3 + concerns 28 + first question 30 + button labels 9 = 239, before the counts line (up to about 45 words for a patch that touches every kind). So the email builder has one guard: if the text is over 240 words, it shows one removed item fewer and moves it into "and N more", down to a floor of one item. The spec's "at most 5" stays an upper bound. With one item the rest is at most about 224 words, so the worst-case test passes honestly. On a normal round (the spec's example is about 110 words) the guard never runs.
2. **The counts line.**
   - Patch: the stored preview line after `Changes: `, with every `dropped` read as `removed`.
   - `Changes: none…`: `Nothing in the brief changes.`
   - No such line: absent.
   - Rewrite: `Rewritten: 33,488 characters before, 20,801 after · decisions 95 to 98, features 33 to 3, open risks 17 to 15, queued items 17 to 17, shipped items 125 to 14`. This keeps the phrase `characters before`, which `scripts/e2e-round-rewrite.mjs` grades.
3. **The new field names:** `removed_items` in the tool, `{ text, reason }`. On the draft it is `removed_reasons: RemovedReason[]`, matching the page heading "(the curator's reason for each)".
4. **Matching happens once, at draft time,** in `validateSubmission` (server). The draft stores only matched entries, keyed by the app's exact stored text. Readers then match by exact text and need no `matchKey` in the browser.
5. **Cuts.**
   - A cut adds `…` to the last word kept.
   - The summary is cut at the last whole sentence (ending `.`, `!` or `?`) that fits in 90 words. If even the first sentence is longer, it is cut at 90 words with `…`.
   - An item with no sentence shows its text whole when it has 12 words or fewer, else its first 12 words and `…`.
6. **First question.** Take the last non-blank line of the welcome, strip a leading `- ` or `• `, take its last sentence, and use it if it ends in `?`, cut to 25 words. A welcome that ends in a sign-off after the question has no such line. That is a fair miss: the line is optional.
7. **Concerns line:** `Concerns: 5. First: …`; with one concern, `Concern: …`.
8. **The page shows the summary whole** (the email cuts it at 90 words), **and every removed item** (the email shows at most 5). The rest of the top block matches the email exactly.
9. **The removed list's order:** open risks first, then queued items, each in `asked_for` order. They are numbered from 1 in that order for the anchors.
10. **The page heading** reads "Removed from the brief (the curator's reason for each)" only when at least one item has a curator sentence. An old draft gets "Removed from the brief". Under each item: a small label ("Open risk" or "Queued item") and the stored text in full.
11. **What the email loses, and where it went.**
    - The Brief-tab edit link moves to the page: "Open in the Brief tab to edit", under Approve and Dismiss while the draft is pending.
    - The contested-lock line moves to the page's closed "Directives and settings" section, from the new `contested_topics` field.
    - The welcome's language name ("in French") is not on the page: the page's API does not return the project language. The welcome text itself is there, whole.
12. **Closed sections,** each a native `<details>`, left out when empty, in this order:
    - Decisions (`id="decisions"`)
    - Risks (`risks`)
    - Queued, features and shipped (`queued`)
    - The welcome (`welcome`)
    - Directives and settings (`settings`)
    - All concerns (`concerns`)
    - Memory files (`memory`; names and full new texts)
    - Cost and provenance (`provenance`; what Approve does, the rewrite sizes and counts, the footer)

    A draft without a `risks_dropped` key (stored before it existed) does not also list `risks_settled` under Risks, since `roundDrops` already shows them as removed.
13. **Dead code removed:**
    - `approvalPageText`, `DROP_LIST_CAP`, `capList`;
    - the copy `approval.dropsLine`, `dropsMore`, `newFrom`, `rewriteChanges`, `curatorSummary`;
    - the copy `page.dropsHeading`, `dropsRisks`, `dropsQueued`, `dropsHint`;
    - the `RoundDrops` box.

    `approval.editLabel` stays: an old stored email re-sent by the cron's 15-minute resend still renders its edit link.

## Global Constraints

- **Copy, all in `lib/copy.ts`, English only (builder screens; `lib/copy-maker.ts` line 2), exact text.**
  - `copy.rounds.approval`, new keys:
    - `removedHeading: 'Removed from the brief:'`
    - `removedMore: (n: number) => \`and ${n} more\``
    - `concernsLine: (count: number, first: string) => count === 1 ? \`Concern: ${first}\` : \`Concerns: ${count}. First: ${first}\``
    - `firstQuestion: (name: string, question: string) => \`${name} will be asked first: ${question}\``
    - `pageLabel: 'See the whole round'`
    - `rewriteCountsLine: (before: number, after: number, parts: string[]) => \`Rewritten: ${before.toLocaleString('en-US')} characters before, ${after.toLocaleString('en-US')} after · ${parts.join(', ')}\``
  - `copy.rounds.page`, new keys:
    - `removedHeading: 'Removed from the brief'`
    - `removedHeadingReasons: "Removed from the brief (the curator's reason for each)"`
    - `removedKind: { risk: 'Open risk', queued: 'Queued item' }`
    - `editInBrief: 'Open in the Brief tab to edit'`
    - `sections: { decisions: 'Decisions', risks: 'Risks', queued: 'Queued, features and shipped', welcome: 'The welcome', settings: 'Directives and settings', concerns: (n: number) => \`All concerns (${n})\`, memory: 'Memory files', provenance: 'Cost and provenance' }`
  - Removed in Task 6 (after a grep shows no user): `approval.dropsLine`, `approval.dropsMore`, `approval.newFrom`, `approval.rewriteChanges`, `approval.curatorSummary`, `page.dropsHeading`, `page.dropsRisks`, `page.dropsQueued`, `page.dropsHint`.
- **Numbers** (exported from `lib/rounds/round-top.ts`): `SUMMARY_MAX_WORDS = 90`, `LINE_MAX_WORDS = 25`, `REASON_MAX_WORDS = 15`, `FALLBACK_WORDS = 12`, `REMOVED_EMAIL_CAP = 5`, `EMAIL_MAX_WORDS = 240`.
- **The curator's list never reaches the brief.** It is not in the stored payload, the paste, the preview or `PUT /api/briefs`. A curator sentence is display text only, for an item the app lists. The app's list (`roundDrops`) decides what is listed.
- **Old drafts:**
  - A draft with no `removed_reasons`, no `contested_topics`, or no `risks_dropped` key renders with no crash.
  - Its stored email is never shown on the page, re-sent or rewritten.
  - `approvalEmailHtml` still renders an old-shape text: approve and edit labels, as today.
- Work in a worktree: `git worktree add .worktrees/short-round-email -b short-round-email` from main, and only there. In a worktree, build needs dummy `NEXT_PUBLIC_FIREBASE_*` values (Task 8). Never read `.env*` files (except `.tpl`), keys or credentials. No `op`.
- Every commit message ends with the attribution line the session's system reminder gives. Do not push.

## Review Focus

1. The worst-case email is at most 240 words by the test's own count, and the guard never drops the list below one item (Task 6).
2. `removed_items` is in neither the stored payload nor any paste. An unmatched curator sentence is not stored (Tasks 1, 3).
3. A curator sentence with markup renders as text in the HTML and on the page, and a sentence with a newline stays one line (Tasks 1, 5, 6).
4. A draft stored before this change renders the top block with the 12-word fallback and never shows its stored email text (Task 5).
5. `#removed-N` and `#concerns` land: a closed section opens on its fragment, and the fragment survives sign-in (Task 5).
6. Neither `next-convo-prompt-pin` nor the prep snapshot moved (Task 2).

---

### Task 1: Matching the curator's sentences, `removedReasons`

**Files:**
- Create: `lib/rounds/removed-reasons.ts`
- Modify: `lib/rounds/types.ts`
- Test: `lib/rounds/__tests__/removed-reasons.test.ts` (new)

**Interfaces:**
- Produces, in `types.ts` after `AskedFor`:

```ts
// One removed item's display sentence: the curator's words on what happened to
// an open risk or queued item the app lists as removed (roundDrops). Matched by
// code at draft time; `text` is the live brief's text exactly as asked_for has
// it, `reason` one line of at most REASON_MAX_WORDS words.
export type RemovedReason = { text: string; reason: string }
```

and on `RoundDraft`, after `rewrite`:

```ts
  // The curator's one-line reason for each removed item it wrote one for,
  // matched to the items roundDrops lists. A draft stored before 2026-12-16
  // has none: read a missing one as empty.
  removed_reasons?: RemovedReason[]
  // Topics of locked decisions with a contest waiting on the live brief at
  // draft time. A draft stored before 2026-12-16 has none: read missing as empty.
  contested_topics?: string[]
```

- Produces, in `removed-reasons.ts`:

```ts
export function removedReasons(raw: unknown, listed: string[]): RemovedReason[]
```

- [ ] **Step 1: Write the failing tests** in `lib/rounds/__tests__/removed-reasons.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { removedReasons } from '../removed-reasons'

const listed = ['Will the tablets cope?', 'Add sound effects']

describe('removedReasons', () => {
  it('matches by key and stores the app text, in the order the app lists', () => {
    const raw = [
      { text: 'add sound effects', reason: 'Built on 12/15.' },
      { text: 'Will the tablets cope', reason: 'Reworded as the speed risk.' },
    ]
    expect(removedReasons(raw, listed)).toEqual([
      { text: 'Will the tablets cope?', reason: 'Reworded as the speed risk.' },
      { text: 'Add sound effects', reason: 'Built on 12/15.' },
    ])
  })
  it('ignores a sentence for an item the app does not list', () => {
    expect(removedReasons([{ text: 'Something else', reason: 'Gone.' }], listed)).toEqual([])
  })
  it('leaves an item with no sentence out', () => {
    expect(removedReasons([{ text: 'Add sound effects', reason: 'Built.' }], listed)).toEqual([
      { text: 'Add sound effects', reason: 'Built.' },
    ])
  })
  it('makes a reason one line and cuts it at 15 words', () => {
    const long = Array.from({ length: 20 }, (_, i) => `w${i + 1}`).join(' ')
    const [r] = removedReasons([{ text: 'Add sound effects', reason: `  Built\n\non 12/15 ${long}` }], listed)
    expect(r.reason).toBe('Built on 12/15 w1 w2 w3 w4 w5 w6 w7 w8 w9 w10 w11 w12…')
    expect(r.reason).not.toContain('\n')
  })
  it('keeps markup as text: escaping is the renderer’s job', () => {
    const [r] = removedReasons([{ text: 'Add sound effects', reason: '<b>Built</b>' }], listed)
    expect(r.reason).toBe('<b>Built</b>')
  })
  it('the first sentence for an item wins', () => {
    const raw = [
      { text: 'Add sound effects', reason: 'First.' },
      { text: 'ADD SOUND EFFECTS!', reason: 'Second.' },
    ]
    expect(removedReasons(raw, listed)).toEqual([{ text: 'Add sound effects', reason: 'First.' }])
  })
  it('an empty key compares by exact text', () => {
    expect(removedReasons([{ text: '???', reason: 'x' }], ['!!!'])).toEqual([])
    expect(removedReasons([{ text: '???', reason: 'x' }], ['???'])).toEqual([{ text: '???', reason: 'x' }])
  })
  it('skips malformed input and never throws', () => {
    expect(removedReasons('nope', listed)).toEqual([])
    expect(removedReasons(null, listed)).toEqual([])
    const raw = [null, 42, { text: 'Add sound effects' }, { text: 7, reason: 'x' }, { text: 'Add sound effects', reason: '   ' }]
    expect(removedReasons(raw, listed)).toEqual([])
  })
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/removed-reasons.test.ts`
Expected: FAIL, the module does not exist.

- [ ] **Step 3: Implement** `lib/rounds/removed-reasons.ts`:

```ts
// The curator's one-sentence reason for each open risk or queued item a round
// takes out of the brief, matched to the items the app lists as removed. The
// app decides what is listed (removedFromBrief, through asked_for); a sentence
// is only display text for one of those items. Pure: validate.ts calls it.
import { matchKey } from '@/lib/brief/patch'
import { REASON_MAX_WORDS, cutWords } from './round-top'
import type { RemovedReason } from './types'

// The convention removed.ts uses: an empty key compares by the exact text.
function keyOf(text: string): string {
  return matchKey(text) || `\0${text}`
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

// `raw` is the model's `removed_items`, untrusted. `listed` is the live texts
// the app lists as removed, risks then queued items. Returns one entry per
// listed item that has a sentence, in `listed` order, under the listed text.
export function removedReasons(raw: unknown, listed: string[]): RemovedReason[] {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, string>()
  for (const entry of raw) {
    if (!isPlainObject(entry) || typeof entry.text !== 'string' || typeof entry.reason !== 'string') continue
    const reason = cutWords(entry.reason, REASON_MAX_WORDS)
    if (reason === '') continue
    const key = keyOf(entry.text.trim())
    if (!byKey.has(key)) byKey.set(key, reason)
  }
  const out: RemovedReason[] = []
  const seen = new Set<string>()
  for (const text of listed) {
    const key = keyOf(text)
    const reason = byKey.get(key)
    if (reason === undefined || seen.has(text)) continue
    seen.add(text)
    out.push({ text, reason })
  }
  return out
}
```

`cutWords` and `REASON_MAX_WORDS` live in `round-top.ts`, which Task 4 builds out. Create `lib/rounds/round-top.ts` now with only this much, and Task 4 adds the rest to it:

```ts
// The short top of a drafted round, shared by the approval email and the
// Review page. Pure and free of server-only imports: the page uses it.
export const REASON_MAX_WORDS = 15

// One line: every run of whitespace is one space, trimmed.
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

// The text as one line, cut to `max` words; a cut text ends in "…".
export function cutWords(text: string, max: number): string {
  const words = oneLine(text).split(' ').filter((w) => w !== '')
  if (words.length <= max) return words.join(' ')
  return `${words.slice(0, max).join(' ')}…`
}
```

`lib/brief/patch.ts` is already imported by client code (`paste-preview.ts` → FerryDesk), so importing it here is safe.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds/__tests__/removed-reasons.test.ts && npx tsc --noEmit -p .`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds/removed-reasons.ts lib/rounds/round-top.ts lib/rounds/types.ts lib/rounds/__tests__/removed-reasons.test.ts
git commit -m "feat: match the curator's sentence for each removed item to the app's list"
```

---

### Task 2: The curator's tool and prompt carry `removed_items`

**Files:**
- Modify: `lib/rounds/curator.ts`
- Test: `lib/rounds/__tests__/curator.test.ts`

**Interfaces:**
- Produces: `SUBMIT_ROUND_TOOL.input_schema.properties.removed_items` (and so `SUBMIT_REWRITE_TOOL`'s), not required. `PREAMBLE_OUTRO` gains one sentence at its end.

- [ ] **Step 1: Write the failing tests** in `curator.test.ts`:
  - In "offers the spec properties", add `'removed_items'` to the list.
  - Add to `describe('SUBMIT_ROUND_TOOL')`:

```ts
it('offers removed_items: text and reason per item, optional', () => {
  const p = schema.properties.removed_items as {
    type: string
    items: { properties: Record<string, { type: string }>; required: string[] }
  }
  expect(p.type).toBe('array')
  expect(Object.keys(p.items.properties)).toEqual(['text', 'reason'])
  expect(p.items.required).toEqual(['text', 'reason'])
  expect(schema.required).not.toContain('removed_items')
})
```

  - Add to `describe('rewrite mode')`:

```ts
it('both preambles ask for one short reason per removed item, and the rewrite tool offers the list', () => {
  const sentence =
    'removed_items: for each open risk or queued item this round takes out of the brief, its text as the brief has it and one plain sentence of at most 15 words on what happened to it (reworded, built on a date, merged into another item). The builder reads these; they never go into the brief.'
  expect(CURATOR_PREAMBLE.endsWith(sentence)).toBe(true)
  expect(CURATOR_REWRITE_PREAMBLE.endsWith(sentence)).toBe(true)
  const rewrite = SUBMIT_REWRITE_TOOL.input_schema as { properties: Record<string, unknown> }
  expect(rewrite.properties.removed_items).toEqual(
    (SUBMIT_ROUND_TOOL.input_schema as { properties: Record<string, unknown> }).properties.removed_items
  )
})
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/curator.test.ts`
Expected: FAIL on the three changed or new tests only.

- [ ] **Step 3: Implement** in `lib/rounds/curator.ts`:
  - Append to `PREAMBLE_OUTRO`, one space after `…only when something worth carrying forward changed.`, the exact sentence from the test.
  - After `concerns` in `SUBMIT_ROUND_TOOL.input_schema.properties`:

```ts
      removed_items: {
        type: 'array',
        description:
          'Optional. For each open risk or queued item this round takes out of the brief: its text as the brief has it, and one plain sentence of at most 15 words on what happened to it. Shown to the builder only; never part of the brief.',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The open risk or queued item, copied from the brief' },
            reason: {
              type: 'string',
              description:
                'At most 15 words: what happened to it, such as "Reworded as the new risk on chord shapes." or "Built on 12/15."',
            },
          },
          required: ['text', 'reason'],
        },
      },
```

  - Extend the comment above `SUBMIT_ROUND_TOOL`: "`removed_items` is display text for the builder; validate.ts matches it to the app's own list and never copies it into the payload."

- [ ] **Step 4: Run and check that nothing else moved**

Run: `npx vitest run lib/rounds lib/agent`
Expected: PASS. `next-convo-prompt-pin.test.ts` and `prep-prompts-snapshot.test.ts` pass **unchanged** (no `-u`). If either fails, stop: the sentence landed in the prep body, not the preamble.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds/curator.ts lib/rounds/__tests__/curator.test.ts
git commit -m "feat: the curator writes one short reason for each item a round removes"
```

---

### Task 3: The check matches the sentences, and the draft stores them and the contested topics

**Files:**
- Modify: `lib/rounds/validate.ts`, `lib/rounds/draft.ts`
- Test: `lib/rounds/__tests__/validate.test.ts`, `lib/rounds/__tests__/draft.test.ts`

**Interfaces:**
- Produces:
  - The ok branch of `RoundValidation` gains `removedReasons: RemovedReason[]`.
  - Both paths compute it with `removedReasons(input.removed_items, [...askedFor.risks_dropped, ...askedFor.queued_dropped])`. Make the `askedFor` a local first, then use it in the return.
  - `draftRound` stores `removed_reasons: checked.removedReasons` and `contested_topics: contestedLockTopics(prep.currentBrief)` on the pending draft (not on failed drafts, not in `draftBase`). The email call is unchanged in this task: it still gets `contestedTopics`.

- [ ] **Step 1: Write the failing tests**

`validate.test.ts`, patch path (use the file's `run` helper; `liveBrief` has risk `Will the tablets cope?` and queued `Add sound effects`):

```ts
it('matches the curator reasons to what the patch removes, and keeps them out of the payload', () => {
  const r = run({
    brief_patch: { drop: { open_risks: ['Will the tablets cope?'], queued: ['Add sound effects'] } },
    welcome_message: welcome,
    removed_items: [
      { text: 'will the tablets cope', reason: 'Settled by the speed test.' },
      { text: 'Not in the brief', reason: 'Ignored.' },
    ],
  })
  if (!r.ok) throw new Error(r.message)
  expect(r.removedReasons).toEqual([{ text: 'Will the tablets cope?', reason: 'Settled by the speed test.' }])
  expect(JSON.parse(r.payload)).not.toHaveProperty('removed_items')
  expect(r.payload).not.toContain('Settled by the speed test.')
})
it('lists no reasons when nothing is removed or the list is missing', () => {
  const r = run({ brief_patch: {}, welcome_message: welcome, removed_items: [{ text: 'Add sound effects', reason: 'x' }] })
  if (!r.ok) throw new Error(r.message)
  expect(r.removedReasons).toEqual([])
  const none = run({ brief_patch: {}, welcome_message: welcome })
  if (!none.ok) throw new Error(none.message)
  expect(none.removedReasons).toEqual([])
})
```

Rewrite path (use `base`; the fixture's live risk is `Who records the sounds?`):

```ts
it('a rewrite matches reasons to the risks it leaves out, and a settled risk gets none', () => {
  const input = {
    ...base().input,
    brief: { ...rewrittenBrief, open_risks: [] },
    removed_items: [{ text: 'Who records the sounds?', reason: 'Merged into the voice risk.' }],
  }
  const dropped = validateSubmission(base({ input }))
  if (!dropped.ok) throw new Error(dropped.message)
  expect(dropped.removedReasons).toEqual([{ text: 'Who records the sounds?', reason: 'Merged into the voice risk.' }])
  expect(JSON.parse(dropped.payload)).not.toHaveProperty('removed_items')
  const settled = validateSubmission(base({ input, settledRisks: ['Who records the sounds?'] }))
  if (!settled.ok) throw new Error(settled.message)
  expect(settled.removedReasons).toEqual([])
})
```

`draft.test.ts` (the file's `brief` has risk `Will the tablets cope?`). Add to "draftRound: a valid answer":

```ts
it('stores the matched reasons on the draft, not in its payload', async () => {
  const answer = {
    ...goodAnswer,
    brief_patch: { ...goodAnswer.brief_patch, drop: { open_risks: ['Will the tablets cope?'] } },
    removed_items: [{ text: 'Will the tablets cope?', reason: 'Settled by the speed test.' }],
  }
  await run(answering(answer).client)
  const d = fake.all('round_drafts')[0]
  expect(d.removed_reasons).toEqual([{ text: 'Will the tablets cope?', reason: 'Settled by the speed test.' }])
  expect(d.payload as string).not.toContain('removed_items')
})
```

In the existing contested-lock test (around line 370), add after the email assertion: `expect(fake.all('round_drafts')[0].contested_topics).toEqual(['Colour palette'])`. In the first happy-path test add `expect(d.contested_topics).toEqual([])` and `expect(d.removed_reasons).toEqual([])`.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/validate.test.ts lib/rounds/__tests__/draft.test.ts`
Expected: FAIL on the new assertions (`removedReasons` undefined).

- [ ] **Step 3: Implement** as in Interfaces.
  - In `validate.ts`, a helper beside `curatorNotesOf`:

```ts
// The curator's reasons for the items this round removes, matched to the app's
// own list (risks no note settles, then queued items not shipped). Never in the payload.
function reasonsOf(input: Record<string, unknown>, askedFor: AskedFor): RemovedReason[] {
  return removedReasons(input.removed_items, [...askedFor.risks_dropped, ...askedFor.queued_dropped])
}
```

  - In `draft.ts`: compute `const contestedTopics = contestedLockTopics(prep.currentBrief)` once, use it for the draft field and for the email's `contestedTopics`.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds`
Expected: PASS, `real-round.test.ts` included with no edit.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds/validate.ts lib/rounds/draft.ts lib/rounds/__tests__/validate.test.ts lib/rounds/__tests__/draft.test.ts
git commit -m "feat: a drafted round stores the curator's reason for each removed item"
```

---

### Task 4: The short block, `roundTop`

**Files:**
- Modify: `lib/rounds/round-top.ts`, `lib/copy.ts` (the new `rounds.approval` keys only)
- Test: `lib/rounds/__tests__/round-top.test.ts` (new)

**Interfaces:**
- Produces, in `round-top.ts`:

```ts
export const SUMMARY_MAX_WORDS = 90
export const LINE_MAX_WORDS = 25
export const FALLBACK_WORDS = 12
export const REMOVED_EMAIL_CAP = 5
export const EMAIL_MAX_WORDS = 240
// The prefix copy.brief.patchPreview puts on its counts line.
export const CHANGES_PREFIX = 'Changes: '

export type RemovedLine = {
  n: number // 1-based, risks first then queued; the page anchor is `removed-${n}`
  kind: 'risk' | 'queued'
  text: string // the stored text, whole
  line: string // the curator's reason, or the text cut to FALLBACK_WORDS
  fromCurator: boolean
}
export type RoundTop = {
  summary: string | null // trimmed, whole (the email cuts it)
  counts: string | null
  removed: RemovedLine[] // all of them (the email caps)
  concernCount: number
  firstConcern: string | null // cut to LINE_MAX_WORDS
  firstQuestion: string | null // cut to LINE_MAX_WORDS; null on a reminder round
}
// The page reads drafts from the API, which may lack any field.
export type RoundTopDraft = Partial<
  Pick<RoundDraft, 'payload' | 'preview_lines' | 'asked_for' | 'curator_notes' | 'next_step' | 'rewrite' | 'removed_reasons'>
>
export function cutSentences(text: string, max: number): string
export function countEmailWords(text: string): number
export function lastQuestion(welcome: string): string | null
export function countsLine(draft: RoundTopDraft): string | null
export function removedLines(draft: RoundTopDraft): RemovedLine[]
export function roundTop(draft: RoundTopDraft): RoundTop
```

- [ ] **Step 1: Write the failing tests** in `lib/rounds/__tests__/round-top.test.ts`. Words are generated with `const words = (n: number, w = 'w') => Array.from({ length: n }, (_, i) => \`${w}${i + 1}\`).join(' ')`.
  - `cutSentences`:
    - 30 words in three sentences comes back unchanged (as one line).
    - Ten 10-word sentences ("w1 … w10." ×10) cut at 90 gives exactly nine sentences.
    - One 100-word sentence gives 90 words ending in `…`.
  - `countEmailWords`:
    - `'- One two\n  https://x.y/z\n\n3 decisions · 2 risks'` counts 6 (`-`, `·` and the URL are not words; `3` and `2` are).
  - `lastQuestion`:
    - `'Hi Danny.\n\nShould ear training include 7ths?'` gives `'Should ear training include 7ths?'`.
    - `'Hi. Is it fine? Thanks.'` gives null.
    - `'Hi.\n- Which level first?'` gives `'Which level first?'`.
    - A 40-word question gives 25 words and `…`.
    - `''` gives null.
  - `countsLine`:
    - `{ preview_lines: ['Changes: 4 decisions revised, 2 added · 7 risks added, 6 dropped · 2 queued items added'] }` gives `'4 decisions revised, 2 added · 7 risks added, 6 removed · 2 queued items added'`.
    - `'Changes: none. The notes still fold.'` gives `copy.rounds.approval.nothingChanges`.
    - `'Changes: not evaluated, because the brief moved.'` gives null.
    - No `Changes:` line, or `preview_lines` missing, gives null.
    - A rewrite gives a line that contains `'Rewritten: 33,488 characters before, 20,801 after · decisions 95 to 98'` and ends `'shipped items 125 to 14'`.
    - `copy.brief.patchPreview(summaryWithOneAdded, false).startsWith(CHANGES_PREFIX)` (build a `BriefPatchSummary` with zeros and `decisions_added: 1`, `fields_replaced: []`).
  - `removedLines`:
    - With `asked_for: { risks_dropped: ['R1 …'], queued_dropped: ['Q1'], risks_settled: ['S'] }` and `removed_reasons: [{ text: 'Q1', reason: 'Built on 12/15.' }]`:
      - n 1 is the risk, n 2 the queued item;
      - the risk's `line` is its text cut to 12 words with `…` when it is longer, and whole when it is 12 words or fewer;
      - the queued item's `line` is `'Built on 12/15.'` with `fromCurator: true`;
      - `S` is not listed.
    - An old draft (`asked_for` with no `risks_dropped` key, `risks_settled: ['Old']`) lists `Old` as a risk.
    - A malformed `removed_reasons` entry is ignored.
    - A reason over 15 words is cut again.
  - `roundTop`:
    - A whole draft gives summary, counts, removed, `concernCount: 2`, `firstConcern` and `firstQuestion`.
    - `next_step.kind === 'remind'` gives `firstQuestion: null`.
    - A blank summary gives null.
    - A 40-word first concern is cut to 25 words.
    - A payload that is not JSON gives `firstQuestion: null` and does not throw.
    - `roundTop({})` gives every field empty or null and does not throw.

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds/__tests__/round-top.test.ts`
Expected: FAIL, the exports do not exist.

- [ ] **Step 3: Implement**
  - `lib/copy.ts`: add the six `rounds.approval` keys from Global Constraints. Nothing is removed yet.
  - `round-top.ts`:
    - Keep `oneLine`, `cutWords` and `REASON_MAX_WORDS`. Add the constants and types above, and import `copy`, `roundDrops` from `./drops`, and the types.
    - `sentences(text)` is `oneLine(text).split(/(?<=[.!?])\s+/).filter(Boolean)`.
    - `cutSentences` keeps whole sentences while the running word count stays at or under `max`. If none fits, it returns `cutWords(text, max)`. Otherwise it returns the kept sentences joined by a space.
    - `countEmailWords(text)` is `text.split(/\s+/).filter((t) => !/^https?:\/\//.test(t) && /[\p{L}\p{N}]/u.test(t)).length`.
    - `lastQuestion`:
      - take the last non-blank line of `welcome`, with a leading `- ` or `• ` stripped;
      - take its last sentence;
      - if that ends in `?`, return `cutWords(it, LINE_MAX_WORDS)`, else null.
    - `countsLine`:
      - a rewrite gives `approval.rewriteCountsLine(size_before, size_after, parts)`, with `parts` built as the email builds its counts today: `${label} ${before} to ${after}`, in `rewriteCountLabels` order;
      - else find the preview line that starts with `CHANGES_PREFIX`. With none, return null. If the rest starts with `none`, return `approval.nothingChanges`. If it starts with `not evaluated`, return null. Otherwise return the rest with `/\bdropped\b/g` replaced by `removed`.
    - `removedLines`:
      - build a `Map` from `removed_reasons`, keeping only entries whose `text` and `reason` are strings; the first entry for a text wins;
      - list `roundDrops(asked_for).risks` as `risk`, then `.queued` as `queued`, numbering from 1;
      - `line` is `cutWords(reason, REASON_MAX_WORDS)` when there is a reason, else `cutWords(text, FALLBACK_WORDS)`.
    - `roundTop`:
      - the summary is a trimmed string or null;
      - concerns are the non-blank strings of `curator_notes?.concerns ?? []`;
      - the welcome is read from `payload` by `JSON.parse` in a try (a non-object, a non-string or a throw gives no welcome);
      - `firstQuestion` is `next_step?.kind === 'remind' ? null : lastQuestion(welcome)`.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds/__tests__/round-top.test.ts lib/rounds/__tests__/removed-reasons.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds/round-top.ts lib/rounds/__tests__/round-top.test.ts lib/copy.ts
git commit -m "feat: the short top of a drafted round, built from the draft's fields"
```

---

### Task 5: The Review page opens with the short block; the rest is closed

**Files:**
- Create: `components/rounds/RoundTop.tsx`, `components/rounds/RoundSections.tsx`
- Modify: `app/rounds/[id]/page.tsx`, `lib/rounds/approval-email.ts` (delete `approvalPageText` only), `lib/copy.ts` (the new `rounds.page` keys)
- Test: `app/rounds/[id]/__tests__/page.test.tsx`, `lib/rounds/__tests__/approval-email.test.ts` (delete the `describe('approvalPageText')` block and its import)

**Interfaces:**
- `RoundTop({ top, withReasons }: { top: RoundTop; withReasons: boolean })` renders, inside `<section data-testid="round-top" className="bg-white rounded-lg border border-gray-200 p-4 text-sm text-brand-charcoal space-y-3">`:
  - the summary in a `<p className="whitespace-pre-wrap">`, whole;
  - the counts line;
  - when there are removed items, `<div id="removed">` with heading `t.removedHeadingReasons` if any `fromCurator`, else `t.removedHeading`, then a `<ul>` of `<li id={\`removed-${r.n}\`}>`. Each holds `<p>{r.line}</p>` and, under it, `<p className="text-xs text-gray-500">{t.removedKind[r.kind]}: {r.text}</p>`. Amber border on the block (`border-amber-300`), as the old box had;
  - when there are concerns, `approval.concernsLine(top.concernCount, top.firstConcern)`;
  - when there is one, `approval.firstQuestion(makerName, top.firstQuestion)`.

  Pass `makerName` as a prop too. All text goes through React, so a sentence with markup renders as text.
- `RoundSections({ draft, draftId, makerName })` renders the sections listed in Choice 12, each:

```tsx
<details id={id} className="bg-white rounded-lg border border-gray-200 text-sm">
  <summary className="cursor-pointer px-4 py-2 font-medium text-brand-charcoal">{title}</summary>
  <div className="px-4 pb-4 space-y-3 text-brand-charcoal">{children}</div>
</details>
```

  No `open` prop, so sections start closed and React never closes one the reader opened. A labelled list is `<p className="font-medium">{label}</p><ul className="list-disc pl-5">…<li className="whitespace-pre-wrap">`. Contents, by section, using the existing copy:
  - **Decisions:** `askedLabels.new_decisions`, `revised_decisions`, `decisions_dropped`.
  - **Risks:** `askedLabels.new_risks`, `risks_reassigned`, and `risks_settled` only when `'risks_dropped' in asked_for`.
  - **Queued, features and shipped:** `askedLabels.new_queued`, `new_features`, `features_dropped`, `shipped_added`, `shipped_removed`, `fields_replaced`.
  - **The welcome:** `approval.welcomeHeading(makerName, null)`, then the welcome in `whitespace-pre-wrap`.
  - **Directives and settings:**
    - `approval.sessionMode(mode)` when the payload has one;
    - `seedQuestions`, `directives` and `context` from the payload;
    - `importWarnings` (`draft.warnings`);
    - `pasteBoxLine` with `preview_lines`;
    - `approval.contested(draft.contested_topics)` when non-empty;
    - `approval.rewriteLocksRestored(draft.rewrite.locks_restored)` when non-empty.
  - **All concerns** (`sections.concerns(n)`): every concern.
  - **Memory files:**
    - `approval.memoryRewritten(names)`, then each file name in bold with its text in `whitespace-pre-wrap`;
    - `approval.memoryRefused` with `memoryRefusedItem(file, memoryRefusalReason[reason])`.
  - **Cost and provenance:**
    - `firstLine` / `firstLineRewrite(kind, n, makerName)` when `next_step` is set;
    - `rewriteSize(before, after, BRIEF_CHAR_BUDGET)` and `rewriteCounts(parts)` for a rewrite;
    - `approval.footer(stamp.brief_version, stamp.note_ids.length, stamp.report_ids.length, cost_usd, draftId)` when `stamp` is set.

  Every read guards a missing field (`?? []`, `?.`). The payload is parsed once in a try; a parse failure means no welcome and no settings from it. Leave a section out when it would be empty.
- `page.tsx` `RoundBody`, in this order inside `{draft && (…)}`:
  1. `<RoundTop … />`;
  2. the state area: `ApproveOnArrival` when arriving or approving; else, for a pending draft, `buttons(true)` and under them `<a href={\`/projects/${slug}?tab=brief&draft=${id}\`} className="text-xs text-brand-navy underline">{t.editInBrief}</a>`; else the result or the closed sentence, as today;
  3. `<RoundSections … />`.

  Delete `RoundDrops`, `hasDrops`, the second `buttons(false)` and the `approvalPageText` import. `makerName` is `approvalMakerName(project?.requester_first_name)`.
- The fragment effect, in `RoundBody` after the hooks:

```ts
// The email links to items and sections (#removed-2, #concerns). The draft is
// fetched after sign-in, so the browser's own jump found nothing: once it is
// here, open the section holding the target and bring it into view.
useEffect(() => {
  if (!draft) return
  const target = window.location.hash.slice(1)
  if (!target) return
  const el = document.getElementById(target)
  if (!el) return
  const details = el instanceof HTMLDetailsElement ? el : el.closest('details')
  if (details) details.open = true
  el.scrollIntoView?.({ block: 'start' })
}, [draft])
```

- `RoundPage`'s sign-in redirect: `loginHref(window.location.pathname + window.location.search + window.location.hash)`.

- [ ] **Step 1: Write the failing tests** in `page.test.tsx`.
  - Make the auth mock switchable: `const auth = vi.hoisted(() => ({ signedIn: true }))`. `useAuth` returns the signed-in object when `auth.signedIn`, else `{ user: null, loading: false, isAuthenticated: false, signOut: vi.fn() }`. Reset to `true` in `beforeEach`.
  - Replace `pendingDraft` with a fuller draft:

```ts
const LONG_RISK = 'The Chord Shells fingering diagram might not match what Danny plays on his own guitar at home'
const pendingDraft = {
  draft: {
    id: 'd1',
    project_id: 'p1',
    state: 'pending',
    stamp: { brief_version: 78, note_ids: ['n1'], report_ids: ['r1'] },
    payload: JSON.stringify({ welcome_message: 'Hi Danny.\n\nShould ear training include 7ths?', builder_directives: ['Ask about 7ths'] }),
    preview_lines: ['Changes: 1 decision revised · 2 risks added, 1 dropped'],
    asked_for: { revised_decisions: ['Tempo: was "a", now "b"'], new_risks: ['New one', 'New two'], risks_dropped: [LONG_RISK], queued_dropped: [], risks_settled: [] },
    curator_notes: { summary_for_builder: 'He wants 7ths in ear training.', concerns: ['The Notes game conflicts with 12/15.', 'Second concern.'] },
    memory_updates: [],
    memory_refused: [],
    next_step: { kind: 'start', conversation_number: 38 },
    cost_usd: 0.31,
    warnings: [],
    email: null,
  },
  project: { slug: 'shapes', title: 'Shapes', requester_first_name: 'Danny' },
}
```

  - Tests (replace the three `round-drops` tests; keep the approve=1 and 403 tests, with the 403 test's `'The draft text'` changed to `'He wants 7ths in ear training.'`, and "shows a pending draft…" asserting the summary):

```ts
it('opens with the short block: summary, counts, removed items, concerns, first question', async () => {
  answer(200, pendingDraft)
  renderPage()
  const top = await screen.findByTestId('round-top')
  expect(top.textContent).toContain('He wants 7ths in ear training.')
  expect(top.textContent).toContain('1 decision revised · 2 risks added, 1 removed')
  expect(top.textContent).toContain(t.removedHeading)
  expect(top.textContent).not.toContain(t.removedHeadingReasons)
  // No curator sentence: the first 12 words, then the stored text in full under it.
  expect(top.querySelector('#removed-1')?.textContent).toContain('The Chord Shells fingering diagram might not match what Danny plays on…')
  expect(top.querySelector('#removed-1')?.textContent).toContain(`${t.removedKind.risk}: ${LONG_RISK}`)
  expect(top.textContent).toContain('Concerns: 2. First: The Notes game conflicts with 12/15.')
  expect(top.textContent).toContain('Danny will be asked first: Should ear training include 7ths?')
})
it('shows the curator sentence when there is one, under its own heading', async () => {
  answer(200, { ...pendingDraft, draft: { ...pendingDraft.draft, removed_reasons: [{ text: LONG_RISK, reason: 'Reworded as the <b>new</b> diagram risk.' }] } })
  renderPage()
  const top = await screen.findByTestId('round-top')
  expect(top.textContent).toContain(t.removedHeadingReasons)
  expect(top.querySelector('#removed-1')?.textContent).toContain('Reworded as the <b>new</b> diagram risk.')
  expect(top.querySelector('b')).toBeNull()
})
it('puts Approve and Dismiss right under the block, once, and every section starts closed', async () => {
  answer(200, pendingDraft)
  renderPage()
  const top = await screen.findByTestId('round-top')
  const approve = screen.getByRole('button', { name: t.approveButton })
  expect(screen.getAllByRole('button', { name: t.approveButton })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: t.dismissButton })).toHaveLength(1)
  const sections = Array.from(document.querySelectorAll('details'))
  expect(sections.map((d) => d.id)).toEqual(['decisions', 'risks', 'welcome', 'settings', 'concerns', 'provenance'])
  expect(sections.every((d) => !d.open)).toBe(true)
  expect(top.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(approve.compareDocumentPosition(sections[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByRole('link', { name: t.editInBrief }).getAttribute('href')).toBe('/projects/shapes?tab=brief&draft=d1')
})
it('the closed sections hold the rest of the round', async () => {
  answer(200, pendingDraft)
  renderPage()
  await screen.findByTestId('round-top')
  expect(document.getElementById('decisions')?.textContent).toContain('Tempo: was "a", now "b"')
  expect(document.getElementById('welcome')?.textContent).toContain('Should ear training include 7ths?')
  expect(document.getElementById('settings')?.textContent).toContain('Ask about 7ths')
  expect(document.getElementById('concerns')?.textContent).toContain('Second concern.')
  expect(document.getElementById('provenance')?.textContent).toContain('Made from brief v78')
  expect(document.getElementById('memory')).toBeNull()
})
it('a link to a section opens it', async () => {
  window.history.replaceState(null, '', '/rounds/d1#concerns')
  answer(200, pendingDraft)
  renderPage()
  await screen.findByTestId('round-top')
  await waitFor(() => expect((document.getElementById('concerns') as HTMLDetailsElement).open).toBe(true))
  expect((document.getElementById('decisions') as HTMLDetailsElement).open).toBe(false)
})
it('keeps the fragment through sign-in', () => {
  auth.signedIn = false
  window.history.replaceState(null, '', '/rounds/d1#removed-1')
  renderPage()
  expect(router.replace).toHaveBeenCalledWith('/auth/login?redirectTo=%2Frounds%2Fd1%23removed-1')
})
it('a draft stored before this change renders the short block and never its stored email', async () => {
  answer(200, {
    ...pendingDraft,
    draft: {
      ...pendingDraft.draft,
      asked_for: { queued_dropped: [], risks_settled: ['Old risk one'] },
      email: { subject: 'Round ready: Shapes, conversation 38 for Danny', text: 'Approve imports this round… The OLD LONG EMAIL TEXT', sent_at: null },
    },
  })
  renderPage()
  const top = await screen.findByTestId('round-top')
  expect(top.querySelector('#removed-1')?.textContent).toContain('Old risk one')
  expect(screen.queryByText(/OLD LONG EMAIL TEXT/)).toBeNull()
  expect(document.getElementById('risks')).toBeNull()
})
```

  (Import `waitFor` from `@testing-library/react`.)

  `approval-email.test.ts`: delete the `approvalPageText` import and its `describe` block (about lines 388 to 433).

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run "app/rounds/[id]/__tests__/page.test.tsx"`
Expected: FAIL (no `round-top`, the copy keys are missing).

- [ ] **Step 3: Implement** as in Interfaces. Add the `rounds.page` copy keys from Global Constraints. Delete `approvalPageText` from `approval-email.ts`, with its doc comment.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run "app/rounds/[id]/__tests__/page.test.tsx" components/rounds lib/rounds`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add components/rounds "app/rounds/[id]" lib/rounds/approval-email.ts lib/rounds/__tests__/approval-email.test.ts lib/copy.ts
git commit -m "feat: the Review page opens with the short block, the rest of the round in closed sections"
```

---

### Task 6: The short approval email

**Files:**
- Modify: `lib/rounds/approval-email.ts`, `lib/rounds/draft.ts` (the call), `lib/rounds/drops.ts` (delete `DROP_LIST_CAP`, `capList`), `lib/copy.ts` (remove the dead keys)
- Test: `lib/rounds/__tests__/approval-email.test.ts` (rewrite the `buildApprovalEmail` blocks), `lib/rounds/__tests__/drops.test.ts` (delete the `capList` describe), `lib/rounds/__tests__/draft.test.ts` (the email assertions)

**Interfaces:**
- `ApprovalEmailInput` becomes `{ draftId: string; draft: RoundDraft; project: { title: string; makerFirstName: string | null } }`. `contestedTopics`, `slug`, `language` and `sessionMode` go. `draft.ts` passes only `title` and `makerFirstName`.
- `buildApprovalEmail`:
  - It still throws on a missing `next_step` or a payload that is not a JSON object.
  - The subject is as today (`subject` / `subjectRewrite`).
  - The text is built by a local `emailText(top, name, urls, shown)`, with `urls = { approve: \`${base}/rounds/${draftId}?approve=1\`, page: \`${base}/rounds/${draftId}\`, anchor: (a) => \`${base}/rounds/${draftId}#${a}\` }` and `top = roundTop(draft)`. Its paragraphs, each present only when it has content:
    1. `cutSentences(top.summary, SUMMARY_MAX_WORDS)`
    2. `top.counts`
    3. `approval.removedHeading`, then one paragraph of bullets. Each shown item is `- ${r.line}\n  ${urls.anchor(\`removed-${r.n}\`)}`. When items are left over, one more bullet: `- ${approval.removedMore(left)}\n  ${urls.anchor('removed')}`
    4. `${approval.concernsLine(top.concernCount, top.firstConcern)}\n${urls.anchor('concerns')}`
    5. `approval.firstQuestion(name, top.firstQuestion)`
    6. `${approval.linkLine(approval.approveLabel(name))}\n${urls.approve}`
    7. `${approval.linkLine(approval.pageLabel)}\n${urls.page}`
  - The guard: `let shown = Math.min(REMOVED_EMAIL_CAP, top.removed.length)`. Build the text; while `countEmailWords(text) > EMAIL_MAX_WORDS && shown > 1`, decrement `shown` and build again.
- `approvalLinkLabels` adds the page URL, matched by `new RegExp(\`https?://\\S+/rounds/${id}(?=\\s|$)\`)`, labelled `approval.pageLabel`. Approve and edit stay, for old stored texts.
- `approvalEmailHtml(text, draftId, makerName)`:
  - It removes the label lines of `approveLabel(makerName)`, `editLabel` and `pageLabel`, as it does now.
  - Then it merges in-page links: for each line followed by a line matching `^\s*(https?://\S+/rounds/<id>#[\w-]+)$`, it emits the URL in place of the two lines (keeping a leading `- ` bullet) and sets `labels[url]` to the first line's text without the bullet.
  - Then it calls `textToEmailHtml(merged, { linkLabels: labels })`.
  - Update both doc comments: the label is the line the reader reads, and the text keeps the URL on its own line.
- File header comment: "Builder-facing email: a drafted round waits for the owner's yes. Short on purpose (at most EMAIL_MAX_WORDS words): the summary, the counts, what leaves the brief with the curator's reason, the concerns, the maker's first question and two links. The whole round is on the Review page."

- [ ] **Step 1: Write the failing tests.** In `approval-email.test.ts`, replace every test in `describe('buildApprovalEmail')` and `describe('buildApprovalEmail, a rewrite round')` except the two throw tests. Keep the `draft()` / `input()` helpers, drop `contestedTopics`, `slug`, `language` and `sessionMode` from `input()`, and add `removed_reasons: []`. Set `WELCOME = 'Hi Danny,\n\n- one\n- two\n\nShould the timer beep?'`. Tests:
  - **subject:** patch and rewrite subjects as today.
  - **order:** with `asked_for.risks_dropped: ['Will it work on a phone?']`, `queued_dropped: ['Add a timer']`, a reason for the queued item and two concerns, the text's indexes rise in this order: summary `He wants a timer.`, the counts line `1 decision added`, `Removed from the brief:`, `- Will it work on a phone?`, `- Built on 12/15.`, `Concerns: 2. First:`, `Danny will be asked first: Should the timer beep?`, `Approve and send to Danny:`, `See the whole round:`. Set `preview_lines: ['Changes: 1 decision added']`.
  - **links:**
    - `https://ibuild4you.com/rounds/d1#removed-1` on the line under the first bullet (`'- Will it work on a phone?\n  https://ibuild4you.com/rounds/d1#removed-1'`);
    - `#removed-2` under the second;
    - `#concerns` under the concerns line;
    - `?approve=1` under its label, and `https://ibuild4you.com/rounds/d1` alone under `See the whole round:`;
    - no `&draft=`;
    - with `NEXT_PUBLIC_APP_URL` stubbed to the preview host, every link uses it.
  - **absent sections:**
    - a blank summary leaves no empty paragraph (`not.toContain('\n\n\n')`, and the text starts with the counts line);
    - with nothing removed there is no `Removed from the brief:`;
    - with no concerns there is no `Concern`;
    - a welcome ending `Bye.` gives no `will be asked first`;
    - `next_step.kind: 'remind'` gives no `will be asked first`;
    - an empty `preview_lines` gives no counts line.
  - **nothing else:** the text does not contain:
    - `- one` (welcome text) or `Ask about sounds` (directives);
    - `voice` (memory), `$` or `Draft d1` (cost and footer);
    - `New decisions` or `Sounds: Soft pop` (decision text);
    - `A contested lock`.
  - **caps:**
    - 12 removed risks with no reasons show `#removed-1` to `#removed-5` and `- and 7 more` with `#removed` under it, and no `#removed-6`;
    - a 12-word item is whole and a 20-word item ends `…` after word 12;
    - a summary of eleven 10-word sentences is cut to nine sentences;
    - a 40-word first concern and a 40-word question are cut to 25 words with `…`.
  - **the worst case:**

```ts
it('the worst case is at most 240 words, and still names at least one removed item', () => {
  const sentence = (i: number) => `Sentence ${i} has words in it for the test here.` // ten words
  const summary = Array.from({ length: 15 }, (_, i) => sentence(i + 1)).join(' ')
  const twelve = Array.from({ length: 12 }, (_, i) => `Risk ${i + 1} ${'with many extra words in its stored text '.repeat(4)}`)
  const reasons = twelve.map((text) => ({ text, reason: 'Reworded into the new risk about the shapes that the maker drew on the paper sheet today.' }))
  const longCounts = 'Changes: 4 decisions revised, 2 added, 1 dropped · 7 risks added, 2 changed, 12 dropped · 3 features added, 1 dropped · 2 queued items added, 1 dropped · 4 shipped items added · Problem, Target users, Constraints, Additional context replaced'
  const question = `Would you ${'like to try the bigger letters and '.repeat(8)}tell me?`
  const { text } = buildApprovalEmail(input({ draft: draft({
    preview_lines: [longCounts],
    asked_for: { ...emptyAskedFor, risks_dropped: twelve },
    removed_reasons: reasons,
    curator_notes: { summary_for_builder: summary, concerns: Array.from({ length: 9 }, (_, i) => `Concern ${i + 1} ${'goes on and on '.repeat(10)}`) },
    payload: JSON.stringify({ welcome_message: `${'A long welcome line. '.repeat(60)}\n\n${question}` }),
  }) }))
  const words = text.split(/\s+/).filter((t) => !/^https?:\/\//.test(t) && /[\p{L}\p{N}]/u.test(t)).length
  expect(words).toBeLessThanOrEqual(240)
  expect(text).toContain('#removed-1')
  expect(text).toMatch(/- and \d+ more/)
})
```

  - **HTML:**
    - `html` contains `href="https://ibuild4you.com/rounds/d1#removed-2"` with the text `>Built on 12/15.</a>`, and the sentence occurs once in the HTML;
    - the concerns line is the text of the `#concerns` link;
    - `>Approve and send to Danny</a>` and `>See the whole round</a>` each occur once, and the label lines are not also shown as text;
    - a reason `'<b>Built</b> on 12/15.'` shows as `&lt;b&gt;Built&lt;/b&gt;` and the HTML has no `<b>`;
    - `approvalEmailHtml(text, 'd1', 'Danny') === html`.
  - **old stored text:** `approvalLinkLabels` on an old-shape text (`'T\n\nApprove and send to Danny:\nhttps://ibuild4you.com/rounds/d1?approve=1\n\nOpen in the Brief tab to edit:\nhttps://ibuild4you.com/projects/s?tab=brief&draft=d1'`) gives both labels, and `approvalEmailHtml` of it has `>Open in the Brief tab to edit</a>`.
  - **a rewrite:** the text contains `Rewritten: 20,412 characters before, 14,870 after · decisions 3 to 2` and no `Payment` (the locks are on the page).
  - **`approvalLinkLabels` of a new email:** exactly the approve and page URLs, with their labels.

  `drops.test.ts`: delete the `capList` describe and drop `DROP_LIST_CAP` and `capList` from the import.

  `draft.test.ts`:
  - In "a pending draft stores its approval email…", replace the welcome, `&draft=` and `- Sounds: Soft pop` assertions with `expect(email.text).not.toContain(welcome)` and `expect(email.text).toMatch(new RegExp(\`/rounds/${d.id}$\`, 'm'))` (the page link is the text's last line).
  - In the contested-lock test, replace the email assertion with `expect(email.text).not.toContain('A contested lock')` (the stored `contested_topics` assertion from Task 3 stays).

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run lib/rounds`
Expected: FAIL in `approval-email.test.ts` and `draft.test.ts` on the new expectations.

- [ ] **Step 3: Implement** as in Interfaces. Then remove the dead code:
  - `DROP_LIST_CAP` and `capList` from `drops.ts`, with their comment;
  - `ASKED_ORDER`, `bullets`, `stringList` and `nonBlank` from `approval-email.ts` if now unused, and its imports of `BRIEF_CHAR_BUDGET`, `LOCALE_NAMES` and `isLocale`;
  - the copy keys listed in Global Constraints.

  Then run `grep -rn "dropsLine\|dropsMore\|newFrom\|rewriteChanges\|curatorSummary\|dropsHeading\|dropsRisks\|dropsQueued\|dropsHint\|capList\|DROP_LIST_CAP\|approvalPageText" lib app components scripts`. Expected: no hits.

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run lib/rounds "app/rounds" components/rounds && npx tsc --noEmit -p .`
Expected: PASS, no type errors. `send-approval.test.ts` passes unchanged.

- [ ] **Step 5: Commit**

```bash
git add lib/rounds lib/copy.ts
git commit -m "feat: the approval email is short: summary, counts, removed items with a reason, first question"
```

---

### Task 7: The preview check

**Files:**
- Modify: `scripts/e2e-round-draft.mjs`

- [ ] **Step 1: Change the script**
  - Header, step 3: "Its approval email is stored (subject, a text of at most 240 words with the counts line, the approve link and the page link, and no welcome) and printed." Add a step "3b. Open `/rounds/<id>#provenance` (no approve): the short block shows, Approve sits under it, the provenance section is open from the fragment and the others are closed, and a click opens one. Nothing is pressed."
  - In the `draft.state === 'pending'` branch, replace the grades at lines 255 to 259 with:

```js
const words = emailText.split(/\s+/).filter((t) => !/^https?:\/\//.test(t) && /[\p{L}\p{N}]/u.test(t)).length
grade(words <= 240, `the email is ${words} words, at most 240`)
grade(typeof payload?.welcome_message === 'string' && !emailText.includes(payload.welcome_message), 'the email does not carry the welcome')
const previewLines = Array.isArray(draft.preview_lines) ? draft.preview_lines : []
const changes = previewLines.find((line) => line.startsWith('Changes: ') && !line.startsWith('Changes: none') && !line.startsWith('Changes: not evaluated'))
if (changes) grade(emailText.includes(changes.slice('Changes: '.length).replace(/\bdropped\b/g, 'removed')), 'the email carries the counts line')
grade(emailText.includes(`/rounds/${body.draft_id}?approve=1`), 'the email has the approve link for this draft')
grade(new RegExp(`/rounds/${body.draft_id}$`, 'm').test(emailText), 'the email has the page link for this draft')
grade(!emailText.includes('&draft='), 'the email has no Brief tab link')
```

  - Right after the `curator summary` log line, step 3b:

```js
// --- 3b. The Review page, without approve: the short block, sections closed ---
await page.goto(`${BASE}/rounds/${body.draft_id}#provenance`, { waitUntil: 'domcontentloaded' })
const topShown = await page.getByTestId('round-top').waitFor({ timeout: 30000 }).then(() => true).catch(() => false)
grade(topShown, 'the Review page opens with the short block')
if (topShown) {
  grade(await page.getByRole('button', { name: 'Approve and send' }).isVisible(), 'Approve shows under the block')
  const provenance = page.locator('details#provenance')
  grade(await provenance.evaluate((d) => d.open).catch(() => false), 'the #provenance link opened its section')
  grade((await provenance.innerText().catch(() => '')).includes('Made from brief v'), 'the provenance section names the brief version')
  const others = page.locator('details:not(#provenance)')
  grade(await others.evaluateAll((ds) => ds.every((d) => !d.open)), 'every other section starts closed')
  if ((await others.count()) > 0) {
    await others.first().locator('summary').click()
    grade(await others.first().evaluate((d) => d.open), 'a click opens a section')
  }
}
```

  The approve button's name is `copy.rounds.page.approveButton` ("Approve and send"). This step must run before step 6, which approves.

- [ ] **Step 2: Syntax check**

Run: `node --check scripts/e2e-round-draft.mjs`
Expected: exit 0. The run itself happens on preview after the branch is pushed there, and Nico runs it (it needs `op run` for the bypass and the curator key, as before): `node scripts/e2e-round-draft.mjs`. `scripts/e2e-round-rewrite.mjs` needs no edit (its text grade is `characters before`, kept by the rewrite counts line).

- [ ] **Step 3: Commit**

```bash
git add scripts/e2e-round-draft.mjs
git commit -m "test: the round draft preview check reads the short email and the closed Review page"
```

---

### Task 8: Docs and verification

**Files:**
- Modify: `docs/data-model.md` (the `round_drafts` line), `docs/runbooks.md` (the "Round drafts: approve" and "Round drafts: a rewrite round" paragraphs), `docs/changelog.md`

- [ ] **Step 1: Docs**
  - `docs/data-model.md`, `round_drafts`:
    - After the `curator_notes …` part, add: "`removed_reasons` (the curator's one-line reason, at most 15 words, for each open risk or queued item the app lists as removed, `{ text, reason }[]`, matched at draft time by `matchKey` to `asked_for.risks_dropped` and `queued_dropped` and stored under the app's own text; a sentence for an item the app does not list is dropped; never in the payload; type `RemovedReason`; missing on a draft stored before 2026-12-16 and on a failed draft: read as empty), `contested_topics` (topics of locked decisions with a contest waiting on the live brief at draft time, for the Review page; missing on older and failed drafts: read as empty)".
    - In the `email { … }` part, after "built by `lib/rounds/approval-email.ts`", insert "(since 2026-12-16 the short form, at most 240 words, from `roundTop` in `lib/rounds/round-top.ts`; an older draft keeps its long text, which nothing shows any more)".
  - `docs/runbooks.md`:
    - "Round drafts: approve": after the first sentence, add: "The email is short (at most 240 words, `lib/rounds/round-top.ts`): the curator's summary cut to 90 words, the counts line, each open risk or queued item the round removes with the curator's one-line reason (at most five, each a link to it on the Review page), the concern count with the first concern, the maker's first question, Approve and See the whole round. The Review page opens with the same block, Approve and Dismiss under it and the Brief-tab edit link under them; decisions, risks, queued and shipped, the welcome, directives and settings, all concerns, memory files and cost sit below in sections that start closed. The page builds everything from the draft's fields, never from the stored email text. A removed line that is wrong about what happened is a prompt fix (`PREAMBLE_OUTRO` in `lib/rounds/curator.ts`); the list itself is the app's (`roundDrops`)."
    - "Round drafts: a rewrite round": replace "The approval email's subject starts "Round ready, brief rewritten:" and its text gives the sizes and counts, the locked topics put back, and what the rewrite drops (a reworded entry shows as one dropped and one new). Read that list before approving: a rewrite is the one round that can lose content." with: "The approval email's subject starts "Round ready, brief rewritten:" and its counts line gives the sizes and the counts before and after. The locked topics put back and what the rewrite drops (a reworded entry shows as one dropped and one new) are on the Review page, under Decisions, Queued, features and shipped, and Directives and settings. Open those sections before approving: a rewrite is the one round that can lose content."
  - `docs/changelog.md`: prepend, below the intro paragraph and fill the PR number when it exists:

  **2026-12-16 (the round email is short and the Review page opens the same way, PR #NNN):** The first real approval email ran to about 2,000 words and was approved unread. Now it holds the curator's summary (cut to 90 words at a sentence end), the counts line ("dropped" reads "removed"), and each open risk or queued item the round removes, each as one short sentence linking to that item on the Review page (at most five, then "and N more"). It also holds the concern count with the first concern, the maker's first question, and two buttons, Approve and See the whole round. A test holds the worst case at 240 words; when it would go over, the email names fewer removed items. The curator writes the sentences: its `submit_round` tool has a new optional `removed_items` list (`{ text, reason }`, at most 15 words), matched by `matchKey` to the items the app already lists as removed and stored on the draft as `removed_reasons`. It is never in the payload, the paste or the brief, and an item with no sentence shows its first 12 words. The Review page opens with the same block (the summary whole, every removed item with its sentence and its stored text under it), Approve and Dismiss right under it, then the rest of the round in sections that start closed; a link to a section opens it, and the link survives sign-in. The page builds all of it from the draft's fields, so a draft stored before the change shows the same way and its long email is never shown. The contested-lock line and the Brief-tab edit link moved from the email to the page (`contested_topics` is stored on the draft for it). Prompt: one sentence added to the curator preamble in both modes; the prep prompt, its pins and snapshots did not change. Preview check: `scripts/e2e-round-draft.mjs` (Nico runs it). Spec: `docs/superpowers/specs/2026-12-16-short-round-email-design.md`.

- [ ] **Step 2: Verify the whole branch,** in this order. Build first: a fresh worktree has no `.next/types`, so type-check alone is a false green, and build alone skips test files.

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
git commit -m "docs: the short round email, removed_reasons and contested_topics, the closed Review page"
```

## Left for after merge (not tasks)

- Push the branch to preview; Nico runs `scripts/e2e-round-draft.mjs` (one curator call per draft, three in all).
- Watch, for `CLAUDE.md`: the next real round email is under 240 words and each removed line is true. A wrong line is a prompt fix, not a list fix. Also check that "The welcome" section reads right without the language name.
- A pending draft made before the deploy has no `removed_reasons` and shows the 12-word fallback on the page. Its already-sent email is the long one.
- `CLAUDE.md`'s Next Steps lines about the Review page ("names the drops once…") and "read the dropped-features list on the Review page" now point at the closed sections; update them at session end.

## What to redo in the note-risk plan (`2026-12-15-note-risks-reach-brief.md`) after this lands

Tasks 1, 2, 3, 5 and 6 of that plan stand as written. One change in Task 3: its `approval-email.test.ts` fixture edit (`emptyAskedFor` gains `note_risks_missing: []`) still applies, since the fixture stays.

**Task 4 must be rewritten. Everything it changes is gone:** `approvalPageText`, `dropsLine`, `dropsMore`, `DROP_LIST_CAP`, `capList`, `ASKED_ORDER`, the `RoundDrops` box, `page.dropsHeading` and `dropsHint`, and the long email's lists. Redo it as:

- `roundDrops` still gains `missing` (`asked_for.note_risks_missing ?? []`). Its tests stand.
- `lib/rounds/round-top.ts`:
  - `RemovedLine['kind']` gains `'missing'`;
  - `removedLines` appends the missing risks after the queued items, numbered on from them;
  - the line is the 12-word fallback, since no curator sentence can match a risk that was never in the live brief: `removedReasons` lists only `risks_dropped` and `queued_dropped`, so leave it alone;
  - `RoundTop` gains nothing else.
- The email:
  - The items join "Removed from the brief:" under their own plain heading, a second bullet paragraph headed `approval.missingHeading` = `'Open risks a note added that the brief leaves out:'`.
  - Same link shape (`#removed-N`); the five-item cap and the word guard count both groups together.
  - Test: the heading and a line appear, the worst case stays at most 240.
- The page: under the removed list in the top block, a second heading `t.missingHeading` = `'Open risks a note added, not in the brief'` with the missing items. Label each with `t.removedKind.missing` = `'Note risk'`.
- Copy in that plan's Global Constraints: drop `dropsLine(…, missing)`, `askedLabels.note_risks_missing` (still needed: `satisfies Record<keyof AskedFor, string>` forces it, but no reader shows it) and `page.dropsMissing`. Use the three keys above instead.
- Its Review Focus item 2 (`dropsLine(r, q, 0) === dropsLine(r, q)`) is void. Item 1 becomes: a draft without `note_risks_missing` renders with no "note risk" heading.
- Its Task 7 changelog text: replace "the approval email says "Approving leaves out N open risks a folded note added." and lists them (capped at ten), and the Review page box lists them all" with "the approval email and the top of the Review page list them under their own heading, one line each".
