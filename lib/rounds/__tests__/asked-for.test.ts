import { describe, it, expect } from 'vitest'
import { deriveAskedFor } from '../asked-for'
import { copy } from '@/lib/copy'
import type { BriefContent } from '@/lib/types'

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

describe('deriveAskedFor', () => {
  it('an empty patch gives nine empty lists', () => {
    expect(deriveAskedFor(live, {})).toEqual({
      new_decisions: [],
      revised_decisions: [],
      decisions_dropped: [],
      new_queued: [],
      queued_dropped: [],
      new_features: [],
      features_dropped: [],
      risks_settled: [],
      shipped_added: [],
    })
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
    expect(asked.risks_settled).toEqual(['Who records the sounds?'])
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

  it('a risk dropped and added again reworded is settled once', () => {
    const asked = deriveAskedFor(live, {
      drop: { open_risks: ['Will the tablets cope?'] },
      open_risks: ['Do the old tablets cope?'],
    })
    expect(asked.risks_settled).toEqual(['Will the tablets cope?'])
  })
})
