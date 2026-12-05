# Import: no false message flashes by during an import — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** During a Brief tab import, the lines under the paste box no longer turn into an amber "Brief moved from vN to vN+1 … Import will stop and ask before saving." and "Changes: not evaluated, because the brief moved." for the second or two between the brief save and the end of the import. Every outcome message of the import (the warnings, "Brief updated. Read the note above, then continue.", the errors) keeps staying on screen until the builder dismisses it or starts another import, as it does today; a test now pins that it survives a refetch.

**Architecture:** One change in the presentational `components/builder/FerryDesk.tsx`: while `importing` is true, it does not render the three lines that describe the paste not yet imported (the version line, the preview lines, the follow-up line). Nothing server-side changes, no new state, no new copy.

**Tech Stack:** Next.js App Router, React Query, vitest 3.2 with Testing Library (jsdom).

## What the import flow shows, and how each goes away

All in `components/builder/BuilderProjectView.tsx` (`BriefTab`, from line 534) and `components/builder/FerryDesk.tsx`, unless said otherwise.

1. Lines under the paste box, computed from the box text and the live brief (`FerryDesk.tsx:146-160`, rendered at 227-253): `paste-version` (`copy.brief.pasteVersionMatches` / `pasteVersionStale`), the preview lines (`pastePreviewLines`, `lib/brief/paste-preview.ts`; for a stamped paste older than the live brief it is the single line `copy.brief.patchNotEvaluated`, `paste-preview.ts:67-68`), and `paste-follow-up`. They go when the box is cleared (`setPasteJson('')`, `BuilderProjectView.tsx:985`), and they are recomputed on every render from `briefVersion` and `briefContent`.
2. `pasteError` (`FerryDesk.tsx:255`): cleared at the start of the next import (`BuilderProjectView.tsx:825`) or when the box text changes (line 1088). Stays otherwise.
3. `stalePrep` notice (lines 1113-1119): same as 2, and cleared by a successful save (line 986).
4. `importWarnings` (lines 1131-1177): the warning lines, `copy.brief.importStayHint`, the hand-run next-step button (`copy.brief.continueAndStart` = "Start conversation N & email NAMES") and `copy.brief.importContinueButton`. Cleared only by the next import (line 826), a box change (line 1088), a `?draft=` load into an empty box (line 650), or the builder's press of one of its two buttons (lines 1155, 1169). No timer, and it is local state of `BriefTab`, so a query refetch does not touch it.
5. The standalone size notice (`sizeNotice`, line 627, rendered 1125-1127): computed from the live brief on every render; hidden while `importWarnings` carries the same text. Server and client use the same `briefSizeWarning` (`lib/brief/apply-paste.ts:228`, `lib/agent/brief-size.ts:23`), so the text matches and the line moves into the warning list instead of being lost.
6. `regenNotice` (line 622): goes when the brief's `updated_at` passes the error time, which a paste does. By design.
7. The round draft line (`RoundDraftLine.tsx`): its "waiting" line goes when the import supersedes the draft and the project refetches. By design; not in the 2026-12-04 case.
8. After the hand-off to Conversations: the banner in `StatusStrip` (lines 1528-1562, "Payload loaded. Conversation N started. Emailed …") stays until its Dismiss button; the Start modal's "Payload loaded" box (lines 2172-2180) goes with the modal. `justImported` lives in `BuilderProjectView` state (line 156), so tab changes and refetches do not clear it.
9. The one-tap approve page `/rounds/[id]` (`app/rounds/[id]/page.tsx`, `components/rounds/ApproveOnArrival.tsx`): the outcome is local state of `ApproveOnArrival`, set once from a module-level promise per draft id; `ApproveOnArrival` stays mounted because `arrival` and `approving` are `useState` that never go back to false (page.tsx:72, 76, 128). No query invalidation, no timer. Nothing there vanishes.

## Which message flashed by on 2026-12-04

The import was a stamped `brief_patch` prepped from v69. The sequence in `savePayload` (`BuilderProjectView.tsx:888-1018`):

