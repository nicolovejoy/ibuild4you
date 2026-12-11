# One-Press Import: Warnings Show Before the Press. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every warning the Brief tab's import can raise shows under the paste box before the press, the Import button says "anyway" when one does, and the one press then runs through to the next step. It stops after the save only on a warning the preview did not show.

**Architecture:** One pure function, `pastePreview` (`lib/brief/paste-preview.ts`), computes the lines under the paste box and the warning kinds it showed in the same pass. `pastePreviewLines` stays as a wrapper for the round drafts and returns the lines it returned before (the three new import-warning lines are left out), so a round draft's stored preview and its approval email do not change. `FerryDesk` renders the lines and passes the kinds it rendered to `onImport` at the press. `BuilderProjectView` carries those kinds through the save, adds `size_chars` from `PUT /api/briefs`, and splits the import's warnings into predicted and unpredicted with a pure `splitImportWarnings` (`lib/builder/import-warnings.ts`). Only an unpredicted warning stops the flow. Predicted ones ride to the Conversations hand-over as `passedWarnings`.

**Tech Stack:** Next.js App Router, React 19, React Query, TypeScript, vitest with @testing-library/react (jsdom), headless Playwright on Edge for the preview check.

**Spec:** `docs/superpowers/specs/2026-12-11-one-press-import-warnings-design.md` (ruled by Nico, 2026-12-11: build this version; the stale-paste dialog stays a hard stop).

## Decisions on the spec's open points

1. **The kinds come from the same computation as the lines.** `pastePreview(...)` returns `{ lines, warnings }`, built in one pass: each warning line is pushed together with its kind. `pastePreviewLines(...)` becomes `pastePreview(...).lines` without the lines whose id is `size`, `ignored-fields` or `unstamped`; `FerryDesk` moves to `pastePreview`. Reason: a line and its kind are made by the same statement, so the preview and the kinds cannot disagree. The two round-draft callers of `pastePreviewLines` (`lib/rounds/validate.ts:169` and `:242`) keep compiling and keep their output.
2. **The kinds reach the import through `onImport`.** `FerryDesk` already computes the preview (`FerryDesk.tsx:172-175`). Its `onImport` and `onImportOnly` become `(shown: PasteWarnings | null) => void` and pass the warnings of the preview on screen at the click. `BuilderProjectView` passes them on to `handleImportJson` and `savePayload`. Reason: what the import compares against is exactly what the builder saw, with no second computation in the parent that could drift from the screen. The parent stores them with the saved brief (`savedBriefRef`) and with the stale-prep state, so a retry and Save anyway compare against the first press.

## Findings in the code the spec does not cover

- `pastePreviewLines` also feeds the round drafts (`lib/rounds/validate.ts:169`, `:242`; stored as `preview_lines`, shown in the approval email and on `/rounds/[id]`). The spec is about the Brief tab's paste box only, so the round drafts must not change: the wrapper filters out the three new line ids. The `lib/rounds` tests pass unedited, and Task 2 adds a test that the wrapper never returns a new id.
- `nextConvoImportWarnings` returns past-tense text ("They were saved", `lib/copy.ts:234-237`). The spec asks for forecast wording before the press, so the function gains a `when: 'before' | 'after'` argument, default `'after'`, and two forecast copy keys. The import and the round drafts keep `'after'`.
- `launchLoggedIn` (`scripts/lib/preview-login.mjs:119-129`) launches plain Chromium, not Edge. The new script launches `chromium.launch({ channel: 'msedge' })` and calls `loginPage(page)`, as `scripts/e2e-copy-whats-new.mjs:51-60` does.
- Neither `docs/runbooks.md` nor `docs/agent-behavior.md` describes the import's stop today. The spec's "wherever the import's stop is described" therefore becomes one new paragraph in `docs/runbooks.md` (Task 9).
- Builder copy is English only: `lib/copy-maker.ts:1-10` holds French for maker-facing screens alone, and `importAndStart` and its neighbours have no French counterpart. No French strings in this plan.
- The spec's "no preview at all (the preview returned no lines)" is read as `warnings === null`: the box was empty, the JSON did not parse, the preview threw, the patch had no brief to merge into, or the patch was "not evaluated". A whole brief that warns about nothing returns no lines but does return an evaluated `warnings` object. That is safe, because every kind is still compared on its own.
- After a stop, the continue buttons hand over with `passedWarnings: []`. The builder has just read every warning on the Brief tab.

## Global Constraints

- The stale-paste 409 (`stale_prep`) stays a hard stop with its own Save anyway. A refused paste (`patch_drop_unmatched`, `patch_no_brief`, validation errors) stays an error. `followUpMatchesImport` (`lib/builder/import-follow-up.ts`) is not changed: the next step still runs only when `import_applied` agrees with the button.
- `lib/rounds/approve.ts` is not changed.
- `pastePreview` stays pure and never throws: any failure gives `{ lines: [], warnings: null }`.
- Size thresholds come only from `lib/agent/brief-size.ts` (`BRIEF_CHAR_BUDGET` 20000, `BRIEF_WARN_CHARS` 16000), never a literal. Over means `chars > BRIEF_CHAR_BUDGET` and near means `chars >= BRIEF_WARN_CHARS`, as `briefSizeWarning` does today. Size is compared by level (none < near < over), never by text.
- All user-facing text lives in `lib/copy.ts` under `brief`. Builder copy is English only. Wording is a plain notice: forecast tense before the press, past tense on the hand-over.
- The Brief tab's standing size line (`sizeNotice`, `BuilderProjectView.tsx:648`) is unchanged.
- TDD: each task writes its tests first and runs them red.
- Test fixtures hold no word of a real brief. Use the cafe fixtures already in the component tests, or filler such as `Feature 01 …`.
- One branch, one PR, in a worktree. Build first: it needs dummy `NEXT_PUBLIC_FIREBASE_*` values in the environment. Then run BOTH `npm run build` and `npm run type-check`, then `npm run lint` and `npm test`.
- Browser checks run headless, on Edge (`channel: 'msedge'`), with screenshots only: no video, no trace with screenshots, no headed flag.

