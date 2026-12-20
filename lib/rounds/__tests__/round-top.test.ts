import { describe, it, expect } from 'vitest'
import { copy } from '@/lib/copy'
import type { BriefPatchSummary } from '@/lib/types'
import {
  CHANGES_PREFIX,
  cutSentences,
  countEmailWords,
  lastQuestion,
  countsLine,
  removedLines,
  roundTop,
} from '../round-top'

const words = (n: number, w = 'w') => Array.from({ length: n }, (_, i) => `${w}${i + 1}`).join(' ')
const wordCount = (s: string) => s.replace(/…$/, '').split(' ').length

describe('cutSentences', () => {
  it('returns 30 words in three sentences unchanged', () => {
    const text = [`${words(10)}.`, `${words(10)}.`, `${words(10)}.`].join(' ')
    expect(cutSentences(text, 90)).toBe(text)
  })

  it('keeps exactly nine of ten 10-word sentences at 90', () => {
    const sentence = `${words(10)}.`
    const text = Array.from({ length: 10 }, () => sentence).join(' ')
    const out = cutSentences(text, 90)
    expect(out).toBe(Array.from({ length: 9 }, () => sentence).join(' '))
  })

  it('cuts one 100-word sentence to 90 words ending in an ellipsis', () => {
    const out = cutSentences(`${words(100)}.`, 90)
    expect(out.endsWith('…')).toBe(true)
    expect(wordCount(out)).toBe(90)
  })
})

describe('countEmailWords', () => {
  it('does not count dashes, middots or URLs', () => {
    expect(countEmailWords('- One two\n  https://x.y/z\n\n3 decisions · 2 risks')).toBe(6)
  })
})

describe('lastQuestion', () => {
  it('takes the last line when it is a question', () => {
    expect(lastQuestion('Hi Danny.\n\nShould ear training include 7ths?')).toBe(
      'Should ear training include 7ths?'
    )
  })

  it('gives null when the last sentence is not a question', () => {
    expect(lastQuestion('Hi. Is it fine? Thanks.')).toBeNull()
  })

  it('strips a leading dash', () => {
    expect(lastQuestion('Hi.\n- Which level first?')).toBe('Which level first?')
  })

  it('cuts a 40-word question to 25 words and an ellipsis', () => {
    const out = lastQuestion(`Hi.\n${words(39)} now?`)!
    expect(out.endsWith('…')).toBe(true)
    expect(wordCount(out)).toBe(25)
  })

  it('gives null for an empty welcome', () => {
    expect(lastQuestion('')).toBeNull()
  })
})