1. `updateBrief.mutateAsync` resolves (v70 saved). Its `onSuccess` (`lib/query/hooks.ts:710-714`) invalidates the brief query, so `GET /api/briefs` refetches at once.
2. The code then awaits `PATCH /api/projects` (the config PATCH at line 951, or `stampPasted` at line 963). That request applies the import to the open conversation on the server and is the slow step.
3. The brief refetch lands first. `FerryDesk` now has `briefVersion = 70` while the box still holds the v69-stamped payload, so it renders, in amber: "Brief moved from v69 to v70 since this prep. Re-copy the prep and regenerate. Import will stop and ask before saving." (`FerryDesk.tsx:151-152`, `copy.brief.pasteVersionStale`) and "Changes: not evaluated, because the brief moved." (`paste-preview.ts:67-68`).
4. The PATCH answers; line 985 clears the box and both lines vanish; line 991 shows the warnings.

That is a false alarm shown for exactly the length of the PATCH, then removed: the best fit for "a message flashed by at the import". Every outcome message (items 2-5 and 8 above) already stays until dismissed or the next import; nothing else in the flow appears and disappears. Nobody saw which message it was, so the fix also hides the other two pre-import lines (the preview lines in general and `paste-follow-up`) during the import, since they are recomputed from queries that the import invalidates (the project and sessions, which drive `followUp`).

## Planner's decisions (Nico may overrule)

1. **Hide, not freeze.** While `importing`, the three pre-import lines are not rendered at all. The alternative, keeping them as they read at the press, needs a snapshot of the brief version, brief content and follow-up in new state; the builder read them before pressing, and the box clears at the end of a successful import anyway.
2. **The follow-up line is hidden too**, though no evidence says it changed on 2026-12-04: it is derived from queries the import invalidates, so it could change wording mid-import.
3. **Out of scope, flagged:** after a failed config PATCH whose brief did save (`configSaveFailedBriefSaved`), the box keeps the text and the brief is now one version ahead, so the stale line comes back and says "Import will stop and ask before saving", which is wrong for that retry (it reuses the saved brief through `savedBriefRef` and does not resend the brief). It is a steady message, not a flash. A separate fix if wanted.

## Global Constraints

- Clarity over cleverness; no new abstraction, no new state, no new props.
- User-facing text lives in `lib/copy.ts`. This change adds none.
- Do not change anything server-side or in `savePayload`'s order of calls.
- TDD: write the failing tests first and see them fail.
- The last check: `npm run lint`, `npm test`, `npm run build` and `npm run type-check`. In a worktree both `build` and `type-check` are required (CLAUDE.md, "Gotchas"); a worktree build needs dummy `NEXT_PUBLIC_FIREBASE_*` env values in the shell, or prerender fails with `auth/invalid-api-key`. For example: `NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=dummy NEXT_PUBLIC_FIREBASE_APP_ID=dummy npm run build`. Run `build` before `type-check`.
- Do not read any file whose name starts with `.env`.

## Review Focus

1. The lines must come back when an import fails and the box keeps its text (`importing` goes false in the `finally` at line 1016): pinned by the existing FerryDesk tests, which render with `importing={false}`.
2. The warnings after the import must survive a query refetch: pinned by Task 1's integration test.

---

### Task 1: The pre-import lines are not shown while an import runs

**Files:**
- Modify: `components/builder/FerryDesk.tsx` (the three blocks at lines 227-253)
- Test: `components/builder/__tests__/FerryDesk.test.tsx` (append one `describe` block at the end)
- Test: `components/builder/__tests__/BuilderProjectView.importInFlight.test.tsx` (new)
- Modify: `CLAUDE.md` (Next Steps, the "Before the switch goes on for L6" bullet, one sentence)

**Interfaces:** none produced or consumed; `FerryDesk`'s props are unchanged.

- [ ] **Step 1: Write the failing unit test**

Append to the end of `components/builder/__tests__/FerryDesk.test.tsx` (it reuses `renderDesk` and `liveBrief`, both already defined at module level in that file):