## Review Focus

1. The project is still loading at the press, and the payload carries `seed_questions` while the brief is in converge mode. The preview leaves out the ignored-fields line, so after the save the ignored warning is a surprise and the flow stops. Tests in Task 2 (line left out) and Task 3 (unpredicted).
2. The size crosses a threshold between the preview and the save. The preview said near and the saved brief is over by a few characters after the locks were restored: stop. The preview said over and the saved brief is near: run through, showing the server's text. Tests in Task 3.
3. A retry after a failed config PATCH (`savedBriefRef`). The preview is hidden then (`pasteBriefSaved`), so the press passes `null`. The retry must compare against the first press's warnings, not stop on everything and not run through blind. Test in Task 7.
4. A stale-prep 409, then Save anyway, on a payload whose preview showed only the unstamped or size line. It runs through on the warnings captured at the first press. Test in Task 7.
5. The builder edits the paste between two renders and presses at once. `onImport` gets the warnings of the text in the box at the click, and the button's label follows the live lines. Test in Task 6.

---

### Task 1: Size level, and ignored-field warnings worded as a forecast

**Files:**
- Modify: `lib/agent/brief-size.ts:6-27`
- Modify: `lib/api/import-payload.ts:157-181` (`nextConvoImportWarnings`)
- Modify: `lib/copy.ts:234-237` (two new keys next to `importIgnoredSeedQuestions` and `importIgnoredDirectives`)
- Test: `lib/agent/__tests__/brief-size.test.ts`, `lib/api/__tests__/import-payload.test.ts`

**Interfaces:**
- Produces in `lib/agent/brief-size.ts`:
  - `export type BriefSizeLevel = 'none' | 'near' | 'over'`
  - `export function briefSizeLevel(chars: number): BriefSizeLevel`
  - `briefSizeWarning` keeps its signature and output, and uses `briefSizeLevel`.
- Produces in `lib/api/import-payload.ts`: `nextConvoImportWarnings(projectUpdate: Record<string, unknown>, currentMode: SessionMode | undefined, when: 'before' | 'after' = 'after'): string[]`. The same conditions; `'before'` returns the forecast texts.
- Produces in `lib/copy.ts`, `copy.brief`:

```ts
importIgnoredSeedQuestionsForecast:
  'This payload includes seed questions, but the brief is in converge mode — seed questions are only sent in discover mode. They will be saved and will apply if the mode flips.',
importIgnoredDirectivesForecast:
  'This payload includes builder directives, but the brief is in discover mode — directives are only sent in converge mode. They will be saved and will apply if the mode flips.',
```

- [ ] **Step 1: Write the failing tests**

In `brief-size.test.ts`, a new `describe('briefSizeLevel')`:

```ts
it('is none below the warn share, near from it, over only above the budget', () => {
  expect(briefSizeLevel(BRIEF_WARN_CHARS - 1)).toBe('none')
  expect(briefSizeLevel(BRIEF_WARN_CHARS)).toBe('near')
  expect(briefSizeLevel(BRIEF_CHAR_BUDGET)).toBe('near')
  expect(briefSizeLevel(BRIEF_CHAR_BUDGET + 1)).toBe('over')
})
```

In `import-payload.test.ts`, inside `describe('nextConvoImportWarnings')`:

```ts
it('words the same warnings as a forecast before the press', () => {
  expect(nextConvoImportWarnings({ seed_questions: ['q'] }, 'converge', 'before')).toEqual([
    copy.brief.importIgnoredSeedQuestionsForecast,
  ])
  expect(nextConvoImportWarnings({ builder_directives: ['d'] }, 'discover', 'before')).toEqual([
    copy.brief.importIgnoredDirectivesForecast,
  ])
  expect(nextConvoImportWarnings({ seed_questions: ['q'] }, 'discover', 'before')).toEqual([])
})
it('keeps the past-tense text by default', () => {
  expect(nextConvoImportWarnings({ seed_questions: ['q'] }, 'converge')).toEqual([copy.brief.importIgnoredSeedQuestions])
})
```

- [ ] **Step 2: Run** `npx vitest run lib/agent/__tests__/brief-size.test.ts lib/api/__tests__/import-payload.test.ts`. Expected: FAIL, because `briefSizeLevel` is not exported and the forecast keys do not exist.

- [ ] **Step 3: Implement** `briefSizeLevel` and the `when` argument as in Interfaces. Add the two copy keys. Rewrite `briefSizeWarning` to switch on `briefSizeLevel(chars)`. Its existing tests must pass unedited.

- [ ] **Step 4: Run** the same command. Expected: PASS, with the existing tests in both files untouched.

- [ ] **Step 5: Commit** `git commit -m "brief: size level, and ignored-field warnings worded as a forecast"`

---

### Task 2: The preview shows every import warning and returns the kinds it showed

