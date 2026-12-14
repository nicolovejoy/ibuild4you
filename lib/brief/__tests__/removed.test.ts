import { describe, expect, it } from 'vitest'
import { removedFromBrief, settledRiskTexts } from '../removed'
import type { BriefContent, BriefNote } from '@/lib/types'

const live: BriefContent = {
  problem: 'p',
  target_users: 't',
  features: ['f1'],
  constraints: '',
  additional_context: '',
  decisions: [
    { topic: 'Hosting', decision: 'Vercel' },
    { topic: 'Billing', decision: 'Stripe' },
  ],
  open_risks: ['Slow imports?', { text: 'Who picks the colours', owner: 'builder' }],
  queued: ['Add a timer', 'Bigger letters'],
  shipped: [{ date: '2026-11-01', items: ['Level one'] }],
}
const note = (id: string, resolved: BriefNote['risks_resolved']): BriefNote =>
  ({
    id,
    session_id: null,
    created_at: '',
    folded_at: null,
    text: '',
    decisions: [],
    risks_added: [],
    risks_resolved: resolved,
    lock_reversals: [],
  }) as BriefNote

describe('removedFromBrief', () => {
  it('nothing is removed from an unchanged brief, or when there is no live brief', () => {
    const none = { decisions: [], queued: [], open_risks: [], risks_settled: [] }
    expect(removedFromBrief(live, live)).toEqual(none)
    expect(removedFromBrief(null, live)).toEqual(none)
  })
  it('names a queued item and a risk left out, by their stored text', () => {
    const next = { ...live, queued: ['Add a timer'], open_risks: ['Slow imports?'] }
    const r = removedFromBrief(live, next)
    expect(r.queued).toEqual(['Bigger letters'])
    expect(r.open_risks).toEqual(['Who picks the colours'])
    expect(r.risks_settled).toEqual([])
  })
  it('a queued item that moved to shipped is not removed', () => {
    const next = {
      ...live,
      queued: ['Add a timer'],
      shipped: [{ date: '2026-12-01', items: ['bigger letters.'] }],
    }
    expect(removedFromBrief(live, next).queued).toEqual([])
  })
  it('a risk a folded note settles is settled, not removed', () => {
    const next = { ...live, open_risks: [] }
    const r = removedFromBrief(live, next, ['slow imports'])
    expect(r.risks_settled).toEqual(['Slow imports?'])
    expect(r.open_risks).toEqual(['Who picks the colours'])
  })
  it('case, punctuation and an owner change are not a removal; a rewording is', () => {
    const next = {
      ...live,
      queued: ['add a timer!', 'Larger letters'],
      open_risks: [{ text: 'slow imports', owner: 'maker' as const }, 'Who picks the colours'],
    }
    const r = removedFromBrief(live, next)
    expect(r.queued).toEqual(['Bigger letters'])
    expect(r.open_risks).toEqual([])
  })
  it('wrong-typed lists in the next brief read as empty, so everything live is named', () => {
    const next = {
      ...live,
      queued: 'x',
      open_risks: { a: 1 },
      shipped: 7,
    } as unknown as BriefContent
    const r = removedFromBrief(live, next)
    expect(r.queued).toEqual(['Add a timer', 'Bigger letters'])
    expect(r.open_risks).toEqual(['Slow imports?', 'Who picks the colours'])
  })
  it('decisions are what removedDecisionTopics gives', () => {
    expect(
      removedFromBrief(live, { ...live, decisions: [{ topic: 'hosting', decision: 'x' }] })
        .decisions
    ).toEqual(['Billing'])
  })
})

describe('removedFromBrief with malformed decision entries', () => {
  // The next brief may be pasted or model-written JSON: an entry that is not an
  // object with a string topic must not throw, and matches no live decision.
  it.each([
    ['a null entry', [null]],
    ['an entry with no topic', [{ decision: 'x' }]],
  ])('%s: no throw, and the live decisions it does not match are named', (_name, decisions) => {
    const next = { ...live, decisions } as unknown as BriefContent
    expect(removedFromBrief(live, next).decisions).toEqual(['Hosting', 'Billing'])
  })
  it('a good entry beside a malformed one still counts as kept', () => {
    const next = { ...live, decisions: [null, { topic: 'hosting', decision: 'x' }] } as unknown as BriefContent
    expect(removedFromBrief(live, next).decisions).toEqual(['Billing'])
  })
})

describe('settledRiskTexts', () => {
  const notes = [
    note('n1', [{ text: 'Slow imports?', resolution: 'Fine' }]),
    note('n2', ['Who picks the colours']),
  ]
  it('reads only the notes the stamp folds', () => {
    expect(settledRiskTexts(notes, ['n1'])).toEqual(['Slow imports?'])
    expect(settledRiskTexts(notes, ['n1', 'n2'])).toEqual([
      'Slow imports?',
      'Who picks the colours',
    ])
  })
  // A stored note is read as written; a malformed risks_resolved must not
  // throw, and its bad entries settle nothing.
  it.each([
    ['a null entry', [null]],
    ['an entry with no text', [{ resolution: 'x' }]],
    ['a string, not a list', 'Slow imports?'],
  ])(
    'a note whose risks_resolved has %s: no throw, nothing settled from it',
    (_name, risks_resolved) => {
      const bad = { ...note('n3', []), risks_resolved } as unknown as BriefNote
      expect(settledRiskTexts([bad, ...notes], ['n3', 'n2'])).toEqual(['Who picks the colours'])
    }
  )
  it('no notes or no stamp settles nothing', () => {
    expect(settledRiskTexts(undefined, ['n1'])).toEqual([])
    expect(settledRiskTexts(notes, undefined)).toEqual([])
  })
})
