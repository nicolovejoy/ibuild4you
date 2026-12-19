import { describe, expect, it } from 'vitest'
import { removedReasons } from '../removed-reasons'

const listed = ['Will the tablets cope?', 'Add sound effects']

describe('removedReasons', () => {
  it('matches by key and stores the app text, in the order the app lists', () => {
    const raw = [
      { text: 'add sound effects', reason: 'Built on 12/15.' },
      { text: 'Will the tablets cope', reason: 'Reworded as the speed risk.' },
    ]
    expect(removedReasons(raw, listed)).toEqual([
      { text: 'Will the tablets cope?', reason: 'Reworded as the speed risk.' },
      { text: 'Add sound effects', reason: 'Built on 12/15.' },
    ])
  })
  it('ignores a sentence for an item the app does not list', () => {
    expect(removedReasons([{ text: 'Something else', reason: 'Gone.' }], listed)).toEqual([])
  })
  it('leaves an item with no sentence out', () => {
    expect(removedReasons([{ text: 'Add sound effects', reason: 'Built.' }], listed)).toEqual([
      { text: 'Add sound effects', reason: 'Built.' },
    ])
  })
  it('makes a reason one line and cuts it at 15 words', () => {
    const long = Array.from({ length: 20 }, (_, i) => `w${i + 1}`).join(' ')
    const [r] = removedReasons([{ text: 'Add sound effects', reason: `  Built\n\non 12/15 ${long}` }], listed)
    expect(r.reason).toBe('Built on 12/15 w1 w2 w3 w4 w5 w6 w7 w8 w9 w10 w11 w12…')
    expect(r.reason).not.toContain('\n')
  })
  it('keeps markup as text: escaping is the renderer’s job', () => {
    const [r] = removedReasons([{ text: 'Add sound effects', reason: '<b>Built</b>' }], listed)
    expect(r.reason).toBe('<b>Built</b>')
  })
  it('the first sentence for an item wins', () => {
    const raw = [
      { text: 'Add sound effects', reason: 'First.' },
      { text: 'ADD SOUND EFFECTS!', reason: 'Second.' },
    ]
    expect(removedReasons(raw, listed)).toEqual([{ text: 'Add sound effects', reason: 'First.' }])
  })
  it('an empty key compares by exact text', () => {
    expect(removedReasons([{ text: '???', reason: 'x' }], ['!!!'])).toEqual([])
    expect(removedReasons([{ text: '???', reason: 'x' }], ['???'])).toEqual([{ text: '???', reason: 'x' }])
  })
  it('skips malformed input and never throws', () => {
    expect(removedReasons('nope', listed)).toEqual([])
    expect(removedReasons(null, listed)).toEqual([])
    const raw = [null, 42, { text: 'Add sound effects' }, { text: 7, reason: 'x' }, { text: 'Add sound effects', reason: '   ' }]
    expect(removedReasons(raw, listed)).toEqual([])
  })
})