**Files:**
- Modify: `lib/brief/paste-preview.ts` (whole file; `pastePreviewLines` 36-46, `buildLines` 48-101)
- Modify: `lib/copy.ts` (`copy.brief`, next to `patchNotEvaluated` at 347)
- Create: `lib/brief/__tests__/paste-preview.test.ts`

**Interfaces:**
- Consumes: `briefSizeChars`, `briefSizeLevel` (Task 1); `nextConvoImportWarnings(…, 'before')` (Task 1); `applyBriefPatch(...).content` (`lib/brief/patch.ts`).
- Produces in `lib/brief/paste-preview.ts`:

```ts
export type PastePreviewLine = {
  id: 'changes' | 'implicit' | 'unmatched' | 'locks' | 'rewrite' | 'no-brief' | 'not-evaluated'
    | 'ignored-fields' | 'unstamped' | 'size'
  text: string
  warn: boolean
}
// The warnings the import itself raises after the save, as shown before the press.
export type PasteWarningKind = 'size-near' | 'size-over' | 'locks' | 'ignored-fields' | 'unstamped'
export type PasteWarnings = {
  kinds: PasteWarningKind[]
  lockTopics: string[] // the topics on the locks line; [] when there is none
}
// warnings is null when nothing was evaluated: empty box, JSON that does not
// parse, a throw, a patch with no brief to merge into, a patch that is not an
// object, or a patch "not evaluated" because the brief moved.
export type PastePreview = { lines: PastePreviewLine[]; warnings: PasteWarnings | null }

export function pastePreview(
  pasteValue: string,
  briefContent: BriefContent | null,
  briefVersion?: number | null,       // default null
  sessionMode?: SessionMode           // the project's session_mode; undefined while the project loads
): PastePreview

// Unchanged signature and output, for the round drafts: pastePreview(...).lines
// without the lines whose id is 'size', 'ignored-fields' or 'unstamped'.
export function pastePreviewLines(
  pasteValue: string, briefContent: BriefContent | null, briefVersion?: number | null
): PastePreviewLine[]
```

- Produces in `lib/copy.ts`, `copy.brief` (numbers formatted like `briefNearSizeLimit`):

```ts
previewSizeNear: (chars: number, budget: number) =>
  `After this paste the brief will be ${chars.toLocaleString('en-US')} characters, close to the ${budget.toLocaleString('en-US')} curation budget.`,
previewSizeOver: (chars: number, budget: number) =>
  `After this paste the brief will be ${chars.toLocaleString('en-US')} characters, over the ${budget.toLocaleString('en-US')} curation budget. It will still save, and the next prep will ask for a whole rewrite.`,
previewUnstamped:
  'This paste was not made from a prep, so no notes will fold. They stay visible to Sam and in the next prep.',
```

Rules, in this order after the existing lines. The existing lines and their order do not change. All three new lines have `warn: true`.
1. `ignored-fields`: one line per string from `nextConvoImportWarnings(payload.projectUpdate, sessionMode, 'before')`, kind `ignored-fields`. Computed only when `sessionMode !== undefined` or the payload sets `session_mode`, the same skip the import makes (`BuilderProjectView.tsx:1011-1016`). There is none for `brief-only` (it has no `projectUpdate`). The two warnings exclude each other, so the line id stays unique.
2. `unstamped`: when `payload.stamp === null`, in every mode, including a whole brief with no live brief. Text `previewUnstamped`, kind `unstamped`.
3. `size`: a patch is measured on `applyBriefPatch(live, patch).content`, and `multi` or `brief-only` on `payload.brief`, with `briefSizeChars`. At level `near` the line is `previewSizeNear(chars, BRIEF_CHAR_BUDGET)` with kind `size-near`. At level `over` it is `previewSizeOver` with kind `size-over`.
4. `locks` (existing line) now also records kind `locks` and `lockTopics = locksTouched`.

The whole-brief branch no longer returns early when there is no live brief or no comparable decisions. It skips only the rewrite line, then adds rules 1 to 3. The `no-brief` and `not-evaluated` returns keep their single line, with `warnings: null`.

- [ ] **Step 1: Write the failing tests** in `lib/brief/__tests__/paste-preview.test.ts`. Use an invented `live` brief of the FerryDesk test's shape (`FerryDesk.test.tsx:376-389`) and a `filler(n)` helper that returns `n` features `Feature 001 lorem ipsum dolor sit amet …`, sized so a known `n` crosses 16,000 and 20,000 characters (assert those sizes in a guard test, so the fixture cannot drift). Tests:
  - `size: no line and no kind below the warn share`
  - `size: near for a patch whose merged brief crosses the warn share, though the patch alone is small`: the live brief is just under 16,000, and the patch adds one feature that takes it over. Expect a line `{ id: 'size', warn: true, text: copy.brief.previewSizeNear(briefSizeChars(applyBriefPatch(live, patch).content), BRIEF_CHAR_BUDGET) }` and `warnings.kinds` containing `'size-near'`.
  - `size: over for a whole brief over the budget, measured on the pasted brief`: text `previewSizeOver(...)`, kind `'size-over'`.
  - `size: a whole brief with no live brief is still measured`
  - `ignored-fields: forecast line for seed questions in converge, and for directives in discover`: text equals `copy.brief.importIgnoredSeedQuestionsForecast` and `copy.brief.importIgnoredDirectivesForecast` respectively, kind `'ignored-fields'`.
  - `ignored-fields: left out while the mode is unknown, unless the payload sets session_mode`: `sessionMode` undefined plus `seed_questions` gives no line. The same with `session_mode: 'converge'` in the payload gives the line.
  - `unstamped: shown for an unstamped patch and an unstamped whole brief, not for a stamped one`
  - `locks: the kind carries the topics on the line`: `warnings.lockTopics` equals `['Auth']` for a patch that revises the locked `Auth`.
  - `kinds follow the warning lines and nothing else`: a stamped patch with no warnings gives `{ kinds: [], lockTopics: [] }`. Lines `unmatched`, `rewrite` and `implicit` add no kind.
  - `warnings is null when nothing was evaluated`: empty box, unparseable JSON, a patch with no live brief (`no-brief`), and a stamped patch older than `briefVersion` (`not-evaluated`, a single line, no size line).
  - `pastePreviewLines returns the lines of pastePreview without the size, ignored-fields and unstamped lines`: an unstamped whole brief over the budget gives no line with one of those three ids, and the other lines equal `pastePreview(...).lines` filtered.
  - `never throws: a malformed live brief gives { lines: [], warnings: null } or a valid preview`

