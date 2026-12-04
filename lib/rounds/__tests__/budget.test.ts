import { describe, it, expect } from 'vitest'
import {
  ROUND_DAILY_CALL_CAP,
  RUNNING_LOCK_MS,
  callsToday,
  failedInputKey,
  pacificDay,
} from '../budget'

describe('constants', () => {
  it('has the agreed values', () => {
    expect(ROUND_DAILY_CALL_CAP).toBe(3)
    expect(RUNNING_LOCK_MS).toBe(5 * 60 * 1000)
  })
})

describe('pacificDay', () => {
  it('is still the previous day before 08:00 UTC in winter', () => {
    expect(pacificDay(new Date('2026-12-04T07:30:00Z'))).toBe('2026-12-03')
  })

  it('rolls over at midnight Pacific', () => {
    expect(pacificDay(new Date('2026-12-04T08:30:00Z'))).toBe('2026-12-04')
  })
})

describe('callsToday', () => {
  const now = new Date('2026-12-03T20:00:00Z')

  it('is 0 when the stored day is not today', () => {
    expect(callsToday({ round_draft_calls_today: { day: '2026-12-02', count: 3 } }, now)).toBe(0)
  })

  it('is the stored count on the same Pacific day', () => {
    expect(callsToday({ round_draft_calls_today: { day: '2026-12-03', count: 3 } }, now)).toBe(3)
  })

  it('is 0 when nothing is stored', () => {
    expect(callsToday({}, now)).toBe(0)
    expect(callsToday({ round_draft_calls_today: null }, now)).toBe(0)
  })
})

describe('failedInputKey', () => {
  const base = {
    briefVersion: 4,
    noteIds: ['n1', 'n2'],
    reportIds: ['r1'],
    makerAnsweredAt: '2026-12-02T10:00:00Z',
    payloadPastedAt: null,
  }

  it('is a sha256 hex string', () => {
    expect(failedInputKey(base)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is the same for ids in a different order', () => {
    expect(failedInputKey({ ...base, noteIds: ['n2', 'n1'] })).toBe(failedInputKey(base))
  })

  it('differs when the maker answered at another time', () => {
    expect(failedInputKey({ ...base, makerAnsweredAt: '2026-12-03T10:00:00Z' })).not.toBe(
      failedInputKey(base)
    )
  })

  it('differs when the brief version, reports or paste time differ', () => {
    const key = failedInputKey(base)
    expect(failedInputKey({ ...base, briefVersion: 5 })).not.toBe(key)
    expect(failedInputKey({ ...base, reportIds: [] })).not.toBe(key)
    expect(failedInputKey({ ...base, payloadPastedAt: '2026-12-01T00:00:00Z' })).not.toBe(key)
  })
})
