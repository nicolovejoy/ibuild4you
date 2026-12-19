import { describe, expect, it } from 'vitest'
import { pastePreview, pastePreviewLines } from '../paste-preview'
import { applyBriefPatch } from '../patch'
import { BRIEF_CHAR_BUDGET, BRIEF_WARN_CHARS, briefSizeChars } from '@/lib/agent/brief-size'
import { copy } from '@/lib/copy'
import type { BriefContent, BriefNote } from '@/lib/types'

const filler = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `Feature ${String(i + 1).padStart(3, '0')} lorem ipsum dolor sit amet consectetur`)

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

// Sizes found by measuring, pinned by the guard test below.
const JUST_UNDER_WARN = 447 // briefSizeChars just under 24,000
const OVER_BUDGET = 562 // briefSizeChars over 30,000
const nearBrief = () => liveBrief({ features: filler(JUST_UNDER_WARN) })

const stamp = { brief_version: 4, note_ids: [] as string[] }
const patchPaste = (patch: Record<string, unknown>, stamped = true, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ ...(stamped ? { _prep_stamp: stamp } : {}), brief_patch: patch, ...extra })
const wholePaste = (brief: unknown, stamped = true, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ ...(stamped ? { _prep_stamp: stamp } : {}), brief, ...extra })

const ids = (lines: { id: string }[]) => lines.map((l) => l.id)

describe('fixture guard', () => {
  it('pins the sizes the size tests rely on', () => {
    expect(briefSizeChars(nearBrief())).toBeLessThan(BRIEF_WARN_CHARS)
    expect(briefSizeChars(nearBrief())).toBeGreaterThan(BRIEF_WARN_CHARS - 200)
    expect(briefSizeChars(liveBrief({ features: filler(OVER_BUDGET) }))).toBeGreaterThan(BRIEF_CHAR_BUDGET)
    expect(briefSizeChars(liveBrief({ features: filler(OVER_BUDGET - 1) }))).toBeLessThan(BRIEF_CHAR_BUDGET)
  })
})

describe('pastePreview size line', () => {
  it('size: no line and no kind below the warn share', () => {
    const r = pastePreview(patchPaste({ features: ['one more'] }), liveBrief(), 4)
    expect(ids(r.lines)).not.toContain('size')
    expect(r.warnings?.kinds).not.toContain('size-near')
    expect(r.warnings?.kinds).not.toContain('size-over')
  })

  it('size: near for a patch whose merged brief crosses the warn share, though the patch alone is small', () => {
    const live = nearBrief()
    const patch = { features: ['Feature 999 lorem ipsum dolor sit amet consectetur, a long one to cross the line'.repeat(2)] }
    const merged = applyBriefPatch(live, patch).content
    expect(briefSizeChars(merged)).toBeGreaterThanOrEqual(BRIEF_WARN_CHARS)
    const r = pastePreview(patchPaste(patch), live, 4)
    expect(r.lines).toContainEqual({
      id: 'size',
      warn: true,
      text: copy.brief.previewSizeNear(briefSizeChars(merged), BRIEF_CHAR_BUDGET),
    })
    expect(r.warnings?.kinds).toContain('size-near')
  })

  it('size: over for a whole brief over the budget, measured on the pasted brief', () => {
    const pasted = liveBrief({ features: filler(OVER_BUDGET) })
    const r = pastePreview(wholePaste(pasted), liveBrief(), 4)
    expect(r.lines).toContainEqual({
      id: 'size',
      warn: true,
      text: copy.brief.previewSizeOver(briefSizeChars(pasted), BRIEF_CHAR_BUDGET),
    })
    expect(r.warnings?.kinds).toContain('size-over')
  })

  describe('a whole brief that leaves out a locked decision', () => {
    // The live brief holds one long locked decision; the pasted brief leaves it out.
    const longLock = { topic: 'Auth', decision: 'Google, '.repeat(250), locked: true }
    const live = liveBrief({ decisions: [longLock] })
    const pasted = liveBrief({ features: filler(OVER_BUDGET - 20), decisions: [{ topic: 'Hosting', decision: 'Vercel' }] })
    const restored = { ...pasted, decisions: [longLock, ...(pasted.decisions ?? [])] }

    it('size: a stamped whole brief is measured with the locked decisions the save puts back', () => {
      expect(briefSizeChars(pasted)).toBeLessThan(BRIEF_CHAR_BUDGET)
      expect(briefSizeChars(restored)).toBeGreaterThan(BRIEF_CHAR_BUDGET)
      const r = pastePreview(wholePaste(pasted), live, 4)
      expect(r.lines).toContainEqual({
        id: 'size',
        warn: true,
        text: copy.brief.previewSizeOver(briefSizeChars(restored), BRIEF_CHAR_BUDGET),
      })
      expect(r.warnings?.kinds).toContain('size-over')
    })

    it('size: an unstamped whole brief is measured as pasted, as the server restores no locks for it', () => {
      const r = pastePreview(wholePaste(pasted, false), live, 4)
      expect(r.lines).toContainEqual({
        id: 'size',
        warn: true,
        text: copy.brief.previewSizeNear(briefSizeChars(pasted), BRIEF_CHAR_BUDGET),
      })
      expect(r.warnings?.kinds).not.toContain('size-over')
    })
  })

  it('size: a whole brief with no live brief is still measured', () => {
    const pasted = liveBrief({ features: filler(OVER_BUDGET) })
    const r = pastePreview(wholePaste(pasted), null, null)
    expect(ids(r.lines)).toEqual(['size'])
    expect(r.warnings?.kinds).toEqual(['size-over'])
  })

  it('size: the legacy bare brief is measured too', () => {
    const pasted = liveBrief({ features: filler(OVER_BUDGET) })
    const r = pastePreview(JSON.stringify({ _prep_stamp: stamp, ...pasted }), liveBrief(), 4)
    expect(r.warnings?.kinds).toContain('size-over')
  })
})

