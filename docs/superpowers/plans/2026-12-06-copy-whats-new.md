# Brief tab: "Copy what's new" — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Next to "Copy next-convo prep" on the Brief tab's ferry desk, add a second button, "Copy what's new". It copies a short block for a comms-agent conversation that already holds the full prep: a header, the project title, the brief version, the brief's size against the budget, the patch-or-whole line, then the `<notes>`, `<build_status>` and `<prep_stamp>` blocks exactly as the full prep renders them. It leaves out the instruction body and the brief JSON.

**Architecture:** Task 1 splits the tail of `buildNextConvoUserContent` (`lib/agent/next-convo-prompt.ts`) into small private renderers, with a hash pin taken before the split to prove the output did not move by a byte, and adds the pure `buildWhatsNewPrompt` that reuses them. The header carries a version check the comms agent applies itself. Task 2 adds the pure availability check `whatsNewBlock` (`lib/builder/whats-new.ts`: no brief, over budget, brief moved since the last import, nothing new), the copy strings, and a `useBuildReports` query that a brief save invalidates. Task 3 adds the button to the presentational `FerryDesk`. Task 4 turns `handleCopyPayload` in `BuilderProjectView.tsx` into one `handleCopy(kind)` that both buttons call, so the fetches, the "Prep copied" stamp and the notices are one code path. Task 5 verifies and writes the changelog. Task 6 is a headless preview script.

**Tech Stack:** Next.js App Router, React 19, React Query, vitest + @testing-library/react (jsdom), headless Playwright on Edge for the preview check.

