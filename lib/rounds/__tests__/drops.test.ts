import { describe, expect, it } from 'vitest'
import { roundDrops } from '../drops'

describe('roundDrops', () => {
  it('reads the two lists', () => {
    expect(roundDrops({ risks_dropped: ['r'], queued_dropped: ['q'], risks_settled: ['s'] })).toEqual({ risks: ['r'], queued: ['q'], missing: [] })
  })
  it('a draft stored before risks_dropped existed reads its risks_settled as dropped', () => {
    expect(roundDrops({ queued_dropped: ['q'], risks_settled: ['s1', 's2'] })).toEqual({
      risks: ['s1', 's2'],
      queued: ['q'],
      missing: [],
    })
  })
  it('an empty risks_dropped leaves risks_settled alone', () => {
    const askedFor = { risks_dropped: [], risks_settled: ['s'] }
    expect(roundDrops(askedFor)).toEqual({ risks: [], queued: [], missing: [] })
  })
  it('no asked_for has empty lists', () => {
    expect(roundDrops(null)).toEqual({ risks: [], queued: [], missing: [] })
    expect(roundDrops(undefined)).toEqual({ risks: [], queued: [], missing: [] })
  })
  it('reads the folded note risks the brief leaves out; a draft without the key has none', () => {
    expect(roundDrops({ note_risks_missing: ['m'] })).toEqual({ risks: [], queued: [], missing: ['m'] })
    expect(roundDrops({ risks_dropped: [], queued_dropped: [] }).missing).toEqual([])
    expect(roundDrops(null)).toEqual({ risks: [], queued: [], missing: [] })
  })
})
