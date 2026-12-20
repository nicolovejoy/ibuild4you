// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import React from 'react'
import { FerryDesk } from '../FerryDesk'
import type { FerryStamps } from '@/lib/builder/ferry-stamps'
import type { BriefContent, BriefNote } from '@/lib/types'
import { copy } from '@/lib/copy'

afterEach(cleanup)

const stamps = (overrides: Partial<FerryStamps> = {}): FerryStamps => ({
  pasteStatus: 'none',
  copied: {
    at: '2026-10-17T16:14:00.000Z',
    absolute: 'Oct 17, 9:14 AM',
    relative: '2 hours ago',
    recency: 'newest',
  },
  pasted: { at: null, absolute: '', relative: '', recency: null, version: null },
  maker: {
    at: '2026-10-16T20:00:00.000Z',
    absolute: 'Oct 16, 1:00 PM',
    relative: 'yesterday',
    recency: 'oldest',
    who: 'Sam',
    newerThanPaste: false,
  },
  ...overrides,
})

function renderDesk(props: Partial<React.ComponentProps<typeof FerryDesk>> = {}) {
  const handlers = {
    onPasteChange: vi.fn(),
    onImport: vi.fn(),
    onCopyPrep: vi.fn(),
    onCopyWhatsNew: vi.fn(),
    onEscapeEmpty: vi.fn(),
  }
  const desk = (overrides: Partial<React.ComponentProps<typeof FerryDesk>>) => (
    <FerryDesk
      stamps={stamps()}
      briefVersion={4}
      briefContent={null}
      sessionCount={3}
      pasteValue=""
      pasteError={null}
      importing={false}
      copyingPrep={false}
      copyingWhatsNew={false}
      whatsNewCopied={false}
      whatsNewBlocked={null}
      prepCopied={false}
      {...handlers}
      {...props}
      {...overrides}
    >
      <p>details body</p>
    </FerryDesk>
  )
  const { rerender } = render(desk({}))
  // rerender keeps the first call's props and applies only the overrides given.
  return {
    ...handlers,
    rerender: (overrides: Partial<React.ComponentProps<typeof FerryDesk>>) => rerender(desk(overrides)),
  }
}