describe('pastePreview ignored fields', () => {
  it('ignored-fields: forecast line for seed questions in converge, and for directives in discover', () => {
    const seeds = pastePreview(patchPaste({}, true, { seed_questions: ['q'] }), liveBrief(), 4, 'converge')
    expect(seeds.lines).toContainEqual({
      id: 'ignored-fields',
      warn: true,
      text: copy.brief.importIgnoredSeedQuestionsForecast,
    })
    expect(seeds.warnings?.kinds).toContain('ignored-fields')
    const directives = pastePreview(patchPaste({}, true, { builder_directives: ['d'] }), liveBrief(), 4, 'discover')
    expect(directives.lines).toContainEqual({
      id: 'ignored-fields',
      warn: true,
      text: copy.brief.importIgnoredDirectivesForecast,
    })
    expect(directives.warnings?.kinds).toContain('ignored-fields')
  })

  it('ignored-fields: also for a whole brief, none for the bare legacy form', () => {
    const whole = pastePreview(wholePaste(liveBrief(), true, { seed_questions: ['q'] }), liveBrief(), 4, 'converge')
    expect(ids(whole.lines)).toContain('ignored-fields')
    const bare = pastePreview(
      JSON.stringify({ _prep_stamp: stamp, ...liveBrief(), seed_questions: ['q'] }),
      liveBrief(),
      4,
      'converge'
    )
    expect(ids(bare.lines)).not.toContain('ignored-fields')
  })

  it('ignored-fields: left out while the mode is unknown, unless the payload sets session_mode', () => {
    const unknown = pastePreview(patchPaste({}, true, { seed_questions: ['q'] }), liveBrief(), 4, undefined)
    expect(ids(unknown.lines)).not.toContain('ignored-fields')
    const set = pastePreview(
      patchPaste({}, true, { seed_questions: ['q'], session_mode: 'converge' }),
      liveBrief(),
      4,
      undefined
    )
    expect(set.lines).toContainEqual({
      id: 'ignored-fields',
      warn: true,
      text: copy.brief.importIgnoredSeedQuestionsForecast,
    })
  })
})

describe('pastePreview unstamped line', () => {
  it('unstamped: shown for an unstamped patch and an unstamped whole brief, not for a stamped one', () => {
    const line = { id: 'unstamped', warn: true, text: copy.brief.previewUnstamped }
    const patch = pastePreview(patchPaste({ features: ['x'] }, false), liveBrief(), 4)
    expect(patch.lines).toContainEqual(line)
    expect(patch.warnings?.kinds).toContain('unstamped')
    const whole = pastePreview(wholePaste(liveBrief(), false), liveBrief(), 4)
    expect(whole.lines).toContainEqual(line)
    expect(whole.warnings?.kinds).toContain('unstamped')
    const noLive = pastePreview(wholePaste(liveBrief(), false), null, null)
    expect(noLive.lines).toContainEqual(line)
    const stamped = pastePreview(patchPaste({ features: ['x'] }, true), liveBrief(), 4)
    expect(ids(stamped.lines)).not.toContain('unstamped')
    expect(stamped.warnings?.kinds).not.toContain('unstamped')
  })
})