- [ ] **Step 2: Run** `npx vitest run lib/brief/__tests__/paste-preview.test.ts`. Expected: FAIL, because `pastePreview` is not exported.

- [ ] **Step 3: Implement** as in Interfaces. Inside the builder, a single local `push(line: PastePreviewLine, kind?: PasteWarningKind)` appends the line and, when a kind is given, the kind, so no line is ever counted apart from its kind. `pastePreview` wraps the builder in the existing try/catch.

- [ ] **Step 4: Run** `npx vitest run lib/brief lib/rounds components/builder/__tests__/FerryDesk.test.tsx`. Expected: the new file passes, and `lib/rounds` passes unedited. In `FerryDesk.test.tsx`, only tests that pass an unstamped payload and count lines or name the button may fail. Leave them for Task 6, which owns that file, and list them in the commit message.

- [ ] **Step 5: Commit** `git commit -m "brief: the paste preview shows size, ignored fields and unstamped, and returns its warning kinds"`

---

### Task 3: Split the import's warnings into predicted and unpredicted

**Files:**
- Create: `lib/builder/import-warnings.ts`
- Test: `lib/builder/__tests__/import-warnings.test.ts`

**Interfaces:**
- Consumes: `PasteWarnings` (Task 2), `briefSizeLevel` (Task 1), `copy.brief.patchLocksKept`, `copy.brief.pasteNotFromPrep`.
- Produces:

```ts
// What PUT /api/briefs answered (or, on a retry, what the first save answered).
export type SavedBriefWarnings = { size_chars?: number; size_warning?: string | null; locks_kept?: string[] }
export type ImportWarningSplit = {
  all: string[]         // every warning, in the import's order: ignored fields, locks, unstamped, size
  predicted: string[]   // shown before the press: these ride to the hand-over
  unpredicted: string[] // not shown: any one of these stops the flow
}
export function splitImportWarnings(args: {
  shown: PasteWarnings | null    // captured at the press; null = no preview
  ignored: string[]              // nextConvoImportWarnings(projectUpdate, mode) as the import computes them (past tense)
  unstamped: boolean             // payload.stamp === null
  saved: SavedBriefWarnings | undefined
}): ImportWarningSplit
```

Texts are the import's own, which are past tense or a statement about the saved brief: each `ignored` string; `copy.brief.patchLocksKept(saved.locks_kept)` when `locks_kept` is non-empty; `copy.brief.pasteNotFromPrep` when `unstamped`; `saved.size_warning` when it is truthy. Rules:
- `shown === null`: every warning is unpredicted.
- Ignored fields: predicted only when `shown.kinds` has `'ignored-fields'`. A project that was not loaded at the press therefore makes it unpredicted.
- Unstamped: predicted when `shown.kinds` has `'unstamped'`.
- Locks: predicted when every topic in `saved.locks_kept` is in `shown.lockTopics`.
- Size: the shown level is `over` for `'size-over'`, `near` for `'size-near'`, otherwise `none`. The warning is predicted when `saved.size_chars` is a number and the rank of `briefSizeLevel(saved.size_chars)` is at most the rank of the shown level. With no `size_chars` (an older answer), it is unpredicted.

- [ ] **Step 1: Write the failing tests**
  - `no warnings: all three lists are empty`
  - `no preview: every warning is unpredicted`. With `shown: null`, all four kinds present: `unpredicted` equals `all`, and `predicted` is `[]`.
  - `all is in the import's order: ignored, locks, unstamped, size`
  - `unstamped shown: predicted, with the past-tense text`. `predicted` equals `[copy.brief.pasteNotFromPrep]`.
  - `ignored fields: predicted when shown, unpredicted when the preview left them out`
  - `locks: predicted when every kept topic was named, unpredicted when one was not`: shown `['A']`, kept `['A']` is predicted; shown `['A']`, kept `['A', 'B']` is unpredicted.
  - `size by level: near shown, saved near is predicted, with the server's text`
  - `size by level: near shown, saved over is unpredicted`. `size_chars: BRIEF_CHAR_BUDGET + 1`.
  - `size by level: over shown, saved near is predicted`
  - `size by level: none shown, saved near is unpredicted`
  - `size with no size_chars in the answer is unpredicted`
  - `the texts never depend on the size number shown before the press`: two shown previews with different numbers but the same level give the same split.

- [ ] **Step 2: Run** `npx vitest run lib/builder/__tests__/import-warnings.test.ts`. Expected: FAIL, the module does not exist.