**Spec:** the owner's design, approved 2026-12-06, as given in the planning brief (no spec file). The points it fixes, verbatim in substance:
- The new button copies (1) one short header saying this is only what is new since the last import, for a conversation that already has the full prep; the project title; the brief version this is for; the brief's current size against the budget; the same patch-or-whole line the prep uses (`prepModeLine`); (2) `<notes>` exactly as the prep renders it (same `renderNote`); (3) `<build_status>` exactly as the prep renders it (`renderBuildStatusBlock`); (4) `<prep_stamp>` exactly as the prep renders it. No instruction body, no brief JSON.
- It counts as a prep copy: the same "Prep copied" stamp write through the same code path.
- Disabled, with a short line and title, when there are no unfolded notes and no unfolded build reports.
- Disabled, saying to copy the full prep, when `prepSizeMode` is `over_budget` or `no_brief`.
- Ruling, 2026-12-06 (owner, on the planner's open question): two guards against a comms conversation whose picture of the brief is stale. (a) Button: a fourth reason, `brief_moved`, when the live brief version differs from the project's `payload_pasted_version`, or that field is absent (never pasted: no comms conversation holds this brief); the line says to copy the full prep because the brief changed outside the last import. Order of reasons: `no_brief`, `over_budget`, `brief_moved`, `nothing_new`. Same click-time re-check as the others. (b) Header: a sentence telling the comms agent the block is for brief vN, how to check that from what it holds (the `brief_version` in the last prep stamp it saw, plus one if it sent a payload since), and to stop and ask for the full prep instead of writing a payload when that is not N. (b) catches what (a) cannot: an app-drafted round approved by one tap, which sets `payload_pasted_version` itself.
- One pure function next to `buildNextConvoUserContent`, reusing the renderers; `buildNextConvoUserContent` stays byte-identical.
- All user-facing text in `lib/copy.ts`.

## Planner's objections

1. **Resolved by the owner's ruling (see Spec).** The objection was: the comms agent's picture of the brief is stale after any change that did not come from that conversation's last payload (a hand edit, a Restore, a lock contest a note writes, an import from another comms conversation, an app-drafted round approved by one tap), and a text field in a patch is sent whole, so a hand edit is silently overwritten; the stale-paste check does not catch it because the stamp carries the live version at copy time. Both guards are now in the plan: `brief_moved` on the button (Tasks 2 to 4, 6) and the version check in the header (Task 1). Known limit of (a): `approveRound` sets `payload_pasted_version` too (`lib/rounds/approve.ts:327`), so an approved app round passes the button and only (b) catches it. Known limit of (b): it relies on the comms agent doing the check.
2. **When the brief is over budget or missing and there is also nothing new, the button gives the size reason, not "nothing new".** A whole rewrite is still owed in that case, so "copy the full prep" is the line that leads somewhere. The ruling fixes the full order: `no_brief`, `over_budget`, `brief_moved`, `nothing_new`.
3. **While the page's notes or reports query has no data (loading or failed), the button is enabled.** Disabling on "unknown" would leave it dead whenever `/api/build-status` fails. The click reads both fresh anyway and refuses with the same line when there is nothing new or the size calls for a whole brief; nothing reaches the clipboard and no stamp is written then.
4. **The prompt text lives in `lib/agent/next-convo-prompt.ts`, not `lib/copy.ts`,** like the rest of the prep: it is text for the comms agent, not UI. The button label and the four disabled lines go in `lib/copy.ts`.
5. **English only.** Builder UI strings in `lib/copy.ts` are English only; `lib/copy-maker.ts` holds French for maker-facing screens alone ("Builder-only screens stay English and keep reading lib/copy.ts"). This plan adds no French.
6. **The block keeps a `<current_brief version="N">` tag with the size and mode lines but no JSON,** plus one line saying the brief text is not repeated. The instruction body points at "the <current_brief> block" for both the size and the patch-or-whole line, so the same tag keeps those rules working. A differently named tag would leave the comms agent with no block those rules name.
7. **`launchLoggedIn()` in `scripts/lib/preview-login.mjs` launches plain Chromium,** against the shared "Edge" convention. The new script calls `chromium.launch({ channel: 'msedge' })` and `loginPage(page)` itself rather than changing the helper.

## Open questions for the owner

None. Question 1 (the version guard) was ruled on 2026-12-06: both guards, as in the Spec section.

## Global Constraints

- Clarity over cleverness; follow the patterns in the files touched. No new dependency.
- `buildNextConvoUserContent` and `buildNextConvoPrompt` output must stay byte-identical. Never run vitest with `-u`; the snapshot file `lib/agent/__tests__/__snapshots__/prep-prompts-snapshot.test.ts.snap` must not change, and the hashes in `next-convo-prompt-pin.test.ts` must not change.
- `lib/agent/prep-server.ts` is not changed (it calls `buildNextConvoUserContent`, `prepModeLine`, `prepSizeMode`; the round-draft code reaches the prep only through it).
- Builder UI text goes in `lib/copy.ts`, English only (objection 5).
- TDD: the failing test first in every task.
- In a worktree, `npm run build` and `npm run type-check` are both required (CLAUDE.md, "Gotchas"). The build needs dummy Firebase env values; run it as one line:

```
NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1 npm run build
```

  Run `build` before `type-check`. Never commit `lib/build-info.json`.
- Do not read any file whose name starts with `.env`.
- Commit messages end with the attribution lines the session gives.

## Review Focus

1. **A stale page cache.** The page's notes query says there is a note, but a fresh read at the click finds none (it was folded in another tab) and there are no reports: the click must say "nothing new", write nothing to the clipboard and not stamp "Prep copied". Pinned in Task 4.
2. **After an import folds the notes and reports, the button turns off without a reload.** `useUpdateBrief` must invalidate the new build-reports query as it does the notes query. Pinned in Task 2.
3. **Pressing one copy button while the other runs.** Both share the error and notice state; each is disabled while the other copies. Pinned in Task 3.
4. **The three blocks cannot drift from the full prep.** The test compares the `<notes>`, `<build_status>` and `<prep_stamp>` blocks of both outputs byte for byte on a fixture with a note, a report and a stamp. Pinned in Task 1.
5. **The brief or the project still loading.** Before the brief query answers, the button must not show "No brief yet"; before the project answers, it must not show "brief changed" for a missing `payload_pasted_version`. `whatsNewBlock` takes `undefined` for "not loaded" and does not block on that input then; `null` for the pasted version means "loaded, never pasted" and does block. Pinned in Task 2.
6. **The brief moved between page load and click.** The page's brief is v3 and matches the last import, but by the click a note's lock contest has made it v4. The click's fresh read must refuse with `brief_moved`, copy nothing and stamp nothing. Pinned in Task 4.

---

### Task 1: Shared block renderers and `buildWhatsNewPrompt`

**Files:**
- Modify: `lib/agent/next-convo-prompt.ts` (lines 182-217, plus a new export after line 217)
- Modify: `lib/agent/__tests__/next-convo-prompt-pin.test.ts` (one new pin)
- Create: `lib/agent/__tests__/whats-new-prompt.test.ts`

**Interfaces:**
- Produces: `export function whatsNewHeader(briefVersion: number): string` (the header names the version, so it is a function, not a constant); `export function buildWhatsNewPrompt(input: WhatsNewPromptInput): string` with `export type WhatsNewPromptInput = Omit<NextConvoPromptInput, 'sessionCount' | 'language'>` (so `{ currentBrief: BriefContent | null; notes: BriefNote[]; stamp: PrepStamp; reports?: BuildReport[]; latestReportAt?: string | null; projectTitle: string }`).

- [ ] **Step 1: Pin the current user content on a second fixture, on the unchanged code**

The existing pin covers a brief, one note, no reports, a session count and a language. Add one that covers the other paths the split touches: no brief, a report, `latestReportAt`, no session count. In `lib/agent/__tests__/next-convo-prompt-pin.test.ts`, add `buildNextConvoUserContent` to the import from `'../next-convo-prompt'`, add `BuildReport` to the type import, and append:

```ts
const report: BuildReport = {
  id: 'rep9',
  repo: 'nicolovejoy/cafe',
  brief_version_checked: 2,
  posted_at: '2026-11-15T19:05:00Z',
  folded_at: null,
  body_hash: 'h',
  live: [{ what: 'Calendar', checked: 'opened it' }],
  merged: [],
  proposed: [],
  questions: ['Weekly or monthly?'],
}

// Taken on the code before the tail blocks were split into shared renderers.
const PIN_USER_REPORTS_LENGTH = 0 // RECORD
const PIN_USER_REPORTS_SHA = 'RECORD'

describe('next-convo user content pin', () => {
  it('buildNextConvoUserContent with no brief, a note and a report is unchanged', () => {
    const content = buildNextConvoUserContent({
      currentBrief: null,
      notes: [note],
      stamp: { brief_version: 3, note_ids: ['noteGift1'], report_ids: ['rep9'] },
      reports: [report],
      latestReportAt: '2026-11-15T19:05:00Z',
      projectTitle: "Sam's Cafe",
    })
    expect(content.length).toBe(PIN_USER_REPORTS_LENGTH)
    expect(sha256(content)).toBe(PIN_USER_REPORTS_SHA)
  })
})
```

If `BuildReport` requires fields this literal lacks, add them with plain values (type-check is the judge); do not remove any.

- [ ] **Step 2: Record the two values from the unchanged code**

Run: `npx vitest run lib/agent/__tests__/next-convo-prompt-pin.test.ts`
Expected: the new test FAILS, printing the received length and hash. Paste them into `PIN_USER_REPORTS_LENGTH` and `PIN_USER_REPORTS_SHA`, run again, expect PASS (all four tests). `git diff lib/agent/next-convo-prompt.ts` must be empty at this point.

- [ ] **Step 3: Commit the pin alone**

```bash
git add lib/agent/__tests__/next-convo-prompt-pin.test.ts
git commit -m "test: pin the next-convo user content with a report and no brief"
```

- [ ] **Step 4: Write the failing tests for the new block**

Create `lib/agent/__tests__/whats-new-prompt.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  buildWhatsNewPrompt,
  buildNextConvoUserContent,
  whatsNewHeader,
} from '../next-convo-prompt'
import { BRIEF_CHAR_BUDGET, briefSizeChars } from '../brief-size'
import { BRIEF_CURATION_GUIDE } from '../curation-guide'
import type { BriefContent, BriefNote, BuildReport } from '@/lib/types'

// "Copy what's new": the short block for a comms conversation that already
// holds the full prep. Its notes, build status and stamp blocks must be the
// full prep's, byte for byte.

const brief: BriefContent = {
  problem: 'Customers cannot order online',
  target_users: 'Local cafe regulars',
  features: ['Online ordering'],
  constraints: 'Must work on mobile',
  additional_context: '',
  decisions: [{ topic: 'Payments', decision: 'Stripe only', locked: true }],
  open_risks: ['No plan yet for first 10 users'],
}

const note: BriefNote = {
  id: 'noteGift1',
  session_id: 'sess4',
  created_at: '2026-10-28T18:00:00.000Z',
  folded_at: null,
  text: 'Maker wants to sell gift cards online.',
  decisions: [{ topic: 'Gift cards', decision: 'Sell gift cards online' }],
  risks_added: [{ text: 'Gift-card fraud path undefined', owner: 'builder' }],
  risks_resolved: [],
  lock_reversals: [],
}

const report: BuildReport = {
  id: 'rep9',
  repo: 'nicolovejoy/cafe',
  brief_version_checked: 2,
  posted_at: '2026-11-15T19:05:00Z',
  folded_at: null,
  body_hash: 'h',
  live: [{ what: 'Calendar', checked: 'opened it' }],
  merged: [],
  proposed: [],
  questions: ['Weekly or monthly?'],
}

const input = {
  currentBrief: brief,
  notes: [note],
  stamp: { brief_version: 3, note_ids: ['noteGift1'], report_ids: ['rep9'] },
  reports: [report],
  latestReportAt: '2026-11-15T19:05:00Z',
  projectTitle: "Sam's Cafe",
}

// From "<tag" through "</tag>".
const block = (text: string, tag: string) => {
  const start = text.indexOf(`<${tag}`)
  const end = text.indexOf(`</${tag}>`)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return text.slice(start, end + `</${tag}>`.length)
}

describe('buildWhatsNewPrompt', () => {
  it('opens with the header, which says it is only what is new, for a conversation with the full prep', () => {
    const text = buildWhatsNewPrompt(input)
    expect(text.startsWith(`${whatsNewHeader(3)}\n\n<project>`)).toBe(true)
    expect(text.startsWith("WHAT'S NEW SINCE THE LAST IMPORT")).toBe(true)
    expect(whatsNewHeader(3)).toContain('already has the full next-convo prep')
  })

  // The guard the button cannot give: an app-drafted round approved by one tap
  // moves the brief without this conversation. The agent checks the version
  // from what it holds and stops.
  it('tells the agent the version, how to check it from what it holds, and to stop and ask when it does not match', () => {
    const header = whatsNewHeader(7)
    expect(header).toContain('This block is for brief v7.')
    expect(header).toContain('take the "brief_version" in the last <prep_stamp> you saw in this conversation')
    expect(header).toContain('add one if you gave me a payload after that prep')
    expect(header).toContain('If the result is not 7')
    expect(header).toContain('do not write a payload')
    expect(header).toContain('ask me for the full prep')
    // The version in the text is the stamp's, wherever it is used.
    expect(buildWhatsNewPrompt({ ...input, stamp: { ...input.stamp, brief_version: 12 } })).toContain('This block is for brief v12.')
  })

  it('carries the title, the version, the size against the budget and the mode line', () => {
    const text = buildWhatsNewPrompt(input)
    expect(block(text, 'project')).toBe(`<project>\nTitle: Sam's Cafe\n</project>`)
    const size = briefSizeChars(brief).toLocaleString('en-US')
    expect(block(text, 'current_brief')).toBe(
      `<current_brief version="3">\n` +
        `Current size: ${size} characters (budget ${BRIEF_CHAR_BUDGET.toLocaleString('en-US')}).\n` +
        `Under budget: send "brief_patch".\n` +
        `The brief text is not repeated here.\n` +
        `</current_brief>`
    )
  })

  it('has the full prep\'s notes, build status and stamp blocks, byte for byte', () => {
    const text = buildWhatsNewPrompt(input)
    const full = buildNextConvoUserContent({ ...input, sessionCount: 4, language: 'en' })
    for (const tag of ['notes', 'build_status', 'prep_stamp']) {
      expect(block(text, tag)).toBe(block(full, tag))
    }
    expect(block(text, 'notes')).toContain('<note id="noteGift1"')
    expect(block(text, 'build_status')).toContain('<report id="rep9"')
    expect(block(text, 'prep_stamp')).toBe(
      '<prep_stamp>\n{"brief_version":3,"note_ids":["noteGift1"],"report_ids":["rep9"]}\n</prep_stamp>'
    )
  })

  it('puts the blocks in the prep\'s order and ends with the stamp', () => {
    const text = buildWhatsNewPrompt(input)
    const at = ['<project>', '<current_brief', '<notes>', '<build_status>', '<prep_stamp>'].map((t) => text.indexOf(t))
    expect(at.every((i, k) => i > -1 && (k === 0 || i > at[k - 1]))).toBe(true)
    expect(text.endsWith('</prep_stamp>')).toBe(true)
  })

  it('leaves out the instruction body, the curation guide, the brief JSON and the session and language lines', () => {
    const text = buildWhatsNewPrompt(input)
    expect(text).not.toContain('NEXT-CONVO PREP')
    expect(text).not.toContain('"_payload_type"')
    expect(text).not.toContain(BRIEF_CURATION_GUIDE.slice(0, 80))
    expect(text).not.toContain('Customers cannot order online')
    expect(text).not.toContain('Sessions so far')
    expect(text).not.toContain("Maker's language")
  })

  it('renders the none line when there are no reports, as the prep does', () => {
    const text = buildWhatsNewPrompt({ ...input, reports: undefined, latestReportAt: undefined })
    expect(block(text, 'build_status')).toBe(
      '<build_status>\nNo new build report since the brief was last curated.\n</build_status>'
    )
  })

  it('uses the prep\'s mode line for any size (the button decides when it can be pressed)', () => {
    const big = { ...brief, problem: 'x'.repeat(BRIEF_CHAR_BUDGET + 1) }
    expect(buildWhatsNewPrompt({ ...input, currentBrief: big })).toContain(
      'Over budget: this round, send the whole "brief", rewritten and trimmed to fit.'
    )
    expect(buildWhatsNewPrompt({ ...input, currentBrief: null })).toContain('No brief yet: send the whole "brief".')
  })
})
```

- [ ] **Step 5: Run it to see it fail**

Run: `npx vitest run lib/agent/__tests__/whats-new-prompt.test.ts`
Expected: FAIL, `buildWhatsNewPrompt` and `whatsNewHeader` are not exported.

- [ ] **Step 6: Split the renderers and add the new function in `lib/agent/next-convo-prompt.ts`**

Add these private helpers above `buildNextConvoUserContent`, each holding exactly the text it replaces (move the strings, do not retype them):
- `function shownBrief(currentBrief: BriefContent | null): BriefContent | null` — today's `shown` expression, with its two comments.
- `function briefSizeSentence(shown: BriefContent | null): string` — returns `` `Current size: ${size} characters (budget ${budget}).` `` with `size` counted as today (`shown ? briefSizeChars(shown) : 0`).
- `function renderTailBlocks({ notes, stamp, reports, latestReportAt }: { notes: BriefNote[]; stamp: PrepStamp; reports: BuildReport[]; latestReportAt: string | null }): string[]` — returns the three strings today's array ends with: the `<notes>` block, the `renderBuildStatusBlock(...)` call, the `<prep_stamp>` block.

`buildNextConvoUserContent` then builds `<current_brief>` from `briefSizeSentence(shown)` followed by today's `' The size is counted without spacing and line breaks, so the layout below does not add to it.'` on the same line, and ends its array with `...renderTailBlocks({ notes, stamp, reports, latestReportAt })`. Keep its defaults (`reports = []`, `latestReportAt = null`) and its comment.

Export the input type: `export type WhatsNewPromptInput = Omit<NextConvoPromptInput, 'sessionCount' | 'language'>`.

Add after `buildNextConvoUserContent` (exact text, it is the prompt):

```ts
// The header of "Copy what's new". The comms conversation already holds the
// instructions and the brief from a full prep; this says so and what to do.
// The version check is the guard the button cannot give: a round the app
// drafted and an owner approved moves the brief (and payload_pasted_version)
// without this conversation, so the agent checks from what it holds.
export function whatsNewHeader(briefVersion: number): string {
  return `WHAT'S NEW SINCE THE LAST IMPORT, for this conversation, which already has the full next-convo prep.
The instructions and the brief are not repeated here. The brief is the one from the full prep earlier in this conversation, with the changes of the last payload I imported from you. Below are only the notes and build reports added since then: fold them in by the same rules. When I say "give me the output", copy the new <prep_stamp> below as \`_prep_stamp\`, not an earlier one.
This block is for brief v${briefVersion}. Check that first: take the "brief_version" in the last <prep_stamp> you saw in this conversation, and add one if you gave me a payload after that prep (one, however many drafts). If the result is not ${briefVersion}, the brief changed in a way you have not seen: do not write a payload; tell me, and ask me for the full prep.`
}