describe('FerryDesk', () => {
  it('renders the three stamps with absolute time and "never" when missing', () => {
    renderDesk()
    expect(screen.getByText('Prep copied')).toBeTruthy()
    expect(screen.getByText('Payload pasted')).toBeTruthy()
    expect(screen.getByText('Last maker activity')).toBeTruthy()
    expect(screen.getByText('Oct 17, 9:14 AM')).toBeTruthy()
    expect(screen.getByText('Oct 16, 1:00 PM')).toBeTruthy()
    expect(screen.getByTestId('stamp-pasted').textContent).toContain('never')
    expect(screen.getByText('Brief v4 · session 3')).toBeTruthy()
  })

  it('notes on the maker stamp when it is newer than the paste', () => {
    renderDesk()
    expect(screen.queryByText(/newer than your paste/)).toBeNull()
    cleanup()

    const hot = stamps()
    hot.maker.newerThanPaste = true
    renderDesk({ stamps: hot })
    expect(screen.getByText(/newer than your paste/)).toBeTruthy()
  })

  it('colours each stamp by recency: newest green, middle amber, oldest red, missing grey', () => {
    const s = stamps()
    s.copied.recency = 'middle'
    s.pasted = { ...s.pasted, at: '2026-10-17T17:00:00.000Z', absolute: 'Oct 17, 10:00 AM', recency: 'newest' }
    renderDesk({ stamps: s })
    expect(screen.getByTestId('stamp-pasted').className).toContain('border-l-emerald-500')
    expect(screen.getByTestId('stamp-copied').className).toContain('border-l-amber-500')
    expect(screen.getByTestId('stamp-maker').className).toContain('border-l-red-500')
    // Colour is not the only signal: the dot carries the order in words.
    expect(screen.getByLabelText('Most recent')).toBeTruthy()
    expect(screen.getByLabelText('In between')).toBeTruthy()
    expect(screen.getByLabelText('Oldest')).toBeTruthy()
    cleanup()

    renderDesk() // pasted is missing in the default fixture
    expect(screen.getByTestId('stamp-pasted').className).not.toMatch(/border-l-(emerald|amber|red)/)
  })

  it('Details is collapsed by default, shows the hint, and reveals children on click', () => {
    renderDesk()
    const toggle = screen.getByRole('button', { name: /Details/ })
    // Children stay mounted while collapsed (so an in-progress brief edit
    // survives a collapse); the wrapper is hidden instead.
    const wrapper = screen.getByText('details body').parentElement as HTMLElement
    expect(wrapper.className).toContain('hidden')
    expect(toggle.getAttribute('aria-controls')).toBe(wrapper.id)
    expect(wrapper.id).toBeTruthy()
    expect(screen.getByText('brief · history · write note · attachments')).toBeTruthy()
    fireEvent.click(toggle)
    expect(wrapper.className).not.toContain('hidden')
    expect(screen.queryByText('brief · history · write note · attachments')).toBeNull()
  })

  it('keeps Details children mounted across a collapse', () => {
    function Stateful() {
      const [v, setV] = React.useState('')
      return <input aria-label="draft" value={v} onChange={(e) => setV(e.target.value)} />
    }
    render(
      <FerryDesk
        stamps={stamps()}
        briefVersion={4}
        briefContent={null}
        sessionCount={3}
        pasteValue=""
        onPasteChange={vi.fn()}
        pasteError={null}
        importing={false}
        onImport={vi.fn()}
        copyingPrep={false}
        copyingWhatsNew={false}
        whatsNewCopied={false}
        whatsNewBlocked={null}
        prepCopied={false}
        onCopyPrep={vi.fn()}
        onCopyWhatsNew={vi.fn()}
        onEscapeEmpty={vi.fn()}
      >
        <Stateful />
      </FerryDesk>
    )
    const toggle = screen.getByRole('button', { name: /Details/ })
    fireEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('draft'), { target: { value: 'half-typed' } })
    fireEvent.click(toggle) // collapse
    fireEvent.click(toggle) // reopen
    expect((screen.getByLabelText('draft') as HTMLInputElement).value).toBe('half-typed')
  })

  it('labels the paste box for screen readers', () => {
    renderDesk()
    expect(screen.getByLabelText('Paste the JSON from your prep chat here…').tagName).toBe('TEXTAREA')
  })

  it('omits the session part of the version line while sessions load', () => {
    renderDesk({ sessionCount: undefined })
    expect(screen.getByText('Brief v4')).toBeTruthy()
    expect(screen.queryByText(/session/)).toBeNull()
  })

  it('suffixes the pasted stamp with the version the paste produced', () => {
    renderDesk({
      stamps: stamps({
        pasted: { at: '2026-10-17T16:20:00.000Z', absolute: 'Oct 17, 9:20 AM', relative: '2 hours ago', recency: 'newest', version: 3 },
      }),
    })
    expect(screen.getByTestId('stamp-pasted').textContent).toContain('2 hours ago · v3')
  })

  it('Import is disabled when the box is empty and calls onImport when filled', () => {
    const empty = renderDesk()
    const importBtn = screen.getByRole('button', { name: /Import JSON/ }) as HTMLButtonElement
    expect(importBtn.disabled).toBe(true)
    fireEvent.click(importBtn)
    expect(empty.onImport).not.toHaveBeenCalled()
    cleanup()

    // An unstamped payload warns, so the filled button reads "Import anyway".
    const filled = renderDesk({ pasteValue: '{"brief":{}}' })
    fireEvent.click(screen.getByRole('button', { name: /^Import (JSON|anyway)$/ }))
    expect(filled.onImport).toHaveBeenCalledTimes(1)
    expect(filled.onImport).toHaveBeenCalledWith({ kinds: ['unstamped'], lockTopics: [] })
  })

  it('Copy prep is disabled when copyPrepDisabled is set and enabled otherwise', () => {
    const off = renderDesk({ copyPrepDisabled: true })
    const btn = screen.getByRole('button', { name: /Copy next-convo prep/ }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    expect(off.onCopyPrep).not.toHaveBeenCalled()
    cleanup()

    const on = renderDesk()
    fireEvent.click(screen.getByRole('button', { name: /Copy next-convo prep/ }))
    expect(on.onCopyPrep).toHaveBeenCalledTimes(1)
  })

  describe("Copy what's new", () => {
    const whatsNew = () =>
      screen.getByRole('button', { name: /Copy what's new/ }) as HTMLButtonElement

    it('sits next to Copy prep and calls onCopyWhatsNew', () => {
      const h = renderDesk()
      fireEvent.click(whatsNew())
      expect(h.onCopyWhatsNew).toHaveBeenCalledTimes(1)
      expect(h.onCopyPrep).not.toHaveBeenCalled()
      expect(screen.queryByTestId('whats-new-blocked')).toBeNull()
    })

    it.each(['nothing_new', 'no_brief', 'over_budget', 'brief_moved'] as const)(
      'is off for %s, with the reason as its title and a line',
      (reason) => {
        const h = renderDesk({ whatsNewBlocked: reason })
        expect(whatsNew().disabled).toBe(true)
        expect(whatsNew().getAttribute('title')).toBe(copy.brief.whatsNewBlocked[reason])
        expect(screen.getByTestId('whats-new-blocked').textContent).toBe(
          copy.brief.whatsNewBlocked[reason]
        )
        fireEvent.click(whatsNew())
        expect(h.onCopyWhatsNew).not.toHaveBeenCalled()
        // The full prep stays available.
        expect(
          (screen.getByRole('button', { name: /Copy next-convo prep/ }) as HTMLButtonElement)
            .disabled
        ).toBe(false)
      }
    )

    it('is off with no reason line while the project loads', () => {
      renderDesk({ copyPrepDisabled: true, whatsNewBlocked: 'nothing_new' })
      expect(whatsNew().disabled).toBe(true)
      expect(screen.queryByTestId('whats-new-blocked')).toBeNull()
    })

    // While an import runs the brief is refetched before the project is, so the
    // reason would be false for a moment: no line, no title, and no press.
    it('is off while importing, and gives no reason line or title for a block', () => {
      const h = renderDesk({ importing: true, whatsNewBlocked: 'brief_moved' })
      expect(whatsNew().disabled).toBe(true)
      expect(whatsNew().getAttribute('title')).toBeNull()
      expect(screen.queryByTestId('whats-new-blocked')).toBeNull()
      fireEvent.click(whatsNew())
      expect(h.onCopyWhatsNew).not.toHaveBeenCalled()
    })

    it('is off while importing even when nothing blocks it', () => {
      renderDesk({ importing: true, whatsNewBlocked: null })
      expect(whatsNew().disabled).toBe(true)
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

  it('renders notices inside the desk, after Import and before the Details toggle', () => {
    renderDesk({ notices: <p>ignored field note</p> })
    const notice = screen.getByText('ignored field note')
    const importBtn = screen.getByRole('button', { name: /Import JSON/ })
    const details = screen.getByRole('button', { name: /Details/ })
    // DOCUMENT_POSITION_FOLLOWING (4): the argument comes after the receiver.
    expect(importBtn.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(notice.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('Escape in an empty box calls onEscapeEmpty; in a filled box it blurs and does not', () => {
    const empty = renderDesk({ pasteValue: '   ' })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
    expect(empty.onEscapeEmpty).toHaveBeenCalledTimes(1)
    cleanup()

    const filled = renderDesk({ pasteValue: '{"brief":{}}' })
    const box = screen.getByRole('textbox')
    box.focus()
    expect(document.activeElement).toBe(box)
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(filled.onEscapeEmpty).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(box)
  })

  describe('paste status line', () => {
    const pasted = { at: '2026-10-17T16:20:00.000Z', absolute: 'Oct 17, 9:20 AM', relative: '1 hour ago', recency: 'newest' as const, version: 7 }

    it('shows nothing before the first paste', () => {
      renderDesk()
      expect(screen.queryByTestId('paste-status')).toBeNull()
    })

    it('says the paste is current while the maker has not written since', () => {
      renderDesk({ stamps: stamps({ pasteStatus: 'current', pasted }) })
      expect(screen.getByTestId('paste-status').textContent).toBe(
        'The paste of Oct 17, 9:20 AM (v7) is current: Sam has not written since.'
      )
    })

    it('says the paste is used and what comes next', () => {
      renderDesk({ stamps: stamps({ pasteStatus: 'used', pasted }) })
      expect(screen.getByTestId('paste-status').textContent).toBe(
        'The paste of Oct 17, 9:20 AM is used: Sam has written since. Next: copy the prep.'
      )
    })

    it('says the new payload is what is missing once the prep is copied', () => {
      renderDesk({ stamps: stamps({ pasteStatus: 'used_prep_copied', pasted }) })
      expect(screen.getByTestId('paste-status').textContent).toBe(
        'The paste of Oct 17, 9:20 AM is used, and you copied the prep after Sam last wrote. Next: paste the new payload.'
      )
    })
  })

  it('shows the brief version as a label at the top of the desk, before the stamps', () => {
    renderDesk()
    const label = screen.getByTestId('brief-version')
    expect(label.textContent).toBe('Brief v4 · session 3')
    const firstStamp = screen.getByTestId('stamp-copied')
    expect(label.compareDocumentPosition(firstStamp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  const pasteWithStamp = (v: number) =>
    JSON.stringify({ _payload_type: 'next-convo', _prep_stamp: { brief_version: v, note_ids: [] }, brief: {} })

  it('under the paste box, says the payload matches when its prep version is the live one', () => {
    renderDesk({ pasteValue: pasteWithStamp(4) })
    const line = screen.getByTestId('paste-version')
    expect(line.textContent).toBe('Prepped from v4 · matches the brief')
  })

  it('under the paste box, warns when the payload was prepped from an older version', () => {
    renderDesk({ pasteValue: pasteWithStamp(3) })
    const line = screen.getByTestId('paste-version')
    expect(line.textContent).toBe(
      'Brief moved from v3 to v4 since this prep. Re-copy the prep and regenerate. Import will stop and ask before saving.'
    )
  })

  it('shows no paste version line for an empty box, bad JSON, or a payload without a prep stamp', () => {
    renderDesk()
    expect(screen.queryByTestId('paste-version')).toBeNull()
    cleanup()
    renderDesk({ pasteValue: '{"brief":' })
    expect(screen.queryByTestId('paste-version')).toBeNull()
    cleanup()
    renderDesk({ pasteValue: '{"brief":{}}' })
    expect(screen.queryByTestId('paste-version')).toBeNull()
  })

  it('renders the openQuestions slot', () => {
    renderDesk({ openQuestions: <div data-testid="oq-slot">questions</div> })
    expect(screen.getByTestId('oq-slot')).toBeTruthy()
  })
})

// --- The preview under the paste box ---

const liveBrief = (over: Partial<BriefContent> = {}): BriefContent => ({
  problem: 'p',
  target_users: 't',
  features: ['f1'],
  constraints: 'c',
  additional_context: '',
  decisions: [
    { topic: 'Hosting', decision: 'Vercel' },
    { topic: 'Auth', decision: 'Google', locked: true },
    { topic: 'Billing', decision: 'Stripe' },
  ],
  open_risks: ['Slow imports'],
  ...over,
})

const patchPaste = (patch: Record<string, unknown>) => JSON.stringify({ brief_patch: patch })

describe('FerryDesk paste preview', () => {
  // The desk in these tests is at brief v4 (renderDesk's default).
  const stampedPatch = (prepVersion: number, patch: Record<string, unknown>) =>
    JSON.stringify({ _prep_stamp: { brief_version: prepVersion, note_ids: [] }, brief_patch: patch })

  it('a patch prepped from an older version is not evaluated: no Changes line and no failed drops', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: stampedPatch(3, { features: ['f1'], drop: { features: ['Gone already'] } }),
    })
    expect(screen.getByTestId('paste-not-evaluated').textContent).toBe(
      'Changes: not evaluated, because the brief moved.'
    )
    expect(screen.queryByTestId('paste-changes')).toBeNull()
    expect(screen.queryByTestId('paste-unmatched')).toBeNull()
  })

  it('the stale version line comes before the not-evaluated line', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: stampedPatch(3, { features: ['x'] }) })
    const version = screen.getByTestId('paste-version')
    const notEvaluated = screen.getByTestId('paste-not-evaluated')
    expect(version.compareDocumentPosition(notEvaluated) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a patch prepped from the live version is evaluated as before', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: stampedPatch(4, { features: ['x'] }) })
    expect(screen.getByTestId('paste-changes').textContent).toBe('Changes: 1 feature added')
    expect(screen.queryByTestId('paste-not-evaluated')).toBeNull()
  })

  it('shows nothing for an empty box', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: '' })
    expect(screen.queryByTestId('paste-changes')).toBeNull()
    expect(screen.queryByTestId('paste-unmatched')).toBeNull()
    expect(screen.queryByTestId('paste-locks')).toBeNull()
    expect(screen.queryByTestId('paste-rewrite')).toBeNull()
    expect(screen.queryByTestId('paste-no-brief')).toBeNull()
  })

  it('shows nothing while the JSON does not parse', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: '{ "brief_patch": ' })
    expect(screen.queryByTestId('paste-changes')).toBeNull()
  })

  it('shows the Changes line with counts for a patch', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: patchPaste({
        decisions: [
          { topic: 'Hosting', decision: 'Fly' },
          { topic: 'Email', decision: 'Resend' },
        ],
        open_risks: ['New risk'],
        drop: { features: ['f1'] },
      }),
    })
    expect(screen.getByTestId('paste-changes').textContent).toBe(
      'Changes: 1 decision revised, 1 added · 1 risk added · 1 feature dropped'
    )
  })

  it('says none when an unstamped patch changes nothing, without claiming notes fold', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: patchPaste({}) })
    expect(screen.getByTestId('paste-changes').textContent).toBe('Changes: none.')
  })

  it('says the notes still fold when a stamped patch changes nothing', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: JSON.stringify({
        _prep_stamp: { brief_version: 4, note_ids: ['n1'], report_ids: [] },
        brief_patch: {},
      }),
    })
    expect(screen.getByTestId('paste-changes').textContent).toBe('Changes: none. The notes still fold.')
  })

  it('warns when a payload with no brief or brief_patch would fold notes', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: JSON.stringify({
        _prep_stamp: { brief_version: 4, note_ids: ['n1', 'n2'], report_ids: [] },
        welcome_message: 'hi',
      }),
    })
    const line = screen.getByTestId('paste-implicit')
    expect(line.textContent).toBe(
      'No "brief" or "brief_patch" in this payload: the brief stays as it is, and 2 notes will be folded.'
    )
    expect(line.className).toContain('text-amber-700')
    expect(screen.queryByTestId('paste-changes')).toBeNull()
    cleanup()
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: JSON.stringify({
        _prep_stamp: { brief_version: 4, note_ids: ['n1'], report_ids: [] },
        welcome_message: 'hi',
      }),
    })
    expect(screen.getByTestId('paste-implicit').textContent).toContain('and 1 note will be folded.')
  })

  it('shows the plain none line for an implicit patch that folds no notes', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: JSON.stringify({
        _prep_stamp: { brief_version: 4, note_ids: [], report_ids: ['r1'] },
        welcome_message: 'hi',
      }),
    })
    expect(screen.queryByTestId('paste-implicit')).toBeNull()
    expect(screen.getByTestId('paste-changes').textContent).toBe('Changes: none. The notes still fold.')
  })

  it('does not warn for an explicit empty brief_patch', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: JSON.stringify({
        _prep_stamp: { brief_version: 4, note_ids: ['n1'], report_ids: [] },
        brief_patch: {},
        welcome_message: 'hi',
      }),
    })
    expect(screen.queryByTestId('paste-implicit')).toBeNull()
    expect(screen.getByTestId('paste-changes')).toBeTruthy()
  })

  it('names a drop that matches nothing, in warning style, without the already-imported hint', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: patchPaste({ drop: { open_risks: ['Ghost risk'] } }) })
    const line = screen.getByTestId('paste-unmatched')
    expect(line.textContent).toBe('Will not import: no risk in the brief reads "Ghost risk".')
    expect(line.className).toContain('text-amber-700')
    expect(line.textContent).not.toContain('already imported')
  })

  it('shows the locked line for a patch aimed at a locked topic', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: patchPaste({ decisions: [{ topic: 'Auth', decision: 'Email only' }] }),
    })
    const line = screen.getByTestId('paste-locks')
    expect(line.textContent).toBe(copy.brief.patchLocksKept(['Auth']))
    expect(line.className).toContain('text-amber-700')
  })

  it('shows the no-brief line for a patch when the project has no brief', () => {
    renderDesk({ briefContent: null, pasteValue: patchPaste({ features: ['x'] }) })
    expect(screen.getByTestId('paste-no-brief').textContent).toBe(copy.brief.patchNoBrief)
    expect(screen.queryByTestId('paste-changes')).toBeNull()
    cleanup()
    // An empty brief counts as no brief.
    renderDesk({
      briefContent: { problem: '', target_users: '', features: [], constraints: '', additional_context: '' },
      pasteValue: patchPaste({ features: ['x'] }),
    })
    expect(screen.getByTestId('paste-no-brief')).toBeTruthy()
  })

  // liveBrief has Hosting, Auth (locked) and Billing. A stamped paste has its
  // locks restored by the server; an unstamped one does not.
  const stamp = { brief_version: 4, note_ids: [] as string[] }

  it('names the unlocked decisions a stamped whole-brief payload leaves out, not the locked ones', () => {
    const next = liveBrief({ decisions: [{ topic: 'Hosting', decision: 'Vercel' }] })
    renderDesk({ briefContent: liveBrief(), pasteValue: JSON.stringify({ _prep_stamp: stamp, brief: next }) })
    expect(screen.getByTestId('paste-rewrite').textContent).toBe('Whole rewrite: removes 1 decision: "Billing"')
  })

  it('shows no rewrite line when a stamped payload only leaves out a locked decision', () => {
    const next = liveBrief({
      decisions: [
        { topic: 'Hosting', decision: 'Vercel' },
        { topic: 'Billing', decision: 'Stripe' },
      ],
    })
    renderDesk({ briefContent: liveBrief(), pasteValue: JSON.stringify({ _prep_stamp: stamp, brief: next }) })
    expect(screen.queryByTestId('paste-rewrite')).toBeNull()
  })

  it('names locked decisions too when the payload has no stamp', () => {
    const next = liveBrief({ decisions: [{ topic: 'Hosting', decision: 'Vercel' }] })
    renderDesk({ briefContent: liveBrief(), pasteValue: JSON.stringify({ brief: next }) })
    expect(screen.getByTestId('paste-rewrite').textContent).toBe(
      'Whole rewrite: removes 2 decisions: "Auth", "Billing"'
    )
  })

  it('does not throw on a malformed live brief with a patch payload', () => {
    const broken = { ...liveBrief(), decisions: 'x', open_risks: 5 } as unknown as BriefContent
    expect(() =>
      renderDesk({ briefContent: broken, pasteValue: patchPaste({ decisions: [{ topic: 'A', decision: 'b' }] }) })
    ).not.toThrow()
  })

  it('shows the rewrite line for a bare legacy brief too', () => {
    const next = liveBrief({ decisions: [] })
    renderDesk({ briefContent: liveBrief(), pasteValue: JSON.stringify(next) })
    expect(screen.getByTestId('paste-rewrite').textContent).toContain('removes 3 decisions')
  })

  it('shows no rewrite line when the whole brief keeps every decision', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: JSON.stringify({ brief: liveBrief() }) })
    expect(screen.queryByTestId('paste-rewrite')).toBeNull()
  })

  it('shows no rewrite line when there is no live brief', () => {
    renderDesk({ briefContent: null, pasteValue: JSON.stringify({ brief: liveBrief() }) })
    expect(screen.queryByTestId('paste-rewrite')).toBeNull()
  })

  it('does not throw on a whole brief with malformed decisions', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: JSON.stringify({ brief: { decisions: 'nope' } }) })
    expect(screen.queryByTestId('paste-rewrite')).toBeNull()
  })

  // The live brief holds one queued item and one open risk; the pasted whole
  // brief leaves both out.
  const withQueuedAndRisk = () => liveBrief({ queued: ['Add a timer'], open_risks: ['Slow imports'] })
  const pasteWithout = (noteIds: string[]) =>
    JSON.stringify({
      _prep_stamp: { brief_version: 4, note_ids: noteIds },
      brief: { ...withQueuedAndRisk(), queued: [], open_risks: [] },
    })

  it('names a queued item and a risk a whole brief leaves out, before Import', () => {
    renderDesk({ briefContent: withQueuedAndRisk(), pasteValue: pasteWithout([]) })
    expect(screen.getByTestId('paste-removed-queued').textContent).toBe(
      'Removes 1 queued item not found in shipped (a reworded one counts): "Add a timer"'
    )
    expect(screen.getByTestId('paste-removed-risks').textContent).toBe(
      'Removes 1 open risk that no folded note settles (a reworded one counts): "Slow imports"'
    )
  })

  it('does not name a risk a stamped unfolded note settles', () => {
    const n1 = { id: 'n1', risks_resolved: ['Slow imports'] } as unknown as BriefNote
    renderDesk({ briefContent: withQueuedAndRisk(), pasteValue: pasteWithout(['n1']), unfoldedNotes: [n1] })
    expect(screen.queryByTestId('paste-removed-risks')).toBeNull()
    expect(screen.getByTestId('paste-removed-queued')).toBeTruthy()
  })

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
})