- [ ] **Step 3: Implement** `splitImportWarnings` as in Interfaces.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "builder: split the import's warnings into predicted and unpredicted"`

---

### Task 4: The paste answer carries `size_chars`

**Files:**
- Modify: `lib/brief/apply-paste.ts:17` (import) and `:230-238` (the answer body)
- Modify: `lib/query/hooks.ts:700-708` (`useUpdateBrief` answer type)
- Test: `lib/brief/__tests__/apply-paste.test.ts`, `app/api/briefs/__tests__/briefs.test.ts`

**Interfaces:**
- Produces: the `PUT /api/briefs` answer, and `applyBriefPaste`'s `body`, gain `size_chars: number`, which is `briefSizeChars(briefContent)`. It is measured on the same brief `size_warning` is computed on (`apply-paste.ts:235`), so the two always agree. The `useUpdateBrief` answer type gains `size_chars?: number`.

- [ ] **Step 1: Write the failing tests**
  - In `apply-paste.test.ts`: `the answer carries size_chars, the size of the brief as saved`. Run a patch paste, then `expect(result.body.size_chars).toBe(briefSizeChars(mockUpsertBrief.mock.calls[0][2]))`.
  - Also: `a patch that changes nothing answers the live brief's size`. Use the no-change patch of the existing test at `:201`: `size_chars` equals `briefSizeChars(liveContent)`.
  - In `briefs.test.ts`, next to the size test at `:907`: `the PUT answer carries size_chars over the budget`, `expect(data.size_chars).toBeGreaterThan(BRIEF_CHAR_BUDGET)`.

- [ ] **Step 2: Run** `npx vitest run lib/brief/__tests__/apply-paste.test.ts app/api/briefs/__tests__/briefs.test.ts`. Expected: FAIL, because `size_chars` is undefined.

- [ ] **Step 3: Implement** the one field in the answer and the one field in the hook type.

- [ ] **Step 4: Run** the same command plus `npx vitest run lib/rounds`. Expected: PASS. Approve reads only `version` from the answer (`lib/rounds/approve.ts:280`).

- [ ] **Step 5: Commit** `git commit -m "briefs: the paste answer carries size_chars"`

---

### Task 5: Copy for the "anyway" labels

**Files:**
- Modify: `lib/copy.ts:221-226` (next to `importAndStart` and `importAndRemind`)
- Test: `lib/__tests__/copy.test.ts`

**Interfaces:**
- Produces in `copy.brief`:

```ts
importAnyway: 'Import anyway',
importAndStartAnyway: (n: number) => `Import & start conversation ${n} anyway`,
importAndRemindAnyway: (names: string) => `Import & remind ${names} anyway`,
```

- [ ] **Step 1: Write the failing test** `describe('one-press import: warnings before the press')`:

```ts
it('the Import labels gain "anyway"', () => {
  expect(copy.brief.importAndStartAnyway(34)).toBe('Import & start conversation 34 anyway')
  expect(copy.brief.importAndRemindAnyway('Mara')).toBe('Import & remind Mara anyway')
  expect(copy.brief.importAnyway).toBe('Import anyway')
})
it('the preview lines are worded as a forecast, the import notes as done', () => {
  expect(copy.brief.previewUnstamped).toMatch(/will fold/)
  expect(copy.brief.pasteNotFromPrep).toMatch(/were folded/)
  expect(copy.brief.previewSizeNear(16500, 20000)).toBe(
    'After this paste the brief will be 16,500 characters, close to the 20,000 curation budget.'
  )
  expect(copy.brief.previewSizeOver(21000, 20000)).toMatch(/^After this paste the brief will be 21,000 characters, over the 20,000 curation budget\./)
  expect(copy.brief.importIgnoredDirectivesForecast).toMatch(/They will be saved/)
})
```

- [ ] **Step 2: Run** `npx vitest run lib/__tests__/copy.test.ts`. Expected: FAIL on the three missing keys.

- [ ] **Step 3: Implement** the three keys.

