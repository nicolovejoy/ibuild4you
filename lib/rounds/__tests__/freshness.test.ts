import { describe, it, expect } from 'vitest'
import { draftFreshness } from '../freshness'
import type { RoundDraft } from '../types'

const now = new Date('2026-12-03T12:00:00Z')
const day = 24 * 60 * 60 * 1000

function draft(createdAgoMs = day): Pick<RoundDraft, 'stamp' | 'basis' | 'created_at'> {
  return {
    stamp: { brief_version: 4, note_ids: ['n1', 'n2'], report_ids: [] },
    basis: { payload_pasted_at: '2026-12-01T00:00:00Z', maker_answered_at: null },
    created_at: new Date(now.getTime() - createdAgoMs).toISOString(),
  }
}

const live = {
  briefVersion: 4,
  unfoldedNoteIds: ['n1', 'n2'],
  payloadPastedAt: '2026-12-01T00:00:00Z',
}

describe('draftFreshness', () => {
  it('is fresh when nothing moved and the draft is a day old', () => {
    expect(draftFreshness(draft(), live, now)).toBe('fresh')
  })

  it('is stale when the brief moved on', () => {
    expect(draftFreshness(draft(), { ...live, briefVersion: 5 }, now)).toBe('stale')
  })

  it('is stale when an unfolded note is not in the stamp', () => {
    expect(draftFreshness(draft(), { ...live, unfoldedNoteIds: ['n1', 'n2', 'n3'] }, now)).toBe(
      'stale'
    )
  })

  it('stays fresh when a stamped note has since been folded in', () => {
    expect(draftFreshness(draft(), { ...live, unfoldedNoteIds: ['n1'] }, now)).toBe('fresh')
  })

  it('is stale when a paste happened after the draft', () => {
    expect(draftFreshness(draft(), { ...live, payloadPastedAt: '2026-12-02T00:00:00Z' }, now)).toBe(
      'stale'
    )
  })

  it('is stale when the first paste happened after a draft made with none', () => {
    const d = draft()
    d.basis.payload_pasted_at = null
    expect(draftFreshness(d, live, now)).toBe('stale')
  })

  it('is expired at exactly seven days, even when also stale', () => {
    expect(draftFreshness(draft(7 * day), live, now)).toBe('expired')
    expect(draftFreshness(draft(7 * day), { ...live, briefVersion: 9 }, now)).toBe('expired')
  })

  it('is not expired just under seven days', () => {
    expect(draftFreshness(draft(7 * day - 1), live, now)).toBe('fresh')
  })
})
