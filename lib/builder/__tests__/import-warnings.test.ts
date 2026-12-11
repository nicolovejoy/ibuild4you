import { describe, it, expect } from 'vitest'
import { splitImportWarnings } from '../import-warnings'
import type { PasteWarnings } from '@/lib/brief/paste-preview'
import { BRIEF_CHAR_BUDGET, BRIEF_WARN_CHARS } from '@/lib/agent/brief-size'
import { copy } from '@/lib/copy'

const shown = (kinds: PasteWarnings['kinds'], lockTopics: string[] = []): PasteWarnings => ({
  kinds,
  lockTopics,
})

const NEAR_CHARS = BRIEF_WARN_CHARS + 1
const OVER_CHARS = BRIEF_CHAR_BUDGET + 1

describe('splitImportWarnings', () => {
  it('no warnings: all three lists are empty', () => {
    const r = splitImportWarnings({
      shown: shown([]),
      ignored: [],
      unstamped: false,
      saved: { size_chars: 100 },
    })
    expect(r).toEqual({ all: [], predicted: [], unpredicted: [] })
  })

  it('no preview: every warning is unpredicted', () => {
    const r = splitImportWarnings({
      shown: null,
      ignored: ['Ignored field x.'],
      unstamped: true,
      saved: { size_chars: NEAR_CHARS, size_warning: 'Brief is large.', locks_kept: ['A'] },
    })
    expect(r.all).toHaveLength(4)
    expect(r.unpredicted).toEqual(r.all)
    expect(r.predicted).toEqual([])
  })

  it("all is in the import's order: ignored, locks, unstamped, size", () => {
    const r = splitImportWarnings({
      shown: null,
      ignored: ['Ignored field x.'],
      unstamped: true,
      saved: { size_chars: NEAR_CHARS, size_warning: 'Brief is large.', locks_kept: ['A'] },
    })
    expect(r.all).toEqual([
      'Ignored field x.',
      copy.brief.patchLocksKept(['A']),
      copy.brief.pasteNotFromPrep,
      'Brief is large.',
    ])
  })

  it('unstamped shown: predicted, with the past-tense text', () => {
    const r = splitImportWarnings({
      shown: shown(['unstamped']),
      ignored: [],
      unstamped: true,
      saved: undefined,
    })
    expect(r.predicted).toEqual([copy.brief.pasteNotFromPrep])
    expect(r.unpredicted).toEqual([])
  })

  it('ignored fields: predicted when shown, unpredicted when the preview left them out', () => {
    const args = { ignored: ['Ignored field x.'], unstamped: false, saved: undefined }
    expect(splitImportWarnings({ ...args, shown: shown(['ignored-fields']) })).toMatchObject({
      predicted: ['Ignored field x.'],
      unpredicted: [],
    })
    expect(splitImportWarnings({ ...args, shown: shown([]) })).toMatchObject({
      predicted: [],
      unpredicted: ['Ignored field x.'],
    })
  })

  it('locks: predicted when every kept topic was named, unpredicted when one was not', () => {
    const base = { ignored: [], unstamped: false }
    const text = (t: string[]) => copy.brief.patchLocksKept(t)
    const a = splitImportWarnings({
      ...base,
      shown: shown(['locks'], ['A']),
      saved: { locks_kept: ['A'] },
    })
    expect(a.predicted).toEqual([text(['A'])])
    expect(a.unpredicted).toEqual([])
    const b = splitImportWarnings({
      ...base,
      shown: shown(['locks'], ['A']),
      saved: { locks_kept: ['A', 'B'] },
    })
    expect(b.predicted).toEqual([])
    expect(b.unpredicted).toEqual([text(['A', 'B'])])
  })

  it("size by level: near shown, saved near is predicted, with the server's text", () => {
    const r = splitImportWarnings({
      shown: shown(['size-near']),
      ignored: [],
      unstamped: false,
      saved: { size_chars: NEAR_CHARS, size_warning: 'Server near text.' },
    })
    expect(r.predicted).toEqual(['Server near text.'])
    expect(r.unpredicted).toEqual([])
  })

  it('size by level: near shown, saved over is unpredicted', () => {
    const r = splitImportWarnings({
      shown: shown(['size-near']),
      ignored: [],
      unstamped: false,
      saved: { size_chars: OVER_CHARS, size_warning: 'Server over text.' },
    })
    expect(r.predicted).toEqual([])
    expect(r.unpredicted).toEqual(['Server over text.'])
  })

  it('size by level: over shown, saved near is predicted', () => {
    const r = splitImportWarnings({
      shown: shown(['size-over']),
      ignored: [],
      unstamped: false,
      saved: { size_chars: NEAR_CHARS, size_warning: 'Server near text.' },
    })
    expect(r.predicted).toEqual(['Server near text.'])
    expect(r.unpredicted).toEqual([])
  })

  it('size by level: none shown, saved near is unpredicted', () => {
    const r = splitImportWarnings({
      shown: shown([]),
      ignored: [],
      unstamped: false,
      saved: { size_chars: NEAR_CHARS, size_warning: 'Server near text.' },
    })
    expect(r.predicted).toEqual([])
    expect(r.unpredicted).toEqual(['Server near text.'])
  })

  it('size warning on a brief the server measures at level none is unpredicted', () => {
    const r = splitImportWarnings({
      shown: shown(['size-near']),
      ignored: [],
      unstamped: false,
      saved: { size_chars: 100, size_warning: 'Server text.' },
    })
    expect(r.predicted).toEqual([])
    expect(r.unpredicted).toEqual(['Server text.'])
  })

  it('unstamped not shown: unpredicted', () => {
    const r = splitImportWarnings({
      shown: shown([]),
      ignored: [],
      unstamped: true,
      saved: undefined,
    })
    expect(r.predicted).toEqual([])
    expect(r.unpredicted).toEqual([copy.brief.pasteNotFromPrep])
  })

  it('locks kept, none named by the preview: unpredicted', () => {
    const r = splitImportWarnings({
      shown: shown([], []),
      ignored: [],
      unstamped: false,
      saved: { locks_kept: ['A'] },
    })
    expect(r.predicted).toEqual([])
    expect(r.unpredicted).toEqual([copy.brief.patchLocksKept(['A'])])
  })

  it('size with no size_chars in the answer is unpredicted', () => {
    const r = splitImportWarnings({
      shown: shown(['size-over']),
      ignored: [],
      unstamped: false,
      saved: { size_warning: 'Server text.' },
    })
    expect(r.predicted).toEqual([])
    expect(r.unpredicted).toEqual(['Server text.'])
  })

  it('the texts never depend on the size number shown before the press', () => {
    const args = {
      ignored: [],
      unstamped: false,
      saved: { size_chars: NEAR_CHARS, size_warning: 'Server near text.' },
    }
    // The preview's own number is not part of PasteWarnings; extra fields must not leak in.
    const a = splitImportWarnings({
      ...args,
      shown: { ...shown(['size-near']), sizeChars: 16100 } as PasteWarnings,
    })
    const b = splitImportWarnings({
      ...args,
      shown: { ...shown(['size-near']), sizeChars: 19900 } as PasteWarnings,
    })
    expect(a).toEqual(b)
    expect(a.all).toEqual(['Server near text.'])
  })
})