- [ ] **Step 4: Run** the same command. Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "copy: Import anyway labels"`

---

### Task 6: The desk shows the warnings, styles the button and hands the kinds to the press

**Files:**
- Modify: `components/ui/LoadingButton.tsx:7` and its `variantClasses`
- Modify: `components/builder/FerryDesk.tsx` (props 20-51, preview 171-175, lines 259-268, Import button 282-294, the import-only link 316-325)
- Test: `components/builder/__tests__/FerryDesk.test.tsx`

**Interfaces:**
- Consumes: `pastePreview`, `PasteWarnings` (Task 2); `copy.brief.importAnyway`, `importAndStartAnyway`, `importAndRemindAnyway` (Task 5).
- Produces:
  - `LoadingButton` `variant` gains `'warning'`: `'bg-amber-600 text-white hover:bg-amber-700 disabled:bg-amber-300 disabled:cursor-not-allowed'`.
  - `FerryDeskProps` changes. `onImport: (shown: PasteWarnings | null) => void` and `onImportOnly?: (shown: PasteWarnings | null) => void`. New `sessionMode?: SessionMode`, the project's `session_mode`, left undefined while the project loads.
  - The desk computes `const preview = useMemo(() => pastePreview(pasteValue, briefContent, briefVersion, sessionMode), [...])` and renders `preview.lines` exactly as today, with `data-testid={`paste-${line.id}`}`.
  - `const showsWarning = showPasteCheck && preview.lines.some((l) => l.warn)`. When it is true, the primary Import button uses `variant="warning"` and the label `importAndStartAnyway(n)`, `importAndRemindAnyway(names)` or `importAnyway`. The secondary buttons are unchanged.
  - Both clicks pass `showPasteCheck ? preview.warnings : null`. While the paste's brief is already saved, the preview is hidden and was not what the builder read.

- [ ] **Step 1: Write the failing tests** in `FerryDesk.test.tsx`:
  - `the button says "anyway" in warning style when a preview line warns`. An unstamped patch on `liveBrief()` with `followUp: { kind: 'start', sessionNumber: 34, names: 'Mara' }`: the button named `Import & start conversation 34 anyway` exists and its class contains `bg-amber-600`.
  - `the remind and plain labels gain "anyway" too`
  - `no warning, no "anyway"`. A stamped patch at v4 that only adds a feature: the button reads `Import & start conversation 34` and its class contains `bg-brand-navy`.
  - `the secondary import link is unchanged when the preview warns`: `Import without starting`.
  - `shows the unstamped, ignored-fields and size lines`: testids `paste-unstamped`, `paste-ignored-fields` (with `sessionMode: 'converge'` and `seed_questions`), and `paste-size` (a filler brief over 16,000).
  - `onImport gets the warnings of the text in the box at the press`. Change the box from a stamped payload to an unstamped one, click, and expect `onImport` called with `{ kinds: ['unstamped'], lockTopics: [] }`.
  - `Import without starting passes the same warnings`
  - `passes null while the paste's brief is already saved`. With `pasteBriefSaved: true`, `onImport` is called with `null` and the label has no "anyway".

  Fix the existing tests that Task 2 broke, without weakening them. `Import is disabled when the box is empty and calls onImport when filled` (`:181-192`) pastes `{"brief":{}}`, which is unstamped, so the filled button now reads `Import anyway`. Use `/^Import (JSON|anyway)$/` and add `expect(filled.onImport).toHaveBeenCalledWith({ kinds: ['unstamped'], lockTopics: [] })`.

- [ ] **Step 2: Run** `npx vitest run components/builder/__tests__/FerryDesk.test.tsx`. Expected: FAIL on the new tests.

- [ ] **Step 3: Implement** as in Interfaces.

- [ ] **Step 4: Run** the same command. Expected: PASS. `npm run type-check` now fails only in `BuilderProjectView.tsx`, at the `onImport` call sites. Task 7 fixes them. If this task is reviewed alone, pass a temporary `onImport={() => handleImportJson(followUp)}`, which still type-checks because the parameter is unused.

- [ ] **Step 5: Commit** `git commit -m "ferry desk: warnings before the press, Import anyway, kinds passed to the press"`

---

### Task 7: The import stops only on a surprise, and the hand-over repeats what passed

**Files:**
- Modify: `components/builder/BuilderProjectView.tsx`. The parts that change: `SavedBrief` 95-100, `ImportedPayload` 117-123, the `stalePrep` state 574, `handleImportJson` 870-880, `savePayload` 934-1066 (the warning block 1011-1040), the `FerryDesk` props 1130-1142, the stop's continue buttons 1199-1224, the `StatusStrip` hand-over 1603-1637, and `StartDispatch`'s "Payload loaded" box 2247-2255.
- Test: `components/builder/__tests__/BuilderProjectView.importFollowUp.test.tsx`, `BuilderProjectView.importPatch.test.tsx`, `BuilderProjectView.importInFlight.test.tsx`

**Interfaces:**
- Consumes: `PasteWarnings` (Task 2), `splitImportWarnings`, `SavedBriefWarnings` (Task 3), `size_chars` on the `useUpdateBrief` answer (Task 4), the new `FerryDesk` props (Task 6).
- Produces:
  - `type ImportedPayload` gains `passedWarnings: string[]` (required). `ImportOutcome` inherits it.
  - `type SavedBrief` gains `size_chars?: number` and `shown: PasteWarnings | null`, the warnings captured at the first press.
  - The `stalePrep` state gains `shown: PasteWarnings | null`. Save anyway calls `savePayload(stalePrep.payload, true, stalePrep.followUp, stalePrep.shown)`.
  - `handleImportJson(then: ImportFollowUp, shown: PasteWarnings | null)` and `savePayload(payload: NextConvoPayload, force: boolean, then: ImportFollowUp, shown: PasteWarnings | null)`.
  - `FerryDesk` gets `sessionMode={project?.session_mode}`, `onImport={(shown) => handleImportJson(followUp, shown)}` and `onImportOnly={(shown) => handleImportJson({ kind: 'none' }, shown)}`.

Behaviour in `savePayload`:
- On a resume (`savedBriefRef.current?.text === pasteJson`), the stored `resume.shown` and `resume.size_chars` replace the press's `shown` and the save's answer.
- The `saved` and `briefSaved` objects carry `size_chars`.
- Replace the build of `warnings` (1011-1029) with `splitImportWarnings({ shown, ignored, unstamped: payload.stamp === null, saved })`. `ignored` is today's expression at 1013-1016, unchanged. In `brief-only` mode, `ignored` is `[]` and `saved` carries no `locks_kept`.
- If `split.unpredicted.length > 0`, call `setImportWarnings({ messages: split.all, followUp: then, ...outcome })` and return, as today. Otherwise call `runFollowUp(then, { ...outcome, passedWarnings: split.predicted })`.
- The two continue buttons of the stop (1199-1224) hand over with `passedWarnings: []`.

Rendering, in warning style (`text-amber-700`), one `<span data-testid="import-passed-warning" className="block …">` per string:
- In `StatusStrip`, under the started line (1610-1615) and under the "Payload loaded" line (1617-1630).
- In `StartDispatch`'s "Payload loaded" box (2247-2255). A plain import with a Start turn opens that window, not the strip.