```tsx
// --- While an import runs ---

describe('FerryDesk while importing', () => {
  // The desk is at brief v4 (renderDesk's default); the paste was prepped from v3,
  // which is what the desk sees once the import's own brief save has refetched.
  const stalePatch = JSON.stringify({
    _prep_stamp: { brief_version: 3, note_ids: [] },
    brief_patch: { features: ['x'] },
  })
  const followUp = { kind: 'start' as const, sessionNumber: 32, names: 'Danny' }

  it('shows no version, preview or follow-up line while importing', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: stalePatch, followUp, importing: true })
    expect(screen.queryByTestId('paste-version')).toBeNull()
    expect(screen.queryByTestId('paste-not-evaluated')).toBeNull()
    expect(screen.queryByTestId('paste-follow-up')).toBeNull()
    expect(screen.queryByText(copy.brief.patchNotEvaluated)).toBeNull()
  })

  it('shows them again once the import is over and the text is still in the box', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: stalePatch, followUp, importing: false })
    expect(screen.getByTestId('paste-version')).toBeTruthy()
    expect(screen.getByTestId('paste-not-evaluated')).toBeTruthy()
    expect(screen.getByTestId('paste-follow-up').textContent).toBe(
      'Then starts conversation 32 and emails Danny.'
    )
  })

  it('still shows an import error while importing is false', () => {
    renderDesk({ pasteValue: stalePatch, pasteError: 'Failed to save', importing: false })
    expect(screen.getByText('Failed to save')).toBeTruthy()
  })
})
```

If `copy` is not already imported in that file, it is (line 8: `import { copy } from '@/lib/copy'`).

- [ ] **Step 2: Write the failing integration test**

Create `components/builder/__tests__/BuilderProjectView.importInFlight.test.tsx`:

```tsx
// @vitest-environment jsdom
// The Brief tab while an import runs: the brief save refetches the brief before
// the project PATCH answers. In that gap the box still holds the payload, now one
// version behind, and the desk used to flash "Brief moved from v3 to v4 …" and
// "Changes: not evaluated …" until the box cleared (seen on 2026-12-04).
// Also pins that the warnings after the import stay through a refetch.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { copy } from '@/lib/copy'

// GET answers by path. PUT /api/briefs and PATCH /api/projects are scripted per test.
const answers: Record<string, unknown> = {}
let putBrief: () => Response
let patchProject: () => Response | Promise<Response>
const apiFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
  const path = url.split('?')[0]
  const method = init?.method ?? 'GET'
  if (path === '/api/briefs' && method === 'PUT') return putBrief()
  if (path === '/api/projects' && method === 'PATCH') return patchProject()
  const answer = path in answers ? answers[path] : []
  return new Response(JSON.stringify(answer), { status: 200 })
})
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: [string]) => apiFetch(...a) }))
vi.mock('@/lib/hooks/useAuth', () => ({
  useAuth: () => ({ user: { uid: 'u1', email: 'builder@example.com' }, loading: false, signOut: vi.fn() }),
}))
vi.mock('@/lib/hooks/useRealtimeMessages', () => ({ useRealtimeMessages: () => {} }))
vi.mock('@/components/brief-switcher', () => ({ BriefSwitcher: () => null }))
vi.mock('@/lib/hooks/useEscapeBack', () => ({ useEscapeBack: () => {} }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import { BuilderProjectView } from '../BuilderProjectView'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const SIZE_WARNING = 'The server says this brief is near the size limit.'

// A stamped patch prepped from v3, the live version before the import.
const payload = JSON.stringify({
  _payload_type: 'next-convo',
  _prep_stamp: { brief_version: 3, note_ids: [], report_ids: [] },
  brief_patch: { problem: 'Orders are very slow' },
})

let client: QueryClient

async function paste(text: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <BuilderProjectView projectId="p1" />
    </QueryClientProvider>
  )
  const box = await screen.findByLabelText(copy.brief.pastePlaceholder)
  fireEvent.change(box, { target: { value: text } })
  return box
}

// The import alone: the plain button, or the "without" link once the page offers a next step.
const importButton = () => screen.getByRole('button', { name: /^Import JSON$|^Import without/ })

// Resolves the held PATCH /api/projects.
let releasePatch: (r: Response) => void

beforeEach(() => {
  for (const key of Object.keys(answers)) delete answers[key]
  apiFetch.mockClear()
  answers['/api/projects'] = { id: 'p1', slug: 'cafe', title: 'Cafe', language: 'en', requester_email: 'sam@example.com', session_mode: 'discover' }
  answers['/api/briefs'] = { version: 3, content: { problem: 'Orders are slow' } }
  answers['/api/briefs/notes'] = { brief_id: 'b1', brief_version: 3, notes: [] }
  answers['/api/sessions'] = []
  answers['/api/build-status'] = { reports: [], latest_posted_at: null }
  // The save makes v4, and from then on the brief GET answers v4.
  putBrief = () => {
    answers['/api/briefs'] = { version: 4, content: { problem: 'Orders are very slow' } }
    return json({ version: 4, content: {}, size_warning: SIZE_WARNING, locks_kept: [] })
  }
  // Held until the test releases it: the slow step of a real import.
  patchProject = () =>
    new Promise<Response>((resolve) => {
      releasePatch = resolve
    })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Brief tab: while an import runs', () => {
  it('does not flash the stale-paste lines between the brief save and the end of the import', async () => {
    await paste(payload)
    // Before the press the payload matches the live brief.
    expect((await screen.findByTestId('paste-version')).textContent).toBe('Prepped from v3 · matches the brief')

    fireEvent.click(importButton())
    // The brief save is in and its refetch landed (the desk reads v4), but the
    // PATCH has not answered: the import is still running and the box still holds the text.
    await waitFor(() => expect(screen.getByTestId('brief-version').textContent).toMatch(/^Brief v4/))
    await waitFor(() =>
      expect(apiFetch.mock.calls.some(([u, i]) => u.split('?')[0] === '/api/projects' && i?.method === 'PATCH')).toBe(true)
    )
    expect(screen.queryByTestId('paste-version')).toBeNull()
    expect(screen.queryByText(/^Brief moved from v3 to v4/)).toBeNull()
    expect(screen.queryByText(copy.brief.patchNotEvaluated)).toBeNull()

    await act(async () => {
      releasePatch(json({ id: 'p1' }))
    })
    expect(await screen.findByText(SIZE_WARNING)).toBeTruthy()
    expect(screen.getByText(copy.brief.importStayHint)).toBeTruthy()
  })

  it('keeps the warnings and the stay note on screen through a refetch, until the builder acts', async () => {
    await paste(payload)
    await screen.findByTestId('paste-version')
    fireEvent.click(importButton())
    await waitFor(() =>
      expect(apiFetch.mock.calls.some(([u, i]) => u.split('?')[0] === '/api/projects' && i?.method === 'PATCH')).toBe(true)
    )
    await act(async () => {
      releasePatch(json({ id: 'p1' }))
    })
    expect(await screen.findByText(SIZE_WARNING)).toBeTruthy()

    // Every query reads again, as on a window focus or a later invalidation.
    await act(async () => {
      await client.invalidateQueries()
    })
    expect(screen.getByText(SIZE_WARNING)).toBeTruthy()
    expect(screen.getByText(copy.brief.importStayHint)).toBeTruthy()
    expect(screen.getByRole('button', { name: copy.brief.importContinueButton })).toBeTruthy()
  })
})
```

