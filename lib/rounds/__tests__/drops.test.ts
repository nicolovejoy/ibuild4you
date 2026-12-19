import { describe, expect, it } from 'vitest'
import { roundDrops } from '../drops'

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