- [ ] **Step 1: Write the failing tests**

In `importFollowUp.test.tsx`:
  - Replace `waits on a warning, then starts from the button beside it` (`:176-186`) with `waits on a warning the preview did not show, then starts from the button beside it`. Use a stamped payload and a PUT answer with `locks_kept: ['Payments']`; the live brief has no locked decision, so the preview named none. Expect `Locked, left as it is: "Payments".` and `copy.brief.importStayHint` on screen, no `POST /api/sessions`. Then the `Start conversation 2 & email maya` button starts it, as before.
  - `an unstamped payload runs through in one press and says so on the hand-over`. Paste `payload(false)` and click `Import & start conversation 2 anyway`. Expect one `POST /api/sessions`, an email `[{ kind: 'nudge' }]`, `findByTestId('import-dispatched')`, an `import-passed-warning` whose text is `copy.brief.pasteNotFromPrep`, and no `copy.brief.importStayHint`.
  - `a size the preview showed runs through, and the server's size text rides to the hand-over`. The PUT answers `size_warning: 'Size note from the server.'` and `size_chars: BRIEF_WARN_CHARS + 10`. The live brief in `answers['/api/briefs']` is filler just over `BRIEF_WARN_CHARS`. Expect a one-press start and an `import-passed-warning` of `Size note from the server.`
  - `a size above the one the preview showed stops`: the same, with `size_chars: BRIEF_CHAR_BUDGET + 1`. Expect the stop with `importStayHint`, and no session.
  - `the remind path passes its warnings to the hand-over too`, in the remind `describe`, with an unstamped payload: an `import-passed-warning` under the reminder line.

In `importPatch.test.tsx`:
  - Change `importButton` (`:67`) to `/^Import JSON$|^Import anyway$|^Import without/`.
  - `warns that a patch not made from a prep folded no notes` (`:135-139`): keep `findByText(copy.brief.pasteNotFromPrep)`, and add `expect(screen.queryByText(copy.brief.importStayHint)).toBeNull()`. The note is now on the hand-over, not on a stop.
  - New: `a retry after a failed config PATCH compares against the first press, not against the hidden preview`. Paste an unstamped `patchPayload({ welcome_message: 'Hello again' })` with `_prep_stamp` removed. The first PATCH fails; press again. Expect no `importStayHint`, the note on the hand-over, and one PUT.
  - New: `Save anyway after a stale prep runs through on the warnings shown at the first press`. Start from the existing stale-prep test (`:141`). The first PUT answers 409 `stale_prep` with one unlisted note and `live_version: 3`, so the preview was evaluated. The second PUT answers `size_warning` plus a `size_chars` in the near band, and the live brief is filler in the near band. Expect no stay hint and the size text on the hand-over.
  - Leave `shows the first save's lock and size warnings after the retry succeeds` (`:185-204`) unchanged. Its answers have no `size_chars` and an unnamed lock, so the flow still stops. It must pass as it is.

In `importInFlight.test.tsx`: change `importButton` (`:64`) the same way. The three tests pass unedited otherwise: `SIZE_WARNING` comes without `size_chars`, so it is unpredicted and the stop still shows.

- [ ] **Step 2: Run** `npx vitest run components/builder/__tests__/BuilderProjectView.import*`. Expected: FAIL on the new and replaced tests.

- [ ] **Step 3: Implement** as in Interfaces and Behaviour.

- [ ] **Step 4: Check approve has no stop.** Read `lib/rounds/approve.ts:290-330` (`runAfterSave`). The config step and the next step run after the save with no check of `size_warning` or `locks_kept`; the paste step (`:275-287`) reads only `version`. Record "approve: no stop on warnings, unchanged" in the commit message. Change nothing there.

- [ ] **Step 5: Run** `npx vitest run components lib` and `npm run type-check`. Expected: PASS, and no type error.

- [ ] **Step 6: Commit** `git commit -m "brief tab: the one press stops only on a warning the preview did not show"`

---

### Task 8: Preview check, `scripts/e2e-import-warnings.mjs`

**Files:**
- Create: `scripts/e2e-import-warnings.mjs`

**Interfaces:**
- Consumes: `loginPage`, `BASE`, `shotDir` from `scripts/lib/preview-login.mjs`; `chromium` from `playwright`, launched with `{ channel: 'msedge' }` (headless, the default). Follow the shape of `scripts/e2e-import-one-press.mjs`: `fail` and `ok`, project create by Import JSON, the stamp read from `GET /api/briefs`, `add_synthetic_message` for a maker reply, cleanup `DELETE /api/projects`, and a final `PASS` or `FAILED`. Put the cleanup in a `finally`.