The second test is expected to pass before the fix (the warnings already stay); it is a regression guard, not the failing test. If the `importButton` regex does not match because this page offers a different next step, read the button names with `screen.getAllByRole('button').map((b) => b.textContent)` and adjust only the regex; the harness is copied from `BuilderProjectView.importPatch.test.tsx`, which uses the same one.

- [ ] **Step 3: Run the tests to see them fail**

Run: `npx vitest run components/builder/__tests__/FerryDesk.test.tsx components/builder/__tests__/BuilderProjectView.importInFlight.test.tsx`

Expected: FAIL in "shows no version, preview or follow-up line while importing" (the three lines are rendered) and in "does not flash the stale-paste lines …" (`paste-version` reads "Brief moved from v3 to v4 since this prep. …"). The other new tests pass.

- [ ] **Step 4: Implement in `components/builder/FerryDesk.tsx`**

1. Below the `previewLines` `useMemo` (after line 160), add:

```tsx
  // The lines under the box describe a paste not yet imported. While an import
  // runs they would be recomputed against the brief that import just saved (its
  // save refetches the brief before the project PATCH answers) and flash a false
  // "Brief moved …" until the box clears. The builder read them before pressing.
  const showPasteLines = !importing
```

2. Change the three render blocks at lines 227-253 so each is gated on `showPasteLines`:

```tsx
      {showPasteLines && pasteVersionLine && (
        <p
          data-testid="paste-version"
          className={`text-sm ${pasteVersionLine.stale ? 'font-medium text-amber-700' : 'text-brand-ink-soft'}`}
        >
          {pasteVersionLine.text}
        </p>
      )}

      {showPasteLines &&
        previewLines.map((line) => (
          <p
            key={line.id}
            data-testid={`paste-${line.id}`}
            className={`text-sm ${line.warn ? 'font-medium text-amber-700' : 'text-brand-ink-soft'}`}
          >
            {line.text}
          </p>
        ))}

      {/* What the one press also does, in place of the Start window's review. */}
      {showPasteLines && followUp.kind !== 'none' && pasteValue.trim() !== '' && (
        <p data-testid="paste-follow-up" className="text-sm text-brand-ink-soft">
          {followUp.kind === 'start'
            ? copy.brief.followUpStartLine(followUp.sessionNumber, followUp.names)
            : copy.brief.followUpRemindLine(followUp.sessionNumber, followUp.names)}
        </p>
      )}
```

Nothing else changes: `pasteError`, the buttons and `notices` render as before. Also update the comment on the `pasteVersionLine` memo (line 143-145) from "shown before Import" to "shown before Import, and not while an import runs".

- [ ] **Step 5: Run the tests to see them pass**

Run: `npx vitest run components/builder/__tests__/FerryDesk.test.tsx components/builder/__tests__/BuilderProjectView.importInFlight.test.tsx components/builder/__tests__/BuilderProjectView.importPatch.test.tsx components/builder/__tests__/BuilderProjectView.importFollowUp.test.tsx`

Expected: PASS, all tests in all four files.

- [ ] **Step 6: CLAUDE.md**

In Next Steps, the bullet that starts "Before the switch goes on for L6.", replace the sentence "A message flashed by at the import and was not read." with:

```
A message flashed by at the import and was not read; most likely the amber "Brief moved from v69 to v70 … Import will stop and ask" line, which showed while the import was still running (its brief save refetches the brief before the project PATCH answers). The lines under the paste box are no longer shown during an import.
```

- [ ] **Step 7: Full checks**

Run: `npm run lint && npm test && npm run build && npm run type-check`
Expected: all four pass. In a worktree, run `build` with the dummy `NEXT_PUBLIC_FIREBASE_*` values from Global Constraints.

- [ ] **Step 8: Commit**

```bash
git add components/builder/FerryDesk.tsx components/builder/__tests__/FerryDesk.test.tsx components/builder/__tests__/BuilderProjectView.importInFlight.test.tsx CLAUDE.md
git commit -m "Brief tab: no stale-paste lines flash by while an import runs"
```

(End the message with the attribution lines the session gives.)

---

## Preview check

Scriptable, headless, with `launchLoggedIn()` from `scripts/lib/preview-login.mjs`, modelled on `scripts/e2e-import-one-press.mjs` (create a brief by Import JSON, drive, delete). A new `scripts/e2e-import-in-flight.mjs` would:

1. Create a throwaway brief through "New brief" → Import JSON (`_payload_type: 'new-project'`, an example.com `requester_email`, a small brief), as `e2e-import-one-press.mjs` does, and keep the Bearer header from the create response.
2. Read the live brief version with `GET /api/briefs?project_id=…` and build a `brief_patch` payload stamped with it (`_prep_stamp: { brief_version: live.version, note_ids: [], report_ids: [] }`) that also carries `builder_directives: ['x']` while the brief is in discover mode, so the import ends on a warning and stays on the Brief tab (the same warning `scripts/e2e-221-import-warning-prep-title.mjs` triggers).
3. Hold the slow step open: `page.route('**/api/projects', ...)` that, for a `PATCH` only, waits 4 seconds and then calls `route.continue()`; other methods continue at once.
4. Before pressing, install a `MutationObserver` with `page.evaluate` that records into `window.__seen` the text of every `[data-testid="paste-version"]` and `[data-testid="paste-not-evaluated"]` node added to the document.
5. Fill the paste box (`getByLabel` with the placeholder text), press "Import without starting" (or "Import JSON"), and wait for the line "Brief updated. Read the note above, then continue."
6. Grade: `window.__seen` contains no text starting "Brief moved from" and no "Changes: not evaluated"; the warning and the stay line are visible; 10 seconds later (and after `page.evaluate(() => window.dispatchEvent(new Event('focus')))` to trigger React Query's refetch on focus) they are still visible.
7. Delete the brief and close the browser.

A pass is all grades green. Before the fix the observer records "Brief moved from vN to vN+1 since this prep. …" during the 4-second hold, so the script would also show the bug on production code if run against it.