// The Brief tab's "Copy what's new" button: the header, the title, the brief's
// version, size and mode line, then the same notes, build status and stamp
// blocks as the full prep. No instruction body and no brief JSON.
export function buildWhatsNewPrompt({
  currentBrief,
  notes,
  stamp,
  reports = [],
  latestReportAt = null,
  projectTitle,
}: WhatsNewPromptInput): string
```

Its body joins with `'\n\n'`: `whatsNewHeader(stamp.brief_version)`; `` `<project>\nTitle: ${projectTitle}\n</project>` ``; `` `<current_brief version="${stamp.brief_version}">\n${briefSizeSentence(shownBrief(currentBrief))}\n${prepModeLine(currentBrief)}\nThe brief text is not repeated here.\n</current_brief>` ``; then `...renderTailBlocks({ notes, stamp, reports, latestReportAt })`.

- [ ] **Step 7: Run the prompt suites: the new tests pass and nothing moved**

Run: `npx vitest run lib/agent/__tests__/whats-new-prompt.test.ts lib/agent/__tests__/next-convo-prompt.test.ts lib/agent/__tests__/next-convo-prompt-pin.test.ts lib/agent/__tests__/prep-prompts-snapshot.test.ts lib/agent/__tests__/prep-server.test.ts lib/agent/__tests__/build-reports-prep.test.ts`
Expected: all PASS, no snapshot written or obsolete. `git status` shows no change under `__snapshots__`. The two pins (the old one and Step 1's) passing is the proof that both outputs are byte-identical.

- [ ] **Step 8: Commit**

```bash
git add lib/agent/next-convo-prompt.ts lib/agent/__tests__/whats-new-prompt.test.ts
git commit -m "Prep: buildWhatsNewPrompt shares the notes, build status and stamp blocks with the full prep"
```

---

### Task 2: When the button can be pressed, its copy, and a build-reports query

**Files:**
- Create: `lib/builder/whats-new.ts`
- Create: `lib/builder/__tests__/whats-new.test.ts`
- Modify: `lib/copy.ts` (the `brief` section, next to `copyPrep` at line 469)
- Modify: `lib/query/keys.ts` (one key)
- Modify: `lib/query/hooks.ts` (new `useBuildReports` after `useBriefNotes` at line 721; one invalidation in `useUpdateBrief`'s `onSuccess` at line 710)
- Modify: `lib/query/__tests__/use-update-brief.test.tsx` (one test)

**Interfaces:**
- Consumes: `prepSizeMode` from `lib/agent/next-convo-prompt.ts`.
- Produces:
  - `export type WhatsNewBlock = 'no_brief' | 'over_budget' | 'brief_moved' | 'nothing_new' | null`
  - `export function whatsNewBlock(args: { briefContent: BriefContent | null | undefined; briefVersion: number | undefined; pastedVersion: number | null | undefined; noteCount: number | undefined; reportCount: number | undefined }): WhatsNewBlock` — `undefined` means "not loaded yet" for every input; `pastedVersion: null` means "loaded, never pasted".
  - `copy.brief.copyWhatsNew: string`, `copy.brief.whatsNewBlocked: Record<'no_brief' | 'over_budget' | 'brief_moved' | 'nothing_new', string>`
  - `queryKeys.buildReports(projectId: string | undefined)` → `['build-reports', projectId]`
  - `export function useBuildReports(projectId: string | undefined)`: a `useQuery<{ reports: BuildReport[]; latest_posted_at: string | null }>` on `GET /api/build-status?project_id=…`, `enabled: !!projectId`, throwing `'Failed to load build reports'` on a non-OK answer. Same shape as `useBriefNotes`.

- [ ] **Step 1: Write the failing tests**

Create `lib/builder/__tests__/whats-new.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { whatsNewBlock } from '../whats-new'
import { BRIEF_CHAR_BUDGET } from '@/lib/agent/brief-size'
import { copy } from '@/lib/copy'
import type { BriefContent } from '@/lib/types'