- [ ] **Step 1: Write the script.** The header comment names the three graded scenarios and says that a surprise (a warning the preview did not show) cannot be staged from the browser and is covered by `lib/builder/__tests__/import-warnings.test.ts` and the component tests. Create one throwaway brief with an example.com requester `Mara` and a small whole brief, then run:
  1. **No warnings** (conversation 1 unanswered): paste a stamped next-convo whole brief that keeps every field and adds a welcome. Grade: the button `Import & remind Mara` exists (exact name) with no "anyway", no `paste-size` and no `paste-unstamped`. One press lands on `tab=conversations` with `Payload loaded.` and no `import-passed-warning`.
  2. **Unstamped**: paste the same with no `_prep_stamp`. Grade: `paste-unstamped` reads `This paste was not made from a prep, so no notes will fold. They stay visible to Sam and in the next prep.`, and the button `Import & remind Mara anyway` exists. One press: `tab=conversations`, no `Brief updated. Read the note above` on the page, and an `import-passed-warning` containing `so no notes were folded`.
  3. **Over budget, stamped patch, start**: add a synthetic maker reply to conversation 1. Paste a stamped `brief_patch` whose `features` are generated filler (`Feature 001 …`), sized so the merged brief is over 20,000 characters while the patch's own JSON is under it. Measure in the script as the app does: compact JSON without the four provenance fields. Grade: `paste-size` starts with `After this paste the brief will be` and contains `over the 20,000 curation budget`, and the button `Import & start conversation 2 anyway` exists. One press: `tab=conversations`, `Payload loaded. Conversation 2 started.`, an `import-passed-warning` containing `over the 20,000 curation budget`, two conversations with conversation 2 active, and no Start window.
  Take one `page.screenshot` per scenario after the press, into the shot dir.

- [ ] **Step 2: Syntax check** `node --check scripts/e2e-import-warnings.mjs`. Expected: no output, exit 0.

- [ ] **Step 3: Commit** `git commit -m "e2e: preview check for warnings before the one press"`

---

### Task 9: Docs, gates and the preview pass

**Files:**
- Modify: `CLAUDE.md` (Next Steps)
- Modify: `docs/runbooks.md` (one new short paragraph next to "Round drafts: approve" at `:30`)
- Modify: `docs/changelog.md` (prepend)

- [ ] **Step 1: Gates in the worktree.** Run, in this order: `npm run build` (with the dummy `NEXT_PUBLIC_FIREBASE_*` values), `npm run type-check`, `npm run lint`, `npm test`. Expected: all four exit 0.

- [ ] **Step 2: Preview pass**, run by the controller from the main checkout (the script reads the git-ignored `.ibuild4you-bypass` and `.test-admin-password`). First `git push origin <branch>:preview --force`, then wait for https://preview.ibuild4you.com to rebuild (1 to 2 minutes). Run `node scripts/e2e-import-warnings.mjs`, then `node scripts/e2e-import-one-press.mjs`; the second must still pass (its stamped payloads warn about nothing). Read the three screenshots. Pass: both end in PASS, and the amber button and the lines under the box are legible at 1400 px. Fail: any FAIL line.

- [ ] **Step 3: Docs.**
  - `docs/runbooks.md`: a paragraph titled "Brief tab: one-press import and its warnings". It covers: the lines under the paste box (size, ignored fields, unstamped, locks); the "anyway" button; the stop after the save only on a warning the preview did not show (`splitImportWarnings`, `lib/builder/import-warnings.ts`); `size_chars` on the `PUT /api/briefs` answer; the stale-paste dialog still a hard stop; and the preview check `scripts/e2e-import-warnings.mjs`.
  - `CLAUDE.md`, Next Steps. Remove the "**Next to build: the one-press import shows its warnings before the press**" paragraph. In the Watch line "One-press import (PR #315)", drop "An unstamped payload always warns, so it takes a second press." Add a Watch line: `- Warnings before the press (PR #N): the first real L6 paste shows the size line under the box and "Import & start conversation N anyway", one press starts the conversation and the hand-over repeats the size note. A stop after the save means the preview missed a warning: compare the stopped warning with the lines the box showed (`splitImportWarnings`). Spec: docs/superpowers/specs/2026-12-11-one-press-import-warnings-design.md.`
  - `docs/changelog.md`: prepend a dated entry in the style of the 2026-12-09 entry. Include what failed on production (2026-12-04 and 2026-12-11: a stop after the save, and a builder who left believing the conversation had started), what changed, that round drafts keep their preview lines as they were, the preview-check result, and the spec and plan paths.

- [ ] **Step 4: Commit** `git commit -m "docs: warnings before the one press"`

---

## Self-review

1. **Spec coverage.** §1, the four lines, purity and the kinds: Task 2, with the session mode from FerryDesk in Task 6. §2, the button style and label: Tasks 5 and 6. §3, the split, `size_chars`, the kinds captured at the press and the stop only on a surprise: Tasks 3, 4 and 7. §4, `passedWarnings` and a plain import handing over: Task 7. "Not changed": the stale dialog (Global Constraints; the Save anyway test in Task 7), refusals (Global Constraints), `followUpMatchesImport` (untouched), approve (Task 7, Step 4), `savedBriefRef` keeping `size_chars` (Task 7). Tests: all unit lists are in Tasks 1 to 7; the preview scenarios 1 to 4 are in Task 8. Docs: Task 9. No gaps.
2. **Step scan.** Each code step names its file, signature and pinned values. No step says "handle edge cases". No function bodies, except the exact copy.
3. **Type consistency.** `PasteWarnings { kinds, lockTopics }`, `PasteWarningKind`, `pastePreview`, `splitImportWarnings`, `SavedBriefWarnings`, `ImportWarningSplit { all, predicted, unpredicted }`, `passedWarnings`, `BriefSizeLevel` and `briefSizeLevel` are used with the same names and shapes in Tasks 2, 3, 6 and 7.
4. **Review Focus.** Item 1: Tasks 2 and 3. Item 2: Task 3. Item 3: Task 7, the retry test. Item 4: Task 7, the Save anyway test. Item 5: Task 6, the at-the-press test.
5. **Proportion.** The tests are written as names and assertions, and the code as signatures. The only blocks are interfaces, copy and a few short tests.
