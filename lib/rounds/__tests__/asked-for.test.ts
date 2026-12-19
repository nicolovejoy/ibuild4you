import { describe, it, expect } from 'vitest'
import { deriveAskedFor, diffBriefs } from '../asked-for'
import { applyBriefPatch } from '@/lib/brief/patch'
import { copy } from '@/lib/copy'
import type { BriefContent, BriefNote } from '@/lib/types'

const live: BriefContent = {
  problem: 'Kids learn shapes',
  target_users: 'Grade 1',
  features: ['Drag shapes'],
  constraints: '',
  additional_context: '',
  decisions: [
    { topic: 'Levels', decision: 'Three levels' },
    { topic: 'Colours', decision: 'Pastel', locked: true },
  ],
  open_risks: ['Will the tablets cope?', { text: 'Who records the sounds?', owner: 'maker' }],
  queued: ['Add sound effects'],
  shipped: [{ date: '2026-11-20', items: ['Level one'] }],
}

// What an empty patch gives.
const nothing = deriveAskedFor(live, {})

const noteAdding = (id: string, added: string[]) =>
  ({ id, risks_added: added, risks_resolved: [] }) as unknown as BriefNote

describe('deriveAskedFor', () => {
  it('an empty patch gives fifteen empty lists', () => {
    expect(deriveAskedFor(live, {})).toEqual({
      new_decisions: [],
      revised_decisions: [],
      decisions_dropped: [],
      new_queued: [],
      queued_dropped: [],
      new_features: [],
      features_dropped: [],
      new_risks: [],
      risks_reassigned: [],
      risks_dropped: [],
      risks_settled: [],
      note_risks_missing: [],
      shipped_added: [],
      shipped_removed: [],
      fields_replaced: [],
    })
  })

  it('a patch that leaves a folded note risk out lists it; one that adds it does not', () => {
    const n1 = noteAdding('n1', ['Who tunes the sounds?'])
    expect(deriveAskedFor(live, {}, [], [n1], ['n1']).note_risks_missing).toEqual(['Who tunes the sounds?'])
    expect(
      deriveAskedFor(live, { open_risks: ['Who tunes the sounds?'] }, [], [n1], ['n1']).note_risks_missing
    ).toEqual([])
  })
  it('a rewrite that leaves a folded note risk out lists it', () => {
    const n1 = noteAdding('n1', ['Who tunes the sounds?', 'Will the tablets cope?'])
    expect(diffBriefs(live, { ...live }, [], [n1], ['n1']).note_risks_missing).toEqual(['Who tunes the sounds?'])
  })
  it('without notes nothing is listed', () => {
    expect(diffBriefs(live, { ...live, open_risks: [] }).note_risks_missing).toEqual([])
  })

  it('two live decisions on one topic and an empty patch revise nothing', () => {
    const twice: BriefContent = {
      ...live,
      decisions: [
        { topic: 'Levels', decision: 'Three levels' },
        { topic: 'Levels', decision: 'Each level has ten rounds' },
      ],
    }
    const asked = deriveAskedFor(twice, {})
    expect(asked.revised_decisions).toEqual([])
    expect(asked.new_decisions).toEqual([])
  })

  it('a patch that only adds a risk lists it as new', () => {
    const asked = deriveAskedFor(live, { open_risks: ['Is the font readable?'] })
    expect(asked).toEqual({ ...nothing, new_risks: ['Is the font readable?'] })
  })

  it('a patch that only changes a risk owner lists it as reassigned', () => {
    const asked = deriveAskedFor(live, {
      open_risks: [{ text: 'who records the sounds', owner: 'builder' }],
    })
    // The stored text, not the patch's spelling.
    expect(asked).toEqual({
      ...nothing,
      risks_reassigned: [copy.rounds.approval.reassigned('Who records the sounds?', 'builder')],
    })
    expect(asked.risks_reassigned[0]).toContain('builder')
  })

  it('a risk given its first owner is reassigned too', () => {
    const asked = deriveAskedFor(live, {
      open_risks: [{ text: 'Will the tablets cope?', owner: 'maker' }],
    })
    expect(asked.risks_reassigned).toEqual([
      copy.rounds.approval.reassigned('Will the tablets cope?', 'maker'),
    ])
  })

  it('a patch that only replaces constraints lists the field by its label', () => {
    const asked = deriveAskedFor(live, { constraints: 'Works offline' })
    expect(asked).toEqual({
      ...nothing,
      fields_replaced: [copy.rounds.approval.fieldLabels.constraints],
    })
    expect(asked.fields_replaced).toEqual(['Constraints'])
  })

  it('a decision on a new topic is new', () => {
    const asked = deriveAskedFor(live, { decisions: [{ topic: 'Sounds', decision: 'Soft pop on a match' }] })
    expect(asked.new_decisions).toEqual(['Sounds: Soft pop on a match'])
    expect(asked.revised_decisions).toEqual([])
  })

  it('a decision on a stored topic is revised, with the old and new text', () => {
    const asked = deriveAskedFor(live, { decisions: [{ topic: 'levels', decision: 'Five levels' }] })
    // The stored topic spelling, not the patch's.
    expect(asked.revised_decisions).toEqual([copy.rounds.approval.revised('Levels', 'Three levels', 'Five levels')])
    expect(asked.new_decisions).toEqual([])
  })

  it('the same text again is not a revision', () => {
    const asked = deriveAskedFor(live, { decisions: [{ topic: 'Levels', decision: 'three levels.' }] })
    expect(asked.revised_decisions).toEqual([])
  })

  it('a revision of a locked decision is not listed', () => {
    const asked = deriveAskedFor(live, { decisions: [{ topic: 'Colours', decision: 'Neon' }] })
    expect(asked.revised_decisions).toEqual([])
    expect(asked.new_decisions).toEqual([])
  })

  it('drops are listed by what they removed', () => {
    const asked = deriveAskedFor(live, {
      drop: {
        decisions: ['Levels'],
        features: ['drag shapes'],
        queued: ['Add sound effects'],
        open_risks: ['who records the sounds'],
      },
    })
    // Stored texts, not the patch's spelling.
    expect(asked.decisions_dropped).toEqual(['Levels'])
    expect(asked.features_dropped).toEqual(['Drag shapes'])
    expect(asked.queued_dropped).toEqual(['Add sound effects'])
    expect(asked.risks_dropped).toEqual(['Who records the sounds?'])
    expect(asked.risks_settled).toEqual([])
  })

  it('a drop of a locked decision is not listed', () => {
    const asked = deriveAskedFor(live, { drop: { decisions: ['Colours'] } })
    expect(asked.decisions_dropped).toEqual([])
  })

  it('new queued, features and shipped items', () => {
    const asked = deriveAskedFor(live, {
      queued: ['Add a timer', 'add sound effects'],
      features: ['Score board'],
      shipped: [{ date: '2026-12-01', items: ['Level two', 'Level one'] }],
    })
    expect(asked.new_queued).toEqual(['Add a timer'])
    expect(asked.new_features).toEqual(['Score board'])
    expect(asked.shipped_added).toEqual(['2026-12-01: Level two'])
  })

  it('a risk dropped and added again reworded is dropped once', () => {
    const asked = deriveAskedFor(live, {
      drop: { open_risks: ['Will the tablets cope?'] },
      open_risks: ['Do the old tablets cope?'],
    })
    expect(asked.risks_dropped).toEqual(['Will the tablets cope?'])
    expect(asked.risks_settled).toEqual([])
    expect(asked.new_risks).toEqual(['Do the old tablets cope?'])
  })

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
})

