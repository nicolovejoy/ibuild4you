import { describe, expect, it } from 'vitest'
import { noteRisksMissing, removedFromBrief, settledRiskTexts } from '../removed'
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
  it('a queued item that shipped without its end status note is not removed', () => {
    const withNote = { ...live, queued: ['Sideways fit (merged 12/14, not live)', 'Add a timer'] }
    const next = {
      ...withNote,
      queued: ['Add a timer'],
      shipped: [{ date: '2026-12-01', items: ['Sideways fit'] }],
    }
    expect(removedFromBrief(withNote, next).queued).toEqual([])
  })
  it('brackets in the middle of a queued item are not a status note', () => {
    const withNote = { ...live, queued: ['Game (setting first) for ears'] }
    const next = { ...withNote, queued: [], shipped: [{ date: '2026-12-01', items: ['Game for ears'] }] }
    expect(removedFromBrief(withNote, next).queued).toEqual(['Game (setting first) for ears'])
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
    const next = {
      ...live,
      decisions: [null, { topic: 'hosting', decision: 'x' }],
    } as unknown as BriefContent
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

const noteWith = (
  id: string,
  added: unknown,
  resolved: BriefNote['risks_resolved'] = []
): BriefNote => ({ ...note(id, resolved), risks_added: added as BriefNote['risks_added'] })

describe('noteRisksMissing', () => {
  const next = (open_risks: unknown): BriefContent => ({
    ...live,
    open_risks: open_risks as BriefContent['open_risks'],
  })

  it('a note risk the brief holds by key is not missing; an owner and punctuation do not matter', () => {
    const n1 = noteWith('n1', ['Who records the sounds?'])
    expect(
      noteRisksMissing(next([{ text: 'who records the sounds', owner: 'maker' }]), [n1], ['n1'])
    ).toEqual([])
  })
  it('a note risk the brief does not hold is named as the note stores it', () => {
    const n1 = noteWith('n1', [
      { text: '  Rest of the colour question ', owner: 'builder' },
      'Kept one',
    ])
    expect(noteRisksMissing(next(['Kept one']), [n1], ['n1'])).toEqual([
      'Rest of the colour question',
    ])
  })
  it('a reworded risk is missing', () => {
    const n1 = noteWith('n1', ['Bigger letters at Small'])
    expect(noteRisksMissing(next(['Larger letters at Small']), [n1], ['n1'])).toEqual([
      'Bigger letters at Small',
    ])
  })
  it('a note risk a folded note settles is not missing, whichever note settles it', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    const n2 = noteWith('n2', [], [{ text: 'tablet speed', resolution: 'Fine' }])
    expect(noteRisksMissing(next([]), [n1, n2], ['n1', 'n2'])).toEqual([])
    const self = noteWith('n3', ['Tablet speed?'], ['Tablet speed?'])
    expect(noteRisksMissing(next([]), [self], ['n3'])).toEqual([])
  })
  it('a settling note outside the stamp settles nothing', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    const n2 = noteWith('n2', [], ['Tablet speed?'])
    expect(noteRisksMissing(next([]), [n1, n2], ['n1'])).toEqual(['Tablet speed?'])
  })
  it('a note that is not folded adds nothing', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    expect(noteRisksMissing(next([]), [n1], ['other'])).toEqual([])
  })
  it('an empty key compares by the exact text', () => {
    const n1 = noteWith('n1', ['???'])
    expect(noteRisksMissing(next(['???']), [n1], ['n1'])).toEqual([])
    expect(noteRisksMissing(next(['!!!']), [n1], ['n1'])).toEqual(['???'])
  })
  it('a malformed entry, a risks_added that is not a list, and a null note are skipped', () => {
    const bad = noteWith('n1', [42, { text: '' }, { foo: 1 }, null, 'Real one'])
    const notList = noteWith('n2', 'not a list')
    const notes = [bad, notList, null as unknown as BriefNote]
    expect(noteRisksMissing(next([]), notes, ['n1', 'n2'])).toEqual(['Real one'])
  })
  it('a risk on two notes is named once, in note order', () => {
    const n1 = noteWith('n1', ['Second?', 'First?'])
    const n2 = noteWith('n2', ['second', 'Third?'])
    expect(noteRisksMissing(next([]), [n1, n2], ['n1', 'n2'])).toEqual([
      'Second?',
      'First?',
      'Third?',
    ])
  })
  it('no notes, no stamp, or a wrong-typed open_risks', () => {
    const n1 = noteWith('n1', ['Tablet speed?'])
    expect(noteRisksMissing(next([]), undefined, ['n1'])).toEqual([])
    expect(noteRisksMissing(next([]), [n1], undefined)).toEqual([])
    expect(noteRisksMissing(next({ a: 1 }), [n1], ['n1'])).toEqual(['Tablet speed?'])
  })
})