describe('copy: preview wording', () => {
  const zero = {
    fields_replaced: [],
    decisions_revised: 0,
    decisions_added: 0,
    decisions_dropped: 0,
    features_added: 0,
    features_dropped: 0,
    risks_added: 0,
    risks_changed: 0,
    risks_dropped: 0,
    queued_added: 0,
    queued_dropped: 0,
    shipped_added: 0,
  }
  it('puts the noun on the first non-zero count of each group', () => {
    expect(copy.brief.patchPreview({ ...zero, decisions_revised: 2, decisions_added: 1, decisions_dropped: 1 }, true)).toBe(
      'Changes: 2 decisions revised, 1 added, 1 dropped'
    )
    expect(copy.brief.patchPreview({ ...zero, decisions_added: 1 }, true)).toBe('Changes: 1 decision added')
    expect(copy.brief.patchPreview({ ...zero, decisions_dropped: 2 }, true)).toBe('Changes: 2 decisions dropped')
    expect(copy.brief.patchPreview({ ...zero, risks_added: 1, risks_changed: 1, risks_dropped: 1 }, true)).toBe(
      'Changes: 1 risk added, 1 changed, 1 dropped'
    )
    expect(copy.brief.patchPreview({ ...zero, features_added: 1, features_dropped: 1 }, true)).toBe(
      'Changes: 1 feature added, 1 dropped'
    )
    expect(copy.brief.patchPreview({ ...zero, queued_added: 2 }, true)).toBe('Changes: 2 queued items added')
    expect(copy.brief.patchPreview({ ...zero, queued_added: 1, queued_dropped: 1 }, true)).toBe(
      'Changes: 1 queued item added, 1 dropped'
    )
    expect(copy.brief.patchPreview({ ...zero, shipped_added: 1 }, true)).toBe('Changes: 1 shipped item added')
    expect(copy.brief.patchPreview({ ...zero, shipped_added: 2 }, true)).toBe('Changes: 2 shipped items added')
    expect(copy.brief.patchPreview({ ...zero, fields_replaced: ['constraints', 'problem'] }, true)).toBe(
      'Changes: constraints, problem replaced'
    )
  })
  it('joins groups with a middle dot and says none when all are zero', () => {
    expect(copy.brief.patchPreview({ ...zero, decisions_revised: 2, decisions_added: 1, risks_dropped: 1, features_added: 1 }, true)).toBe(
      'Changes: 2 decisions revised, 1 added · 1 risk dropped · 1 feature added'
    )
    expect(copy.brief.patchPreview(zero, true)).toBe('Changes: none. The notes still fold.')
    expect(copy.brief.patchPreview(zero, false)).toBe('Changes: none.')
  })
  it('patchDropUnmatched keeps the import wording with preview false and drops the hint with true', () => {
    const u = { decisions: [], features: [], open_risks: ['R'], queued: [] }
    expect(copy.brief.patchDropUnmatched(u, false)).toContain('Not imported: no risk in the brief reads "R".')
    expect(copy.brief.patchDropUnmatched(u, false)).toContain(
      'If this payload was already imported, the brief is saved: remove "brief_patch" from the JSON to import the rest, and choose Save anyway if asked.'
    )
    expect(copy.brief.patchDropUnmatched(u, true)).toBe('Will not import: no risk in the brief reads "R".')
  })
  it('patchImplicitFolds counts the notes', () => {
    expect(copy.brief.patchImplicitFolds(1)).toBe(
      'No "brief" or "brief_patch" in this payload: the brief stays as it is, and 1 note will be folded.'
    )
    expect(copy.brief.patchImplicitFolds(3)).toContain('and 3 notes will be folded.')
  })
  it('wholeRewriteRemoves lists the topics', () => {
    expect(copy.brief.wholeRewriteRemoves(['A', 'B', 'C'])).toBe('Whole rewrite: removes 3 decisions: "A", "B", "C"')
    expect(copy.brief.wholeRewriteRemoves(['A'])).toBe('Whole rewrite: removes 1 decision: "A"')
  })

  it('renders the roundDraft slot', () => {
    renderDesk({ roundDraft: <p data-testid="round-draft-slot">A drafted round waits</p> })
    expect(screen.getByTestId('round-draft-slot')).toBeTruthy()
  })
})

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
    const { rerender } = renderDesk({ briefContent: liveBrief(), pasteValue: stalePatch, followUp, importing: true })
    expect(screen.queryByTestId('paste-version')).toBeNull()
    expect(screen.queryByTestId('paste-not-evaluated')).toBeNull()
    expect(screen.queryByTestId('paste-follow-up')).toBeNull()

    rerender({ importing: false })
    expect(screen.getByTestId('paste-version')).toBeTruthy()
    expect(screen.getByTestId('paste-not-evaluated')).toBeTruthy()
    expect(screen.getByTestId('paste-follow-up').textContent).toBe(
      'Then starts conversation 32 and emails Danny.'
    )
  })

  it('still shows an import error while importing', () => {
    renderDesk({ pasteValue: stalePatch, pasteError: 'Failed to save', importing: true })
    expect(screen.getByText('Failed to save')).toBeTruthy()
  })

  it('still shows an import error while importing is false', () => {
    renderDesk({ pasteValue: stalePatch, pasteError: 'Failed to save', importing: false })
    expect(screen.getByText('Failed to save')).toBeTruthy()
  })

  // The brief of this very paste is saved and only the rest failed: the brief
  // moved because of this paste, so the stale lines would be untrue.
  it('shows no version or preview line once this paste has saved its brief, and keeps the follow-up line', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: stalePatch, followUp, pasteBriefSaved: true })
    expect(screen.queryByTestId('paste-version')).toBeNull()
    expect(screen.queryByTestId('paste-not-evaluated')).toBeNull()
    expect(screen.queryByText(copy.brief.patchNotEvaluated)).toBeNull()
    expect(screen.getByTestId('paste-follow-up').textContent).toBe(
      'Then starts conversation 32 and emails Danny.'
    )
  })
})

