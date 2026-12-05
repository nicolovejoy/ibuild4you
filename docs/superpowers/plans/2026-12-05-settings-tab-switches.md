# Builder Settings tab: switches and warm help text — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the two items CLAUDE.md's queue left open from the Settings tab mock: (1) the two Sam checkboxes ("Remind the maker by email…" and "Don't show the brief title in link previews") become switches, as in the mock; (2) the help text under the Sam controls moves from cool grey (`text-gray-400`) to the tab's warm soft ink (`text-brand-ink-soft`). No behaviour changes: the same fields are saved by the same handlers, at the same moment, with the same copy.

**Architecture:** Task 1 adds one small accessible primitive, `components/ui/Switch.tsx` (a native `<button type="button" role="switch" aria-checked>`), one colour token for the off track, and its test. Task 2 puts the switch into `components/builder/SettingsTab.tsx`, warms the help text, and updates the unit tests and the preview e2e script. Task 2 depends on Task 1. One branch, two commits.

**Tech Stack:** Next.js App Router, React 19, Tailwind CSS v4 (`@theme inline` tokens in `app/globals.css`), vitest + @testing-library/react (jsdom), headless Playwright for the preview check.

**Mock:** the Design canvas "Brief settings", https://claude.ai/artifact/XZFoRuvdy2L6r7yt8rV3xV (named in PR #274's body), file `project/Main.dc.html`, the "Sam" section. What it shows:
- Each switch row: label (weight 600) with its help line under it on the left, the switch on the right (`justify-content: space-between`), rows split by a 1px `#efebe1` line (`brand-line-soft`).
- The switch: a 52×44 px hit area (transparent `<button type="button" role="switch" aria-checked aria-labelledby>`), the track right-aligned in it. Track 44×24 px, radius 12 (fully round), 2 px padding. Knob 20×20 px, white, round. On: track `#283673` (= `--brand-navy`), knob at the right. Off: track `#8a8478` (no token yet), knob at the left.
- Help text: 13 px, `#5c574f` (= `--brand-ink-soft`). The mock uses it for every help line in the tab (model, reminders, preview, Archive, Delete).

## Planner's decisions (Nico may overrule)

1. **The off track gets a new token, `--brand-toggle-off: #8a8478`,** the mock's value. No existing token fits: `brand-line-strong` (#cfc9bb) is 1.65:1 on white, under the 3:1 WCAG asks of a control's shape; `#8a8478` is 3.7:1. `brand-ink-soft` would pass but makes "off" look nearly as loud as "on".
2. **The label stays a real `<label htmlFor>` pointed at the switch button**, not the mock's `<div id>` + `aria-labelledby`. A label on a button is valid HTML, gives the same accessible name, and keeps today's behaviour that clicking the label text flips the control.
3. **The help line is tied to the switch with `aria-describedby`,** so a screen reader reads it after the name.
4. **The reminder status box loses its `ml-6` indent** (it was there to line up with the checkbox text; with the switch on the right, the label starts at the left edge). It keeps its fill, border and text colours.
5. **All three `text-gray-400` help lines on the tab are warmed, not only the two switch ones:** the language help and the model help (in `AgentModelSelect.tsx`, used only by this tab) are also "help text under the Sam controls"; the repo help under Connections is the same leftover and is a one-word change, so it goes too. Overrule by dropping step 3c of Task 2.
6. **Out of scope:** the field labels stay `text-gray-700 font-medium` (the mock has charcoal, weight 600: a separate restyle); the app keeps the stacked label-over-select layout for language and model (the mock puts them side by side); the admin reminders page's own local `Switch` (`app/admin/reminders/page.tsx:264`) is not migrated to the new primitive.

## Global Constraints

- Clarity over cleverness; follow the patterns of the existing `components/ui/` primitives (a named export, a props interface, Tailwind classes as plain strings, no `clsx`). No new dependency.
- All user-facing text stays in `lib/copy.ts`. This plan adds no copy; it reuses `copy.settings.sam.reminders`, `remindersHelp`, `hideTitle`, `hideTitleHelp`.
- Behaviour identical: `save({ auto_reminders_enabled })` and `save({ hide_title_in_previews })` with the new boolean, the local mirror set first, nothing else sent. Neither control was disabled before and neither becomes disabled now (the primitive supports `disabled` for later use).
- TDD: write the failing test first in both tasks.
- The last check of each task: `npm run lint`, `npm test`, `npm run build`, `npm run type-check`. In a worktree, `build` and `type-check` are both required (CLAUDE.md, "Gotchas"), and the build needs dummy Firebase env values; run it as one line:

```
NEXT_PUBLIC_FIREBASE_API_KEY=dummy NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=dummy.firebaseapp.com NEXT_PUBLIC_FIREBASE_PROJECT_ID=dummy NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=dummy NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=1 NEXT_PUBLIC_FIREBASE_APP_ID=1:1:web:1 npm run build
```

  Run `build` before `type-check` (the build writes `lib/build-info.json`, which `tsc` needs). Never commit `lib/build-info.json`.
- Do not read any file whose name starts with `.env`.

## Review Focus

1. The switch's accessible name is exactly the label text, and its description is the help text: `getByRole('switch', { name: copy.settings.sam.reminders })` must find it.
2. Keyboard: the switch is a native `<button type="button">`, so Tab reaches it and Space and Enter flip it with no key handler. A focus ring shows on keyboard focus only (`focus-visible`), drawn on the track.
3. The two saves send the same body as before (Task 2's tests pin both fields and that nothing else rides along).
4. Playwright's `check()` and `isChecked()` work on `role="switch"` with `aria-checked`, so the e2e script's step 4 keeps working; Task 2 still moves it to `getByRole('switch', …)` so a regression to a checkbox fails loudly.

---

### Task 1: A Switch primitive in `components/ui/`

**Files:**
- Create: `components/ui/Switch.tsx`
- Create: `components/ui/__tests__/Switch.test.tsx`
- Modify: `app/globals.css` (one variable in `:root`, one line in `@theme inline`)
- Modify: `lib/__tests__/site-palette.test.ts` (one contrast check)

**Interfaces:**
- Produces: `export function Switch(props: SwitchProps)` with `SwitchProps = { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; id?: string; 'aria-describedby'?: string; 'aria-label'?: string; 'aria-labelledby'?: string }`. Tailwind colour `brand-toggle-off`.

- [ ] **Step 1: Write the failing tests**

Create `components/ui/__tests__/Switch.test.tsx`:

```tsx
// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import React from 'react'
import { Switch } from '../Switch'

afterEach(cleanup)

// The on/off control of the builder Settings tab: a real button with the
// switch role, named by a <label>, so Tab, Space and Enter work natively.
describe('Switch', () => {
  it('is a button with the switch role whose aria-checked follows checked', () => {
    const { rerender } = render(<Switch checked={false} onChange={() => {}} aria-label="Reminders" />)
    const sw = screen.getByRole('switch', { name: 'Reminders' })
    expect(sw.tagName).toBe('BUTTON')
    // type="button", so it never submits a surrounding form.
    expect(sw.getAttribute('type')).toBe('button')
    expect(sw.getAttribute('aria-checked')).toBe('false')

    rerender(<Switch checked onChange={() => {}} aria-label="Reminders" />)
    expect(sw.getAttribute('aria-checked')).toBe('true')
  })

  it('reports the opposite value on click and does not flip itself', () => {
    const onChange = vi.fn()
    render(<Switch checked={false} onChange={onChange} aria-label="Reminders" />)
    const sw = screen.getByRole('switch')
    fireEvent.click(sw)
    expect(onChange).toHaveBeenCalledWith(true)
    // Controlled: the parent decides the value.
    expect(sw.getAttribute('aria-checked')).toBe('false')
  })

  it('reports false when turned off', () => {
    const onChange = vi.fn()
    render(<Switch checked onChange={onChange} aria-label="Reminders" />)
    fireEvent.click(screen.getByRole('switch'))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('takes its name from a <label htmlFor> and its description from aria-describedby', () => {
    render(
      <div>
        <label htmlFor="sw">Hide the title</label>
        <p id="sw-help">Anyone holding the link sees the card.</p>
        <Switch id="sw" checked={false} onChange={() => {}} aria-describedby="sw-help" />
      </div>
    )
    const sw = screen.getByRole('switch', { name: 'Hide the title' })
    expect(sw.getAttribute('aria-describedby')).toBe('sw-help')
    expect(screen.getByLabelText('Hide the title')).toBe(sw)
  })

  it('clicking the label flips it, like a checkbox label', () => {
    const onChange = vi.fn()
    render(
      <div>
        <label htmlFor="sw">Hide the title</label>
        <Switch id="sw" checked={false} onChange={onChange} />
      </div>
    )
    fireEvent.click(screen.getByText('Hide the title'))
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('does nothing when disabled', () => {
    const onChange = vi.fn()
    render(<Switch checked={false} onChange={onChange} disabled aria-label="Reminders" />)
    const sw = screen.getByRole('switch') as HTMLButtonElement
    expect(sw.disabled).toBe(true)
    fireEvent.click(sw)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('colours the track navy when on and the off token when off', () => {
    const { container, rerender } = render(
      <Switch checked onChange={() => {}} aria-label="Reminders" />
    )
    const track = container.querySelector('[data-switch-track]')!
    expect(track.className).toContain('bg-brand-navy')
    rerender(<Switch checked={false} onChange={() => {}} aria-label="Reminders" />)
    expect(track.className).toContain('bg-brand-toggle-off')
  })
})
```

In `lib/__tests__/site-palette.test.ts`, inside `describe('builder console contrast …')`, after the `it('soft ink on white cards', …)` block, add:

```ts
  // A control's shape needs 3:1 against what is around it (WCAG 1.4.11):
  // the off track of a switch sits on a white card.
  it('the off track of a switch on white cards (3:1)', () => {
    expect(contrastRatio(token('brand-toggle-off'), WHITE)).toBeGreaterThanOrEqual(3)
  })
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `npx vitest run components/ui/__tests__/Switch.test.tsx lib/__tests__/site-palette.test.ts`
Expected: FAIL. `../Switch` cannot be resolved, and `--brand-toggle-off not found in globals.css`.

- [ ] **Step 3: Add the token in `app/globals.css`**

In `:root`, directly after `--brand-bubble: #f4efe4;`, add:

```css
  /* The off track of a switch (2026-12-05, from the Settings tab mock):
     3.7:1 on white, over the 3:1 a control's shape needs. */
  --brand-toggle-off: #8a8478;
```

In `@theme inline`, directly after `--color-brand-bubble: var(--brand-bubble);`, add:

```css
  --color-brand-toggle-off: var(--brand-toggle-off);
```

- [ ] **Step 4: Create `components/ui/Switch.tsx`**

```tsx
'use client'

// An on/off control: a real button with role="switch", so Tab reaches it and
// Space and Enter flip it with no key handler of our own. Controlled: it shows
// `checked` and reports the opposite value through onChange; the parent sets
// the new value.
//
// Name it with a <label htmlFor={id}> (clicking the label then flips it, as a
// checkbox label does), or with aria-labelledby / aria-label. Point
// aria-describedby at the help line under the label.
//
// Sizes follow the builder Settings tab mock: a 52x44 hit area, a 44x24 track
// right-aligned in it, a 20px knob. Navy when on, the warm grey token when off.
interface SwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  id?: string
  'aria-describedby'?: string
  'aria-label'?: string
  'aria-labelledby'?: string
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  id,
  'aria-describedby': describedBy,
  'aria-label': ariaLabel,
  'aria-labelledby': labelledBy,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-describedby={describedBy}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group inline-flex h-11 w-[52px] shrink-0 items-center justify-end rounded-lg focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span
        data-switch-track
        aria-hidden
        className={`flex h-6 w-11 items-center rounded-full p-0.5 transition-colors motion-reduce:transition-none group-focus-visible:ring-2 group-focus-visible:ring-brand-navy group-focus-visible:ring-offset-2 ${
          checked ? 'bg-brand-navy' : 'bg-brand-toggle-off'
        }`}
      >
        <span
          className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  )
}
```

(The track is 44px wide with 2px padding each side, so the 20px knob travels 20px: `translate-x-5`.)

- [ ] **Step 5: Run the tests to see them pass**

Run: `npx vitest run components/ui/__tests__/Switch.test.tsx lib/__tests__/site-palette.test.ts`
Expected: PASS.

- [ ] **Step 6: Full checks**

Run: `npm run lint && npm test`, then the build line from Global Constraints, then `npm run type-check`.
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add components/ui/Switch.tsx components/ui/__tests__/Switch.test.tsx app/globals.css lib/__tests__/site-palette.test.ts
git commit -m "UI: a Switch primitive and the off-track token, from the Settings tab mock"
```

(End the message with the attribution lines the session gives.)

---

### Task 2: The Sam controls use the switch, and the help text is warm

**Files:**
- Modify: `components/builder/SettingsTab.tsx` (the `checkbox` class constant at line 122; the language help at line 180; the reminders control at lines 191-213; the link-preview control at lines 215-229; the repo help at line 268)
- Modify: `components/builder/AgentModelSelect.tsx` (the help line, `text-gray-400`)
- Modify: `components/builder/__tests__/SettingsTab.test.tsx` (the two "saves the … switch" tests at lines 184-196, plus one new test)
- Modify: `scripts/e2e-settings-tab.mjs` (step 4, and the `--shot` screenshots)
- Modify: `CLAUDE.md` (Next Steps, "Queue", remove the "Builder Settings tab" bullet)

**Interfaces:**
- Consumes: `Switch` from `@/components/ui/Switch` (Task 1).

- [ ] **Step 1: Write the failing tests**

In `components/builder/__tests__/SettingsTab.test.tsx`, replace the two tests `'saves the reminders switch and shows its status at once'` and `'saves the link-preview switch'` (lines 184-196) with:

```tsx
  it('saves the reminders switch and shows its status at once', async () => {
    renderTab(project({ latest_session_created_at: new Date().toISOString() }))
    expect(screen.queryByText(t.reminders.sent(0))).toBeNull()
    const sw = screen.getByRole('switch', { name: t.sam.reminders })
    expect(sw.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(sw)
    // The switch shows the new value before the server answers.
    expect(sw.getAttribute('aria-checked')).toBe('true')
    await waitFor(() => expect(lastSave()?.auto_reminders_enabled).toBe(true))
    expect(screen.getByText(t.reminders.sent(0))).toBeTruthy()
    // Only this field rides along.
    const body = lastSave()!
    for (const key of ['language', 'model', 'hide_title_in_previews', 'github_repo']) {
      expect(key in body).toBe(false)
    }
  })

  it('turns reminders off with false', async () => {
    renderTab(project({ auto_reminders_enabled: true }))
    const sw = screen.getByRole('switch', { name: t.sam.reminders })
    expect(sw.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(sw)
    await waitFor(() => expect(lastSave()?.auto_reminders_enabled).toBe(false))
  })

  it('saves the link-preview switch', async () => {
    renderTab()
    const sw = screen.getByRole('switch', { name: t.sam.hideTitle })
    expect(sw.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(sw)
    expect(sw.getAttribute('aria-checked')).toBe('true')
    await waitFor(() => expect(lastSave()?.hide_title_in_previews).toBe(true))
    const body = lastSave()!
    for (const key of ['language', 'model', 'auto_reminders_enabled', 'github_repo']) {
      expect(key in body).toBe(false)
    }
  })
```

In the `describe('Settings tab: sections', …)` block, after the test `'has no per-round fields and no Save button, and points to Conversations'`, add:

```tsx
  it('shows Sam\'s two on/off settings as switches described by their help, with warm help text', () => {
    renderTab(project({ hide_title_in_previews: true }))
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)

    const reminders = screen.getByRole('switch', { name: t.sam.reminders })
    const hide = screen.getByRole('switch', { name: t.sam.hideTitle })
    expect(hide.getAttribute('aria-checked')).toBe('true')

    for (const [sw, help] of [
      [reminders, t.sam.remindersHelp],
      [hide, t.sam.hideTitleHelp],
    ] as const) {
      const helpEl = document.getElementById(sw.getAttribute('aria-describedby')!)!
      expect(helpEl.textContent).toBe(help)
    }

    // Every help line in the Sam section is the warm soft ink, none cool grey.
    for (const help of [
      t.sam.languageHelp,
      copy.agentModel.help,
      t.sam.remindersHelp,
      t.sam.hideTitleHelp,
    ]) {
      const el = screen.getByText(help)
      expect(el.className).toContain('text-brand-ink-soft')
      expect(el.className).not.toContain('text-gray-400')
    }
  })
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `npx vitest run components/builder/__tests__/SettingsTab.test.tsx`
Expected: FAIL. No element has the role `switch`; the help lines carry `text-gray-400`.

- [ ] **Step 3: Implement**

a. `components/builder/SettingsTab.tsx`:

1. Add the import after the `StatusMessage` import:

```tsx
import { Switch } from '@/components/ui/Switch'
```

2. Delete the `checkbox` class constant (line 122, `const checkbox = 'mt-0.5 h-4 w-4 …'`). Keep `field`.

3. Language help (line 180): change `className="text-xs text-gray-400 mt-1"` to `className="text-xs text-brand-ink-soft mt-1"`.

4. Replace the reminders block (the `<div>` from line 191 to 213, which holds the checkbox label and the `reminders &&` status box) with:

```tsx
          <div>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <label
                  htmlFor="sam-reminders"
                  className="block text-sm font-medium text-gray-700 cursor-pointer"
                >
                  {t.sam.reminders}
                </label>
                <p id="sam-reminders-help" className="text-xs text-brand-ink-soft">
                  {t.sam.remindersHelp}
                </p>
              </div>
              <Switch
                id="sam-reminders"
                checked={autoReminders}
                aria-describedby="sam-reminders-help"
                onChange={(next) => {
                  setAutoReminders(next)
                  save({ auto_reminders_enabled: next })
                }}
              />
            </div>
            {reminders && (
              <div className="mt-2 rounded-md bg-brand-bubble border border-brand-line-soft px-3 py-2 text-xs text-brand-ink-soft space-y-0.5">
                <div>{reminders.sent}</div>
                <div className="text-brand-ink-soft">{reminders.next}</div>
              </div>
            )}
          </div>
```

(The status box is unchanged except that `ml-6` is gone.)

5. Replace the link-preview `<label …>` block (lines 215-229) with:

```tsx
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <label
                htmlFor="sam-hide-title"
                className="block text-sm font-medium text-gray-700 cursor-pointer"
              >
                {t.sam.hideTitle}
              </label>
              <p id="sam-hide-title-help" className="text-xs text-brand-ink-soft">
                {t.sam.hideTitleHelp}
              </p>
            </div>
            <Switch
              id="sam-hide-title"
              checked={hideTitle}
              aria-describedby="sam-hide-title-help"
              onChange={(next) => {
                setHideTitle(next)
                save({ hide_title_in_previews: next })
              }}
            />
          </div>
```

6. Update the comment above `const live = {` (line 111): it says "The switches read the live values"; it is now literally true, leave it.

b. `components/builder/AgentModelSelect.tsx`: change the help line's `className="text-xs text-gray-400 mt-1"` to `className="text-xs text-brand-ink-soft mt-1"`.

c. `components/builder/SettingsTab.tsx`, the repo help under Connections (line 268): change `className="text-xs text-gray-400 mt-1"` to `className="text-xs text-brand-ink-soft mt-1"`. After this, `grep -n "text-gray-400" components/builder/SettingsTab.tsx components/builder/AgentModelSelect.tsx` prints nothing.

- [ ] **Step 4: Run the tests to see them pass**

Run: `npx vitest run components/builder/__tests__/SettingsTab.test.tsx components/builder/__tests__/AgentModelSelect.test.tsx components/ui/__tests__/Switch.test.tsx`
Expected: PASS, the existing tests included.

- [ ] **Step 5: The preview e2e script**

In `scripts/e2e-settings-tab.mjs`:

1. Header comment, step 4: change to "A switch saves on its own: turn on "Don't show the brief title in link previews" (a role=switch button, no checkbox left in Sam), reload, and it is still on (and the API agrees). With --shot, the Sam section is saved with both switches off and with both on." Add after the `--shot` usage line: "--shot also saves sam-off.png and sam-on.png, the Sam section alone."

2. Below the `section` helper, add:

```js
// The Sam card: the h2 holding the Sam heading button, then its Card.
const samCard = () => page.getByRole('heading', { level: 2, name: /^Sam/ }).locator('..')
const shotSam = async (name) => {
  if (!shotDir) return
  await samCard().screenshot({ path: `${shotDir}/${name}.png` })
  console.log(`screenshot: ${shotDir}/${name}.png`)
}
```

3. Replace step 4 (from `// 4. A switch saves on its own.` up to the `grade(await hide.isChecked(), 'and is still on after a reload')` line) with:

```js
  // 4. A switch saves on its own. Both Sam on/off settings are switches.
  grade((await samCard().getByRole('checkbox').count()) === 0, 'no checkbox left in the Sam section')
  const hide = page.getByRole('switch', { name: "Don't show the brief title in link previews" })
  const remind = page.getByRole('switch', { name: "Remind the maker by email if they don't respond" })
  grade((await hide.getAttribute('aria-checked')) === 'false', 'the link-preview switch starts off')
  grade((await remind.getAttribute('aria-checked')) === 'false', 'the reminders switch starts off')
  await shotSam('sam-off')
  let done = saved()
  await hide.click()
  await done
  grade((await project()).hide_title_in_previews === true, 'the link-preview switch saved without a Save button')
  done = saved()
  await remind.click()
  await done
  grade((await project()).auto_reminders_enabled === true, 'the reminders switch saved')
  await openSettings()
  grade((await hide.getAttribute('aria-checked')) === 'true', 'the link-preview switch is still on after a reload')
  grade((await remind.getAttribute('aria-checked')) === 'true', 'the reminders switch is still on after a reload')
  await shotSam('sam-on')
  // Keyboard: Space on the focused switch turns it back off.
  done = saved()
  await remind.focus()
  await page.keyboard.press('Space')
  await done
  grade((await project()).auto_reminders_enabled === false, 'Space on the focused reminders switch turned it off')
```

(The throwaway brief has no maker email, so turning reminders on sends nothing; the brief is deleted at the end.)

4. Run: `node --check scripts/e2e-settings-tab.mjs`
Expected: no output, exit 0.

- [ ] **Step 6: CLAUDE.md**

In Next Steps, "Queue", delete the whole bullet that starts "Builder Settings tab (PRs #273, #274), open from the mock:". Nothing else in CLAUDE.md changes. (The changelog entry is written at session end by the controller, not here.)

- [ ] **Step 7: Full checks**

Run: `npm run lint && npm test`, then the build line from Global Constraints, then `npm run type-check`.
Expected: all pass.

- [ ] **Step 8: Commit**

```bash
git add components/builder/SettingsTab.tsx components/builder/AgentModelSelect.tsx components/builder/__tests__/SettingsTab.test.tsx scripts/e2e-settings-tab.mjs CLAUDE.md
git commit -m "Settings tab: Sam's two on/off settings are switches, help text in warm ink"
```

(End the message with the attribution lines the session gives.)

---

## Preview check

Run by the controller after both tasks, from the main checkout (the script reads the gitignored `.ibuild4you-bypass` and `.test-admin-password` from the repo root; a worktree has neither unless they are copied in).

1. Put the branch on preview: `git push origin <branch>:preview --force`, then wait 1 to 2 minutes for Vercel to rebuild https://preview.ibuild4you.com.
2. Run the existing script with screenshots, into the scratchpad:

```
mkdir -p /private/tmp/claude-501/settings-switch-shots && node scripts/e2e-settings-tab.mjs --shot /private/tmp/claude-501/settings-switch-shots
```

How it gets there: `launchLoggedIn()` from `scripts/lib/preview-login.mjs` opens headless Chromium, sets the bypass cookie and signs the test admin in with the password (Playwright cannot drive Google sign-in). Step 1 creates a throwaway brief through "New brief" → Import JSON and takes the Bearer token from the create request. `openSettings()` loads `https://preview.ibuild4you.com/projects/<slug>?tab=settings` and waits for the Sam heading button. Step 4 takes `sam-off.png` (the Sam card alone, `locator.screenshot()` on the `h2`'s parent Card), clicks both switches, waits for each PATCH, reloads, and takes `sam-on.png`. The brief is deleted at the end, pass or fail.

3. Pass: the script ends `ALL PASS`, including "no checkbox left in the Sam section", both "still on after a reload" grades and the Space grade. Then read `sam-off.png` and `sam-on.png` (Read tool on the PNGs) and the full-page `settings.png` and `phone-settings.png`, and look for:
   - Off: both tracks warm grey (#8a8478), knob at the left. On: both tracks indigo, knob at the right.
   - The switch sits at the right edge of its row, vertically centred on the label and help text; the help text is warm grey-brown, the same colour as the "What Sam opens with next…" line under it, not the cooler, lighter grey it was.
   - On: the reminder status box ("No maker email set. Add one to turn reminders on.") sits under the reminders row at the left edge, no indent.
   - At 390 px (`phone-settings.png`) a long label wraps beside the switch; the switch never drops under it or gets squeezed.
   - Fail: a checkbox still visible, the knob not moving, a track with no fill, or a focus ring on mouse click.
4. Preview runs headless only (CLAUDE.md, "Browser testing runs headless"); do not pass a headed flag.