describe('pastePreview warning kinds', () => {
  it('locks: the kind carries the topics on the line', () => {
    const r = pastePreview(patchPaste({ decisions: [{ topic: 'Auth', decision: 'Email link' }] }), liveBrief(), 4)
    expect(ids(r.lines)).toContain('locks')
    expect(r.warnings?.kinds).toContain('locks')
    expect(r.warnings?.lockTopics).toEqual(['Auth'])
  })

  it('kinds follow the warning lines and nothing else', () => {
    const quiet = pastePreview(patchPaste({ features: ['x'] }), liveBrief(), 4)
    expect(quiet.warnings).toEqual({ kinds: [], lockTopics: [] })
    // unmatched and rewrite warn on screen but are not import warnings
    const unmatched = pastePreview(patchPaste({ drop: { features: ['Not there'] } }), liveBrief(), 4)
    expect(ids(unmatched.lines)).toContain('unmatched')
    expect(unmatched.warnings).toEqual({ kinds: [], lockTopics: [] })
    const rewrite = pastePreview(wholePaste(liveBrief({ decisions: [] })), liveBrief(), 4)
    expect(ids(rewrite.lines)).toContain('rewrite')
    expect(rewrite.warnings).toEqual({ kinds: [], lockTopics: [] })
    const implicit = pastePreview(
      JSON.stringify({ _prep_stamp: { brief_version: 4, note_ids: ['n1'] }, welcome_message: 'hi' }),
      liveBrief(),
      4
    )
    expect(ids(implicit.lines)).toContain('implicit')
    expect(implicit.warnings).toEqual({ kinds: [], lockTopics: [] })
  })

  it('warnings is null when nothing was evaluated', () => {
    const nothing = { lines: [], warnings: null }
    expect(pastePreview('', liveBrief(), 4)).toEqual(nothing)
    expect(pastePreview('{ "brief_patch": ', liveBrief(), 4)).toEqual(nothing)
    const noBrief = pastePreview(patchPaste({ features: ['x'] }, false), null, null)
    expect(noBrief.lines).toEqual([{ id: 'no-brief', text: copy.brief.patchNoBrief, warn: true }])
    expect(noBrief.warnings).toBeNull()
    const old = pastePreview(
      JSON.stringify({ _prep_stamp: { brief_version: 3, note_ids: [] }, brief_patch: { features: ['x'] } }),
      // Over the budget, so a preview that ran would carry a size line and kind.
      liveBrief({ features: filler(OVER_BUDGET) }),
      4
    )
    expect(old.lines).toEqual([{ id: 'not-evaluated', text: copy.brief.patchNotEvaluated, warn: true }])
    expect(old.warnings).toBeNull()
  })

  it('warnings is null for a patch that is not an object, and for a pasted brief that is not an object', () => {
    expect(pastePreview(JSON.stringify({ brief_patch: ['x'] }), liveBrief(), 4).warnings).toBeNull()
    expect(pastePreview(JSON.stringify({ brief: 'text' }), liveBrief(), 4).warnings).toBeNull()
  })
})

describe('pastePreviewLines', () => {
  it('returns the lines of pastePreview without the size, ignored-fields and unstamped lines', () => {
    const paste = wholePaste(liveBrief({ features: filler(OVER_BUDGET), decisions: [] }), false, {
      seed_questions: ['q'],
    })
    const full = pastePreview(paste, liveBrief(), 4, 'converge')
    expect(ids(full.lines)).toEqual(expect.arrayContaining(['size', 'ignored-fields', 'unstamped']))
    const lines = pastePreviewLines(paste, liveBrief(), 4)
    expect(ids(lines)).toEqual(['rewrite'])
    expect(lines).toEqual(
      full.lines.filter((l) => !['size', 'ignored-fields', 'unstamped'].includes(l.id))
    )
  })

  it('keeps an empty result for a whole brief with nothing to compare, as the round drafts had it', () => {
    expect(pastePreviewLines(wholePaste(liveBrief()), null, null)).toEqual([])
    expect(pastePreviewLines(wholePaste(liveBrief()), liveBrief(), 4)).toEqual([])
  })
})