// --- The warnings before the press ---

describe('FerryDesk warnings before the press', () => {
  const stamp = { brief_version: 4, note_ids: [] as string[] }
  const stampedPatch = (patch: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ _prep_stamp: stamp, brief_patch: patch, ...extra })
  const unstampedPatch = JSON.stringify({ brief_patch: { features: ['x'] } })
  const filler = (n: number): string[] =>
    Array.from({ length: n }, (_, i) => `Feature ${String(i + 1).padStart(3, '0')} lorem ipsum dolor sit amet consectetur`)
  const start = { kind: 'start' as const, sessionNumber: 34, names: 'Mara' }
  const remind = { kind: 'remind' as const, sessionNumber: 34, names: 'Mara' }

  it('the button says "anyway" in warning style when a preview line warns', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: unstampedPatch, followUp: start })
    const btn = screen.getByRole('button', { name: 'Import & start conversation 34 anyway' })
    expect(btn.className).toContain('bg-amber-600')
  })

  it('the remind and plain labels gain "anyway" too', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: unstampedPatch, followUp: remind })
    expect(screen.getByRole('button', { name: 'Import & remind Mara anyway' })).toBeTruthy()
    cleanup()
    renderDesk({ briefContent: liveBrief(), pasteValue: unstampedPatch })
    const plain = screen.getByRole('button', { name: 'Import anyway' })
    expect(plain.className).toContain('bg-amber-600')
  })

  it('no warning, no "anyway"', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: stampedPatch({ features: ['x'] }), followUp: start })
    const btn = screen.getByRole('button', { name: 'Import & start conversation 34' })
    expect(btn.className).toContain('bg-brand-navy')
    expect(screen.queryByRole('button', { name: /anyway/ })).toBeNull()
  })

  it('the secondary import link is unchanged when the preview warns', () => {
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: unstampedPatch,
      followUp: start,
      onImportOnly: vi.fn(),
    })
    expect(screen.getByRole('button', { name: 'Import without starting' })).toBeTruthy()
  })

  it('shows the unstamped, ignored-fields and size lines', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: unstampedPatch })
    expect(screen.getByTestId('paste-unstamped').textContent).toBe(copy.brief.previewUnstamped)
    cleanup()
    renderDesk({
      briefContent: liveBrief(),
      pasteValue: stampedPatch({}, { seed_questions: ['q'] }),
      sessionMode: 'converge',
    })
    expect(screen.getByTestId('paste-ignored-fields').className).toContain('text-amber-700')
    cleanup()
    // 500 filler features put the saved brief over the 24,000 warn line.
    renderDesk({
      briefContent: liveBrief({ features: filler(500) }),
      pasteValue: stampedPatch({ features: ['x'] }),
    })
    expect(screen.getByTestId('paste-size').className).toContain('text-amber-700')
  })

  it('onImport gets the warnings of the text in the box at the press', () => {
    const h = renderDesk({ briefContent: liveBrief(), pasteValue: stampedPatch({ features: ['x'] }) })
    h.rerender({ pasteValue: unstampedPatch })
    fireEvent.click(screen.getByRole('button', { name: 'Import anyway' }))
    expect(h.onImport).toHaveBeenCalledWith({ kinds: ['unstamped'], lockTopics: [] })
  })

  it('Import without starting passes the same warnings', () => {
    const onImportOnly = vi.fn()
    renderDesk({ briefContent: liveBrief(), pasteValue: unstampedPatch, followUp: start, onImportOnly })
    fireEvent.click(screen.getByRole('button', { name: 'Import without starting' }))
    expect(onImportOnly).toHaveBeenCalledWith({ kinds: ['unstamped'], lockTopics: [] })
  })

  it('a stale stamped patch: the button says "anyway" and the press passes null', () => {
    const stale = JSON.stringify({
      _prep_stamp: { brief_version: 3, note_ids: [] },
      brief_patch: { features: ['x'] },
    })
    const h = renderDesk({ briefContent: liveBrief(), pasteValue: stale, followUp: start })
    expect(screen.getByTestId('paste-not-evaluated')).toBeTruthy()
    const btn = screen.getByRole('button', { name: 'Import & start conversation 34 anyway' })
    expect(btn.className).toContain('bg-amber-600')
    fireEvent.click(btn)
    expect(h.onImport).toHaveBeenCalledWith(null)
  })

  it('keeps the "anyway" label and warning style while the import runs', () => {
    renderDesk({ briefContent: liveBrief(), pasteValue: unstampedPatch, followUp: start, importing: true })
    // The lines are hidden while importing, but the button keeps the label of the press.
    expect(screen.queryByTestId('paste-unstamped')).toBeNull()
    const btn = screen.getByRole('button', { name: /Import & start conversation 34 anyway/ })
    expect(btn.className).toContain('bg-amber-600')
  })

  it('keeps the label the press was made with when the paste reads differently mid-import', () => {
    // Pressed on a clean stamped patch; the import's own save moves the brief to v5,
    // so the same paste now reads as stale. The label stays the plain one.
    const clean = JSON.stringify({ _prep_stamp: stamp, brief_patch: { features: ['x'] } })
    const h = renderDesk({ briefContent: liveBrief(), pasteValue: clean, followUp: start })
    fireEvent.click(screen.getByRole('button', { name: 'Import & start conversation 34' }))
    h.rerender({ importing: true, briefVersion: 5 })
    expect(screen.getByRole('button', { name: /Import & start conversation 34$/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /anyway/ })).toBeNull()
  })

  it('passes null while the paste\'s brief is already saved', () => {
    const h = renderDesk({
      briefContent: liveBrief(),
      pasteValue: unstampedPatch,
      followUp: start,
      pasteBriefSaved: true,
    })
    const btn = screen.getByRole('button', { name: 'Import & start conversation 34' })
    expect(btn.className).toContain('bg-brand-navy')
    fireEvent.click(btn)
    expect(h.onImport).toHaveBeenCalledWith(null)
  })
})