describe('countsLine', () => {
  it('reads dropped as removed', () => {
    expect(
      countsLine({
        preview_lines: [
          'Changes: 4 decisions revised, 2 added · 7 risks added, 6 dropped · 2 queued items added',
        ],
      })
    ).toBe('4 decisions revised, 2 added · 7 risks added, 6 removed · 2 queued items added')
  })

  it('says nothing changes for Changes: none', () => {
    expect(countsLine({ preview_lines: ['Changes: none. The notes still fold.'] })).toBe(
      copy.rounds.approval.nothingChanges
    )
  })

  it('gives null when the changes were not evaluated', () => {
    expect(
      countsLine({ preview_lines: ['Changes: not evaluated, because the brief moved.'] })
    ).toBeNull()
  })

  it('gives null with no Changes line or no preview_lines', () => {
    expect(countsLine({ preview_lines: ['Something else'] })).toBeNull()
    expect(countsLine({})).toBeNull()
  })

  it('gives the rewrite line for a rewrite', () => {
    const line = countsLine({
      rewrite: {
        size_before: 33488,
        size_after: 20801,
        counts: {
          decisions: { before: 95, after: 98 },
          features: { before: 33, after: 3 },
          open_risks: { before: 4, after: 4 },
          queued: { before: 17, after: 17 },
          shipped_items: { before: 125, after: 14 },
        },
        locks_restored: [],
      },
    })!
    expect(line).toContain('Rewritten: 33,488 characters before, 20,801 after · decisions 95 to 98')
    expect(line.endsWith('shipped items 125 to 14')).toBe(true)
  })

  it('matches the prefix copy.brief.patchPreview writes', () => {
    const summary: BriefPatchSummary = {
      fields_replaced: [],
      decisions_revised: 0,
      decisions_added: 1,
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
    expect(copy.brief.patchPreview(summary, false).startsWith(CHANGES_PREFIX)).toBe(true)
  })
})

describe('removedLines', () => {
  const longRisk = `R1 ${words(14)}`
  const askedFor = {
    risks_dropped: [longRisk, 'Short risk'],
    queued_dropped: ['Q1'],
    risks_settled: ['S'],
  }

  it('lists risks then queued, numbered from 1, with the curator reason on a match', () => {
    const lines = removedLines({
      asked_for: askedFor as never,
      removed_reasons: [{ text: 'Q1', reason: 'Built on 12/15.' }],
    })
    expect(lines.map((l) => l.n)).toEqual([1, 2, 3])
    expect(lines.map((l) => l.kind)).toEqual(['risk', 'risk', 'queued'])
    expect(lines[0].text).toBe(longRisk)
    expect(lines[0].line).toBe(`${longRisk.split(' ').slice(0, 12).join(' ')}…`)
    expect(lines[0].fromCurator).toBe(false)
    expect(lines[1].line).toBe('Short risk')
    expect(lines[2]).toMatchObject({ line: 'Q1: Built on 12/15.', fromCurator: true })
    expect(lines.some((l) => l.text === 'S')).toBe(false)
  })

  it('lists risks_settled of an old draft as risks', () => {
    const lines = removedLines({
      asked_for: { risks_settled: ['Old'] } as never,
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ n: 1, kind: 'risk', text: 'Old' })
  })

  it('ignores a malformed removed_reasons entry', () => {
    const lines = removedLines({
      asked_for: { risks_dropped: ['A'], queued_dropped: [] } as never,
      removed_reasons: [{ text: 'A' }, null, { text: 5, reason: 'x' }] as never,
    })
    expect(lines[0]).toMatchObject({ line: 'A', fromCurator: false })
  })

  it('does not throw on a removed_reasons that is not a list', () => {
    // A string is iterable and slips through; an object is not and would throw.
    for (const notAList of ['nope', { text: 'A', reason: 'x' }]) {
      const lines = removedLines({
        asked_for: { risks_dropped: [longRisk], queued_dropped: [] } as never,
        removed_reasons: notAList as never,
      })
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatchObject({
        line: `${longRisk.split(' ').slice(0, 12).join(' ')}…`,
        fromCurator: false,
      })
    }
  })

  it('lists the left-out note risks after the queued items, numbered on, never with a curator sentence', () => {
    const long = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen'
    const lines = removedLines({
      asked_for: {
        risks_dropped: ['R'],
        queued_dropped: ['Q'],
        note_risks_missing: [long, 'R'],
      } as never,
      removed_reasons: [{ text: 'R', reason: 'Closed by the build.' }],
    })
    expect(lines.map((l) => [l.n, l.kind])).toEqual([
      [1, 'risk'],
      [2, 'queued'],
      [3, 'missing'],
      [4, 'missing'],
    ])
    expect(lines[0]).toMatchObject({ line: 'R: Closed by the build.', fromCurator: true })
    expect(lines[2]).toMatchObject({
      text: long,
      line: 'one two three four five six seven eight nine ten eleven twelve…',
      fromCurator: false,
    })
    expect(lines[3]).toMatchObject({ text: 'R', line: 'R', fromCurator: false })
  })

  it('a draft without note_risks_missing lists none', () => {
    expect(
      removedLines({ asked_for: { risks_dropped: ['R'], queued_dropped: [] } as never }).map(
        (l) => l.kind
      )
    ).toEqual(['risk'])
  })

  it('cuts a reason over 15 words again', () => {
    const lines = removedLines({
      asked_for: { risks_dropped: ['A'], queued_dropped: [] } as never,
      removed_reasons: [{ text: 'A', reason: words(20) }],
    })
    expect(lines[0].line).toBe(`A: ${words(15)}…`)
    expect(lines[0].fromCurator).toBe(true)
  })

  it('names the item in its first six words before the curator reason', () => {
    const lines = removedLines({
      asked_for: { risks_dropped: [longRisk], queued_dropped: [] } as never,
      removed_reasons: [{ text: longRisk, reason: 'Reworded with the build status.' }],
    })
    expect(lines[0].line).toBe(
      `${longRisk.split(' ').slice(0, 6).join(' ')}…: Reworded with the build status.`
    )
  })
})

describe('roundTop', () => {
  const whole = () => ({
    payload: JSON.stringify({ welcome_message: 'Hi Danny.\n\nWhich level first?' }),
    preview_lines: ['Changes: 1 decision added'],
    asked_for: { risks_dropped: ['R'], queued_dropped: [] } as never,
    curator_notes: {
      summary_for_builder: '  Round summary.  ',
      concerns: ['First concern.', 'Second.'],
    },
    next_step: { kind: 'start' as const, conversation_number: 3 },
  })

  it('builds every part from a whole draft', () => {
    const top = roundTop(whole())
    expect(top.summary).toBe('Round summary.')
    expect(top.counts).toBe('1 decision added')
    expect(top.removed).toHaveLength(1)
    expect(top.concernCount).toBe(2)
    expect(top.firstConcern).toBe('First concern.')
    expect(top.firstQuestion).toBe('Which level first?')
  })

  it('has no first question on a reminder round', () => {
    expect(
      roundTop({ ...whole(), next_step: { kind: 'remind', conversation_number: 3 } }).firstQuestion
    ).toBeNull()
  })

  it('gives a null summary for a blank one', () => {
    const d = whole()
    d.curator_notes = { summary_for_builder: '   ', concerns: [] }
    const top = roundTop(d)
    expect(top.summary).toBeNull()
    expect(top.concernCount).toBe(0)
    expect(top.firstConcern).toBeNull()
  })

  it('cuts a 40-word first concern to 25 words', () => {
    const d = whole()
    d.curator_notes = { summary_for_builder: 's', concerns: [words(40)] }
    expect(wordCount(roundTop(d).firstConcern!)).toBe(25)
  })

  it('survives a payload that is not JSON', () => {
    const top = roundTop({ ...whole(), payload: 'not json' })
    expect(top.firstQuestion).toBeNull()
  })

  it('gives empty fields for an empty draft', () => {
    expect(roundTop({})).toEqual({
      summary: null,
      counts: null,
      removed: [],
      concernCount: 0,
      firstConcern: null,
      firstQuestion: null,
    })
  })
})