const small: BriefContent = {
  problem: 'Orders are slow',
  target_users: '',
  features: [],
  constraints: '',
  additional_context: '',
  decisions: [],
  open_risks: [],
}
const empty: BriefContent = { ...small, problem: '' }
const big: BriefContent = { ...small, problem: 'x'.repeat(BRIEF_CHAR_BUDGET + 1) }

// The brief is v3 and the last import produced v3, unless a test says otherwise.
const at = (o: Partial<Parameters<typeof whatsNewBlock>[0]>) =>
  whatsNewBlock({ briefContent: small, briefVersion: 3, pastedVersion: 3, noteCount: 1, reportCount: 0, ...o })

describe('whatsNewBlock', () => {
  it('lets the button be pressed with a note, or with a report and no note', () => {
    expect(at({})).toBeNull()
    expect(at({ noteCount: 0, reportCount: 2 })).toBeNull()
  })

  it('is nothing_new with no unfolded note and no unfolded report', () => {
    expect(at({ noteCount: 0, reportCount: 0 })).toBe('nothing_new')
  })

  it('does not block on counts it does not know yet', () => {
    expect(at({ noteCount: undefined, reportCount: 0 })).toBeNull()
    expect(at({ noteCount: 0, reportCount: undefined })).toBeNull()
  })

  it('asks for the full prep when there is no brief, or it is empty, or over budget', () => {
    expect(at({ briefContent: null })).toBe('no_brief')
    expect(at({ briefContent: empty })).toBe('no_brief')
    expect(at({ briefContent: big })).toBe('over_budget')
  })

  it('is brief_moved when the brief is not the version the last import produced', () => {
    expect(at({ briefVersion: 4, pastedVersion: 3 })).toBe('brief_moved')
  })

  it('is brief_moved when nothing was ever pasted: no comms conversation holds this brief', () => {
    expect(at({ pastedVersion: null })).toBe('brief_moved')
  })

  it('does not block on the version while the brief or the project is still loading', () => {
    expect(at({ briefVersion: undefined, pastedVersion: 2 })).toBeNull()
    expect(at({ pastedVersion: undefined })).toBeNull()
  })

  it('does not block on size while the brief is still loading', () => {
    expect(at({ briefContent: undefined })).toBeNull()
  })

  it('orders the reasons no_brief, over_budget, brief_moved, nothing_new', () => {
    const none = { noteCount: 0, reportCount: 0 }
    expect(at({ ...none, briefContent: null, briefVersion: 4 })).toBe('no_brief')
    expect(at({ ...none, briefContent: big, briefVersion: 4 })).toBe('over_budget')
    expect(at({ ...none, briefVersion: 4 })).toBe('brief_moved')
    expect(at({ ...none })).toBe('nothing_new')
  })
})