describe('pastePreview never throws', () => {
  it('a malformed live brief gives { lines: [], warnings: null } or a valid preview', () => {
    const malformed = { features: 'not a list', decisions: 'nope' } as unknown as BriefContent
    for (const paste of [patchPaste({ features: ['x'] }), wholePaste(liveBrief()), '{"brief":{"decisions":5}}']) {
      const r = pastePreview(paste, malformed, 4, 'discover')
      expect(Array.isArray(r.lines)).toBe(true)
      expect(r.warnings === null || Array.isArray(r.warnings.kinds)).toBe(true)
    }
  })
})

describe('pastePreview whole brief with malformed decision entries', () => {
  // A null entry and an entry with no topic must not throw (a throw would give
  // no preview at all): they are left out of the comparison, so the live
  // decisions they do not match are named as removed. Auth is locked and the
  // paste is stamped, so the server puts it back and it is not named.
  it.each([
    ['a null entry', [null]],
    ['an entry with no topic', [{ decision: 'x' }]],
  ])('%s: the preview still runs and names the live decisions it leaves out', (_name, decisions) => {
    const r = pastePreview(wholePaste({ ...liveBrief(), decisions }), liveBrief(), 4)
    expect(r.lines).toContainEqual({ id: 'rewrite', warn: true, text: copy.brief.wholeRewriteRemoves(['Hosting', 'Billing']) })
  })
})

describe('pastePreview removed queued items and risks', () => {
  const live = liveBrief({ queued: ['Add a timer', 'Bigger letters'], open_risks: ['Slow imports', 'Builder picks: a, b'] })
  const noteStamp = { brief_version: 4, note_ids: ['n1'] }
  const n1 = { id: 'n1', risks_resolved: [{ text: 'Slow imports', resolution: 'Fine' }] } as unknown as BriefNote

  it('a whole brief names each queued item and unsettled risk it leaves out', () => {
    const r = pastePreview(wholePaste({ ...live, queued: ['Add a timer'], open_risks: ['Slow imports'] }), live, 4)
    expect(r.lines).toContainEqual({ id: 'removed-queued', warn: true, text: copy.brief.removesQueued(['Bigger letters']) })
    expect(r.lines).toContainEqual({ id: 'removed-risks', warn: true, text: copy.brief.removesRisks(['Builder picks: a, b']) })
    expect(r.lines.find((l) => l.id === 'removed-risks')?.text).toBe(
      'Removes 1 open risk that no folded note settles (a reworded one counts): "Builder picks: a, b"'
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
  it('the plural lines say what the comparison cannot tell apart', () => {
    expect(copy.brief.removesQueued(['A', 'B'])).toBe('Removes 2 queued items not found in shipped (a reworded one counts): "A", "B"')
    expect(copy.brief.removesRisks(['A', 'B'])).toBe('Removes 2 open risks that no folded note settles (a reworded one counts): "A", "B"')
  })
  it('adds no warning kind, and the round drafts do not get the lines', () => {
    const paste = wholePaste({ ...live, queued: [], open_risks: [] })
    expect(pastePreview(paste, live, 4).warnings?.kinds).toEqual([])
    expect(ids(pastePreviewLines(paste, live, 4))).not.toContain('removed-queued')
    expect(ids(pastePreviewLines(paste, live, 4))).not.toContain('removed-risks')
  })
})

describe('pastePreview removed lines when the pasted decisions are not a list', () => {
  it('still names the queued item and the risk a whole brief leaves out', () => {
    const live = liveBrief({ queued: ['Add a timer'], open_risks: ['Slow imports'] })
    const r = pastePreview(wholePaste({ ...live, decisions: 'x', queued: [], open_risks: [] }), live, 4)
    expect(r.lines).toContainEqual({ id: 'removed-queued', warn: true, text: copy.brief.removesQueued(['Add a timer']) })
    expect(r.lines).toContainEqual({ id: 'removed-risks', warn: true, text: copy.brief.removesRisks(['Slow imports']) })
    // The decision line keeps its behaviour: nothing to compare, so no rewrite line.
    expect(ids(r.lines)).not.toContain('rewrite')
  })
})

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