describe('diffBriefs', () => {
  const live: BriefContent = {
    problem: 'P', target_users: 'T', features: ['A', 'B'], constraints: '', additional_context: '',
    decisions: [{ topic: 'Levels', decision: 'Three levels' }],
    open_risks: [],
    shipped: [
      { date: '2026-10-01', items: ['Drag shapes', 'Old splash screen'] },
      { date: '2026-10-08', items: ['Sound on match'] },
    ],
  }
  it('lists an item gone from every batch, under its old date', () => {
    const next = { ...live, shipped: [{ date: '2026-10-08', items: ['Drag shapes', 'Sound on match'] }] }
    const d = diffBriefs(live, next)
    expect(d.shipped_removed).toEqual(['2026-10-01: Old splash screen'])
  })
  it('does not list an item that only moved to another date', () => {
    const next = { ...live, shipped: [{ date: '2026-10-08', items: ['Drag shapes', 'Old splash screen', 'Sound on match'] }] }
    const d = diffBriefs(live, next)
    expect(d.shipped_removed).toEqual([])
    expect(d.shipped_added).toEqual([])
  })
  it('gives the same lists as deriveAskedFor for a patched brief', () => {
    const patch = { features: ['C'], drop: { features: ['A'] } }
    expect(diffBriefs(live, applyBriefPatch(live, patch).content)).toEqual(deriveAskedFor(live, patch))
  })
  it('a patch never removes a shipped item', () => {
    expect(deriveAskedFor(live, { shipped: [{ date: '2026-10-09', items: ['New'] }] }).shipped_removed).toEqual([])
  })
})