describe('copy: what\'s new', () => {
  it('names the button and says why it is off', () => {
    expect(copy.brief.copyWhatsNew).toBe("Copy what's new")
    expect(copy.brief.whatsNewBlocked.nothing_new).toBe('Nothing new since the last import: no new notes or build reports.')
    expect(copy.brief.whatsNewBlocked.no_brief).toBe('No brief yet, so this round needs the whole brief: copy the full prep.')
    expect(copy.brief.whatsNewBlocked.over_budget).toBe('The brief is over budget, so this round needs the whole brief: copy the full prep.')
    expect(copy.brief.whatsNewBlocked.brief_moved).toBe(
      'The brief changed outside the last import, so the comms conversation does not hold it: copy the full prep.'
    )
  })
})
```

Append to `lib/query/__tests__/use-update-brief.test.tsx` (inside the `describe`; add `queryKeys` import from `'../keys'`):

```tsx
  // After an import folds them, "Copy what's new" must see the reports gone
  // without a reload, as it sees the notes gone.
  it('invalidates the build reports along with the notes on success', async () => {
    fetchMock.mockResolvedValue(json({ id: 'b1', version: 4 }))
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const spy = vi.spyOn(client, 'invalidateQueries')
    const own = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useUpdateBrief(), { wrapper: own })
    await act(() => result.current.mutateAsync({ project_id: 'p1', content: { problem: 'x' } }))
    const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey))
    expect(keys).toContain(JSON.stringify(queryKeys.briefNotes('p1')))
    expect(keys).toContain(JSON.stringify(queryKeys.buildReports('p1')))
  })
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run lib/builder/__tests__/whats-new.test.ts lib/query/__tests__/use-update-brief.test.tsx`
Expected: FAIL (module `../whats-new` missing; `queryKeys.buildReports` is not a function).

- [ ] **Step 3: Implement**

- `lib/builder/whats-new.ts`: `whatsNewBlock` as in the Interfaces block. Order: (1) if `briefContent !== undefined`, `prepSizeMode(briefContent)` of `'no_brief'` or `'over_budget'` is returned; (2) `'brief_moved'` when `briefVersion !== undefined && pastedVersion !== undefined && (pastedVersion === null || pastedVersion !== briefVersion)`; (3) `'nothing_new'` when `noteCount === 0 && reportCount === 0`; else `null`. A file comment says what it is for (the button's disabled state from the page's caches, and the click-time check on fresh reads), that a whole-brief round cannot be a patch from memory, and that `brief_moved` misses a round the app drafted and an owner approved (it sets `payload_pasted_version` too), which the version check in `whatsNewHeader` covers.
- `lib/copy.ts`, in `brief` after `copied: 'Copied!'`, the strings exactly as the test pins them, with a comment: `// "Copy what's new" (next to Copy prep): only the notes, build reports and stamp, for a comms conversation that already has the full prep. The line says why it is off.`
- `lib/query/keys.ts`: `buildReports: (projectId: string | undefined) => ['build-reports', projectId] as const,` after `briefNotes`.
- `lib/query/hooks.ts`: `useBuildReports` as in Interfaces (import `BuildReport` from `@/lib/types` if not imported), with a comment: `// The build reports not yet folded into the brief, for "Copy what's new"'s disabled state. The copy itself reads them fresh.` In `useUpdateBrief`'s `onSuccess`, after the `briefNotes` line: `queryClient.invalidateQueries({ queryKey: queryKeys.buildReports(variables.project_id) })`.

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run lib/builder/__tests__/whats-new.test.ts lib/query/__tests__/use-update-brief.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/builder/whats-new.ts lib/builder/__tests__/whats-new.test.ts lib/copy.ts lib/query/keys.ts lib/query/hooks.ts lib/query/__tests__/use-update-brief.test.tsx
git commit -m "Brief tab: when Copy what's new can be pressed, its copy, and a build reports query"
```

---

### Task 3: The button on the ferry desk

**Files:**
- Modify: `components/builder/FerryDesk.tsx` (props type lines 18-45, destructuring lines 95-118, the actions row lines 271-304)
- Modify: `components/builder/__tests__/FerryDesk.test.tsx` (the `renderDesk` helper lines 32-63, new tests after line 197)

**Interfaces:**
- Consumes: `WhatsNewBlock` from `lib/builder/whats-new.ts`; `copy.brief.copyWhatsNew`, `copy.brief.whatsNewBlocked`.
- Produces: four new required `FerryDesk` props: `copyingWhatsNew: boolean`, `whatsNewCopied: boolean` (2 s flash owned by the parent, like `prepCopied`), `onCopyWhatsNew: () => void`, `whatsNewBlocked: WhatsNewBlock`.

- [ ] **Step 1: Write the failing tests**

In `renderDesk`, add `onCopyWhatsNew: vi.fn()` to `handlers`, and `copyingWhatsNew={false}`, `whatsNewCopied={false}`, `whatsNewBlocked={null}` next to `copyingPrep={false}`. Then add, after the "Copy prep is disabled…" test:

```tsx
  describe("Copy what's new", () => {
    const whatsNew = () => screen.getByRole('button', { name: /Copy what's new/ }) as HTMLButtonElement

    it('sits next to Copy prep and calls onCopyWhatsNew', () => {
      const h = renderDesk()
      fireEvent.click(whatsNew())
      expect(h.onCopyWhatsNew).toHaveBeenCalledTimes(1)
      expect(h.onCopyPrep).not.toHaveBeenCalled()
      expect(screen.queryByTestId('whats-new-blocked')).toBeNull()
    })

    it.each(['nothing_new', 'no_brief', 'over_budget', 'brief_moved'] as const)('is off for %s, with the reason as its title and a line', (reason) => {
      const h = renderDesk({ whatsNewBlocked: reason })
      expect(whatsNew().disabled).toBe(true)
      expect(whatsNew().getAttribute('title')).toBe(copy.brief.whatsNewBlocked[reason])
      expect(screen.getByTestId('whats-new-blocked').textContent).toBe(copy.brief.whatsNewBlocked[reason])
      fireEvent.click(whatsNew())
      expect(h.onCopyWhatsNew).not.toHaveBeenCalled()
      // The full prep stays available.
      expect((screen.getByRole('button', { name: /Copy next-convo prep/ }) as HTMLButtonElement).disabled).toBe(false)
    })

    it('is off with no reason line while the project loads', () => {
      renderDesk({ copyPrepDisabled: true, whatsNewBlocked: 'nothing_new' })
      expect(whatsNew().disabled).toBe(true)
      expect(screen.queryByTestId('whats-new-blocked')).toBeNull()
    })

    it('each copy button is off while the other copies', () => {
      renderDesk({ copyingPrep: true })
      expect(whatsNew().disabled).toBe(true)
      cleanup()
      renderDesk({ copyingWhatsNew: true })
      const buttons = screen.getAllByRole('button') as HTMLButtonElement[]
      const full = buttons.find((b) => b.textContent?.includes(copy.brief.copyPrep))!
      expect(full.disabled).toBe(true)
    })

    it('flashes Copied! on itself only', () => {
      renderDesk({ whatsNewCopied: true })
      expect(screen.getByRole('button', { name: /Copy next-convo prep/ })).toBeTruthy()
      expect(screen.queryByRole('button', { name: /Copy what's new/ })).toBeNull()
      expect(screen.getAllByText(copy.brief.copied)).toHaveLength(1)
    })
  })
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run components/builder/__tests__/FerryDesk.test.tsx`
Expected: the new tests FAIL (no "Copy what's new" button); the old ones still pass.

- [ ] **Step 3: Implement in `components/builder/FerryDesk.tsx`**

- Add the four props to `FerryDeskProps` with one-line comments, and to the destructuring.
- Change the full prep button's `disabled` to `copyPrepDisabled || copyingWhatsNew`.
- Right after it, a second `LoadingButton variant="secondary"`: `icon={whatsNewCopied ? Check : ClipboardCopy}`, `loading={copyingWhatsNew}`, `disabled={copyPrepDisabled || copyingPrep || whatsNewBlocked !== null}`, `title={whatsNewBlocked ? copy.brief.whatsNewBlocked[whatsNewBlocked] : undefined}`, `onClick={onCopyWhatsNew}`, label `whatsNewCopied ? copy.brief.copied : copy.brief.copyWhatsNew`.
- After the actions row's closing `</div>` and before the `notices` block: `{!copyPrepDisabled && whatsNewBlocked && <p data-testid="whats-new-blocked" className="text-xs text-brand-ink-soft">{copy.brief.whatsNewBlocked[whatsNewBlocked]}</p>}`.
- Update the file's top comment if it lists the desk's actions.

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run components/builder/__tests__/FerryDesk.test.tsx`
Expected: PASS, every test. (`BuilderProjectView.tsx` does not type-check until Task 4; vitest does not care.)

- [ ] **Step 5: Commit**

```bash
git add components/builder/FerryDesk.tsx components/builder/__tests__/FerryDesk.test.tsx
git commit -m "Ferry desk: a Copy what's new button next to Copy prep"
```

---

### Task 4: One copy handler for both buttons

**Files:**
- Modify: `components/builder/BuilderProjectView.tsx` (imports lines 26-50; state lines 551 and 578-584; `handleCopyPayload` lines 709-824; the comment and `FerryDesk` props lines 1077-1104)
- Modify: `components/builder/__tests__/BuilderProjectView.copyPrep.test.tsx` (new `describe` at the end)

**Interfaces:**
- Consumes: `buildWhatsNewPrompt` (Task 1); `whatsNewBlock`, `useBuildReports`, `queryKeys.buildReports`, `copy.brief.whatsNewBlocked` (Task 2); the four `FerryDesk` props (Task 3).
- Produces: nothing used later.

- [ ] **Step 1: Write the failing tests**

Append to `components/builder/__tests__/BuilderProjectView.copyPrep.test.tsx`:

```tsx
// "Copy what's new": the same reads, stamp and notices as Copy prep, a shorter text.
describe("Brief tab: copy what's new", () => {
  const aNote = { id: 'n1', created_at: '2026-11-14T10:00:00.000Z', text: 'A note', decisions: [], risks_added: [], risks_resolved: [], lock_reversals: [] }
  const noReports = { reports: [], latest_posted_at: null }

  // setAnswers, and the last import produced the brief the page shows (v3),
  // so the brief_moved guard is quiet unless a test changes it.
  function setWhatsNewAnswers(a: Parameters<typeof setAnswers>[0], pastedVersion: number | undefined = 3) {
    setAnswers(a)
    answers['/api/projects'] = { ...(answers['/api/projects'] as object), payload_pasted_version: pastedVersion }
  }

  function renderView() {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BuilderProjectView projectId="p1" />
      </QueryClientProvider>
    )
  }
  const whatsNewButton = async () => (await screen.findByRole('button', { name: /Copy what's new/ })) as HTMLButtonElement
  const prepCopiedPatches = () =>
    apiFetch.mock.calls.filter(([url, init]) => {
      const opts = init as RequestInit | undefined
      return url.startsWith('/api/projects') && opts?.method === 'PATCH' && String(opts.body).includes('prep_copied_at')
    })

  it('copies the header, notes, build status and stamp, without the instructions or the brief, and stamps Prep copied', async () => {
    setWhatsNewAnswers({ reports: { reports: [report('r1')], latest_posted_at: '2026-11-14T18:00:00.000Z' }, notes: [aNote] })
    renderView()
    const button = await whatsNewButton()
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const text = writeText.mock.calls[0][0] as string
    expect(text.startsWith("WHAT'S NEW SINCE THE LAST IMPORT")).toBe(true)
    expect(text).toContain('Title: Cafe')
    expect(text).toContain('<current_brief version="3">')
    expect(text).toContain('<note id="n1"')
    expect(text).toContain('<report id="r1"')
    expect(stampOf(text)).toEqual({ brief_version: 3, note_ids: ['n1'], report_ids: ['r1'] })
    expect(text).not.toContain('NEXT-CONVO PREP')
    expect(text).not.toContain('Orders are slow')
    expect(text).not.toContain('Sessions so far')
    await waitFor(() => expect(prepCopiedPatches()).toHaveLength(1))
    expect(await screen.findByText(new RegExp(copy.brief.copyPrepReports(1)))).toBeTruthy()
  })

  it('is off with the nothing-new line when there is no note and no report', async () => {
    setWhatsNewAnswers({ reports: noReports })
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.nothing_new)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('is off with the brief-changed line when the brief is not the version the last import produced', async () => {
    setWhatsNewAnswers({ reports: noReports, notes: [aNote] }, 2)
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.brief_moved)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('is off with the brief-changed line when nothing was ever pasted', async () => {
    setWhatsNewAnswers({ reports: noReports, notes: [aNote] }, undefined)
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.brief_moved)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('copies nothing and stamps nothing when the brief moved between page load and click', async () => {
    setWhatsNewAnswers({ reports: noReports })
    // The page reads v3, which the last import produced. By the click a note
    // has contested a lock and the brief is v4: the fresh reads say so.
    let briefCalls = 0
    answers['/api/briefs'] = () => ({ version: ++briefCalls === 1 ? 3 : 4, content: { problem: 'Orders are slow' } })
    let noteCalls = 0
    answers['/api/briefs/notes'] = () => ({ brief_id: 'b1', brief_version: ++noteCalls === 1 ? 3 : 4, notes: [aNote] })
    renderView()
    const button = await whatsNewButton()
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    expect(await screen.findByText(copy.brief.whatsNewBlocked.brief_moved)).toBeTruthy()
    expect(writeText).not.toHaveBeenCalled()
    expect(prepCopiedPatches()).toHaveLength(0)
  })

  it('is off and asks for the full prep when the brief is over budget', async () => {
    setWhatsNewAnswers({ reports: noReports, notes: [aNote] })
    answers['/api/briefs'] = { version: 3, content: { problem: 'x'.repeat(20001) } }
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.over_budget)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('copies nothing and stamps nothing when the fresh read finds nothing new', async () => {
    setWhatsNewAnswers({ reports: noReports })
    // The page's query sees a note; the read made by the click finds it folded.
    let calls = 0
    answers['/api/briefs/notes'] = () => ({ brief_id: 'b1', brief_version: 3, notes: ++calls === 1 ? [aNote] : [] })
    renderView()
    const button = await whatsNewButton()
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    expect(await screen.findByText(copy.brief.whatsNewBlocked.nothing_new)).toBeTruthy()
    expect(writeText).not.toHaveBeenCalled()
    expect(prepCopiedPatches()).toHaveLength(0)
  })

  it('leaves Copy prep copying the whole prep', async () => {
    setAnswers({ reports: noReports, notes: [aNote] })
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect((writeText.mock.calls[0][0] as string).startsWith('NEXT-CONVO PREP')).toBe(true)
  })
})
```

If the `apiFetch` mock's typing rejects the two-argument destructuring, widen its signature to `vi.fn(async (url: string, _init?: RequestInit) => …)` and the `vi.mock` pass-through to `(...a: [string, RequestInit?])`; change nothing else in it.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run components/builder/__tests__/BuilderProjectView.copyPrep.test.tsx`
Expected: the new tests FAIL (no "Copy what's new" button, or its handler missing); the old ones pass.

- [ ] **Step 3: Implement in `components/builder/BuilderProjectView.tsx`**

- Imports: `buildWhatsNewPrompt` next to `buildNextConvoPrompt`; `useBuildReports` in the hooks import; `whatsNewBlock` from `@/lib/builder/whats-new`.
- State: `type CopyKind = 'full' | 'whats_new'` (module level, above `BriefTab`'s component). Replace `payloadCopied`/`setPayloadCopied` with `const [copiedKind, setCopiedKind] = useState<CopyKind | null>(null)` and `loadingPayload`/`setLoadingPayload` with `const [copying, setCopying] = useState<CopyKind | null>(null)`.
- After `useBriefNotes`: `const { data: buildReports } = useBuildReports(projectId)` and
  ```ts
  // "Copy what's new" from the page's caches; the click checks again on fresh reads.
  // brief undefined = still loading, so the size is not judged yet.
  // The project undefined = still loading; loaded with no payload_pasted_version = never pasted.
  const whatsNewBlocked = whatsNewBlock({
    briefContent: brief === undefined ? undefined : (brief?.content ?? null),
    briefVersion: brief === undefined ? undefined : (brief?.version ?? 0),
    pastedVersion: project ? (project.payload_pasted_version ?? null) : undefined,
    noteCount: briefNotes?.notes?.length,
    reportCount: buildReports?.reports?.length,
  })
  ```
- Rename `handleCopyPayload` to `handleCopy = async (kind: CopyKind) =>`. Changes inside, nothing else:
  - `setLoadingPayload(true/false)` → `setCopying(kind)` / `setCopying(null)`.
  - The session-count fallback read runs only for the full prep: `if (sessionCount === undefined && kind === 'full')`.
  - Build the stamp once (`const stamp = { brief_version, note_ids: …, report_ids: … }`, keeping the comment about every unfolded report). Then, before the clipboard write:
    ```ts
    if (kind === 'whats_new') {
      // A patch from memory needs something new to fold and a brief that may be patched.
      const block = whatsNewBlock({
        briefContent: currentBrief,
        briefVersion: brief_version,
        pastedVersion: project.payload_pasted_version ?? null,
        noteCount: notes.length,
        reportCount: reports.length,
      })
      if (block) {
        setCopyPrepNotice(copy.brief.whatsNewBlocked[block])
        queryClient.invalidateQueries({ queryKey: queryKeys.briefNotes(projectId) })
        queryClient.invalidateQueries({ queryKey: queryKeys.buildReports(projectId) })
        return
      }
    }
    const shared = { currentBrief, notes, stamp, reports, latestReportAt: latest_posted_at, projectTitle: project.title }
    const prompt =
      kind === 'full'
        ? buildNextConvoPrompt({ ...shared, sessionCount, language: project.language })
        : buildWhatsNewPrompt(shared)
    ```
  - `setPayloadCopied(true)` / the timeout → `setCopiedKind(kind)` / `setTimeout(() => setCopiedKind(null), 2000)`.
  - The notices and the `prep_copied_at` mutation stay exactly as they are, for both kinds.
- `FerryDesk` props: `copyingPrep={copying === 'full'}`, `prepCopied={copiedKind === 'full'}`, `onCopyPrep={() => handleCopy('full')}`, `copyingWhatsNew={copying === 'whats_new'}`, `whatsNewCopied={copiedKind === 'whats_new'}`, `onCopyWhatsNew={() => handleCopy('whats_new')}`, `whatsNewBlocked={whatsNewBlocked}`. In the comment above `<div ref={importCardRef}>`, `handleCopyPayload` becomes `handleCopy (both copy buttons)`.

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run components/builder/__tests__/BuilderProjectView.copyPrep.test.tsx components/builder/__tests__/FerryDesk.test.tsx`
Expected: PASS, every test, old and new.

- [ ] **Step 5: Commit**

```bash
git add components/builder/BuilderProjectView.tsx components/builder/__tests__/BuilderProjectView.copyPrep.test.tsx
git commit -m "Brief tab: Copy what's new shares Copy prep's reads, stamp and notices"
```

---

### Task 5: Verify and record

**Files:**
- Modify: `docs/changelog.md` (prepend under the intro paragraph)

- [ ] **Step 1: The whole suite and the checks**

Run, in order: `npm test`, `npm run lint`, the one-line build from Global Constraints, `npm run type-check`.
Expected: all green; `git status` shows no snapshot change and no `lib/build-info.json` staged.

- [ ] **Step 2: Prepend the changelog entry** (above the 2026-12-05 entries):

```
**2026-12-06 (Brief tab: Copy what's new):** Next to "Copy next-convo prep", a "Copy what's new" button copies only a short header, the title, the brief's version, size and patch-or-whole line, and the `<notes>`, `<build_status>` and `<prep_stamp>` blocks (`buildWhatsNewPrompt` in `lib/agent/next-convo-prompt.ts`, which shares those three renderers with the full prep; a second hash pin proves the full prep did not change). It is for a comms conversation that already holds the full prep. It writes the "Prep copied" stamp through the same handler (`handleCopy` in `BuilderProjectView.tsx`). It is off, with a line saying why, when the brief is missing or over budget, when the brief is not the version the last import produced or nothing was ever pasted (`brief_moved`: a hand edit, a Restore, a lock contest), and when there is nothing new since the last import; the full prep is the answer for the first three. The page reads the unfolded build reports for this (`useBuildReports`, invalidated by a brief save); the click reads everything fresh and refuses the same way. The header also tells the comms agent the brief version the block is for and to stop and ask for the full prep when that is not its last prep stamp's version plus one if it gave a payload since, which catches a round the app drafted and an owner approved (that sets `payload_pasted_version` too, so the button cannot tell).
```

Add the preview result line after Task 6 runs.

- [ ] **Step 3: Commit**

```bash
git add docs/changelog.md
git commit -m "docs: changelog entry for Copy what's new"
```

---

### Task 6: Headless preview check, `scripts/e2e-copy-whats-new.mjs`

**Files:**
- Create: `scripts/e2e-copy-whats-new.mjs`

Shape: copy `scripts/e2e-build-status.mjs` (create through Import JSON, `call()`, `openAdvanced()`, Mint, cleanup in `finally` with key revoke and project delete, `grade()`, `ALL PASS` exit code) and change what is listed below. Unfolded content comes from one build report, not a note: a note costs a note-writer call and needs a maker message.

- [ ] **Step 1: Write the script**

Header comment: what it checks (the steps below), "The throwaway brief is deleted and the key revoked at the end, pass or fail. Headless, Edge. Needs .ibuild4you-bypass + .test-admin-password. Usage: node scripts/e2e-copy-whats-new.mjs".

Differences from `e2e-build-status.mjs`:
- Launch: `import { chromium } from 'playwright'` (check the import `scripts/lib/preview-login.mjs` uses and match it) and `import { loginPage, BASE } from './lib/preview-login.mjs'`; `const browser = await chromium.launch({ channel: 'msedge' })`, `const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } })`, `const page = await ctx.newPage()`, then the clipboard stub from `scripts/e2e-261-prep-quick-batch.mjs` lines 15-20 (`page.addInitScript`, writes pushed to `window.__clip`), then `await loginPage(page)`.
- Import `{ bypassFor, goodReport, postReport }` from `./smoke-build-status.mjs`; no key file and no smoke subprocess. After Mint, read the key from the field, post one report in process: `postReport({ base: BASE, bypass: bypassFor(BASE), key, body: goodReport({ repo: REPO, project: slug, tag: stamp }) })`, grade status 201, then revoke at once on the Settings tab (as step 6 there) and set `keyLive = false`. The key is never printed.
- `REPO = 'nicolovejoy/e2e-copy-whats-new'`, title `E2E copy what's new ${stamp} — delete me`, no `welcome_message`, `requester_email: \`whats-new-${stamp}@example.com\``.

Graded steps, in order (`btn = page.getByRole('button', { name: "Copy what's new" })`):
1. Before the report: open `${BASE}/projects/${slug}?tab=brief`, wait for `btn`. A brief made by Import JSON was never pasted, so grade: `btn` is disabled and `page.getByTestId('whats-new-blocked')` reads `The brief changed outside the last import, so the comms conversation does not hold it: copy the full prep.` Then read `v` from `GET /api/briefs?project_id=…` and set `PATCH /api/projects { project_id, payload_pasted_version: v }` (what a real import writes), grade 200, reload. Grade: `btn` is disabled and the line reads `Nothing new since the last import: no new notes or build reports.` Grade: `page.getByTestId('stamp-copied')` contains `never`.
2. Post the report (above). `GET /api/build-status` lists 1; keep its id as `reportId`.
3. Reload the Brief tab. Wait (up to 15 s, `page.waitForFunction` on the button's `disabled`, as `e2e-build-status.mjs` does for Copy prep) for `btn` to be enabled. Grade it. Click it. Wait for `window.__clip.length === 1`. Read `const text = await page.evaluate(() => window.__clip[0])`. Grade each:
   - starts with `WHAT'S NEW SINCE THE LAST IMPORT`;
   - contains `This block is for brief v${v}.` (the header's version check);
   - contains `Title: E2E copy what's new` and `<current_brief version="${v}">` (`v` from step 1);
   - contains `<notes>` and `<build_status>` with `<report id="${reportId}"`;
   - its `<prep_stamp>` JSON equals `{ brief_version: v, note_ids: [], report_ids: [reportId] }`;
   - does not contain `NEXT-CONVO PREP`, `"_payload_type"`, or the brief's `problem` text;
   - is under 4,000 characters (the full prep is over 18,000).
4. Grade: the notice `Includes 1 build report from Code.` shows; `page.getByTestId('stamp-copied')` no longer contains `never` (wait up to 10 s); `GET /api/projects?project_id=…` has a `prep_copied_at` newer than the script's start time.
5. Fold: `PUT /api/briefs` with `{ project_id, content: BRIEF, source: 'paste', prep_stamp }` (the parsed stamp), grade 200 and `folded_reports` equal to `[reportId]`; keep the answer's `version` as `v2`. Reload the Brief tab. Grade: `btn` disabled with the brief-changed line (the brief is `v2`, the last import still says `v`: the button guard at work). Then `PATCH /api/projects { project_id, payload_pasted_version: v2 }`, as a real import does, reload, and grade: `btn` disabled with the nothing-new line.
6. Screenshot the desk to the shot dir after step 3 (`whats-new-on.png`) and after step 5 (`whats-new-off.png`), `page.screenshot` only, no video or trace.

- [ ] **Step 2: Syntax check**

Run: `node --check scripts/e2e-copy-whats-new.mjs`
Expected: no output, exit 0.

- [ ] **Step 3: Commit**

```bash
git add scripts/e2e-copy-whats-new.mjs
git commit -m "e2e: preview check for Copy what's new"
```

---

## Preview check

Run by the controller after all tasks, from the main checkout (the script reads the gitignored `.ibuild4you-bypass` and `.test-admin-password` from the repo root).

1. Put the branch on preview: `git push origin copy-whats-new:preview --force`, then wait 1 to 2 minutes for https://preview.ibuild4you.com to rebuild.
2. Run `node scripts/e2e-copy-whats-new.mjs`.
3. Pass: it ends `ALL PASS`. Read `whats-new-on.png` and `whats-new-off.png` (Read tool): the two copy buttons side by side, same style; in the off shot the reason line sits under the buttons in small soft ink. Fail: any FAIL line, the line missing while the button is off, or the buttons wrapping onto separate rows at 1400 px.
4. Headless only; no headed flag. Add the result to the changelog entry from Task 5.
