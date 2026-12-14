import { describe, expect, it } from 'vitest'
import { DROP_LIST_CAP, capList, roundDrops } from '../drops'

const more = (n: number) => `and ${n} more`
describe('capList', () => {
  it('leaves a list at the cap alone', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `q${i}`)
    expect(capList(ten, DROP_LIST_CAP, more)).toEqual(ten)
  })
  it('cuts past the cap and says how many more', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `q${i}`)
    expect(capList(twelve, DROP_LIST_CAP, more)).toEqual([...twelve.slice(0, 10), 'and 2 more'])
  })
})
describe('roundDrops', () => {
  it('reads the two lists', () => {
    expect(roundDrops({ risks_dropped: ['r'], queued_dropped: ['q'], risks_settled: ['s'] })).toEqual({ risks: ['r'], queued: ['q'] })
  })
  it('a draft stored before risks_dropped existed reads its risks_settled as dropped', () => {
    expect(roundDrops({ queued_dropped: ['q'], risks_settled: ['s1', 's2'] })).toEqual({
      risks: ['s1', 's2'],
      queued: ['q'],
    })
  })
  it('an empty risks_dropped leaves risks_settled alone', () => {
    const askedFor = { risks_dropped: [], risks_settled: ['s'] }
    expect(roundDrops(askedFor)).toEqual({ risks: [], queued: [] })
  })
  it('no asked_for has empty lists', () => {
    expect(roundDrops(null)).toEqual({ risks: [], queued: [] })
    expect(roundDrops(undefined)).toEqual({ risks: [], queued: [] })
  })
})
