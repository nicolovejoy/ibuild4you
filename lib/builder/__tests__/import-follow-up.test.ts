import { describe, it, expect } from 'vitest'
import { importFollowUp, followUpMatchesImport } from '../import-follow-up'

const base = { loaded: true, requesterEmail: 'sam@example.com', requesterFirstName: 'Sam' }

describe('importFollowUp', () => {
  it('starts the next conversation when the round is done', () => {
    expect(
      importFollowUp({ ...base, dispatch: { kind: 'start', sessionNumber: 4, makerNames: 'Sam + Mae', canSend: true } })
    ).toEqual({ kind: 'start', sessionNumber: 4, names: 'Sam + Mae' })
  })

  it('reminds the requester when the open conversation is unanswered', () => {
    expect(
      importFollowUp({ ...base, dispatch: { kind: 'nudge', sessionNumber: 3, makerNames: 'Sam + Mae' } })
    ).toEqual({ kind: 'remind', sessionNumber: 3, names: 'Sam' })
  })

  it('offers nothing with no maker, no requester to remind, or while loading', () => {
    expect(importFollowUp({ ...base, dispatch: { kind: 'invite' } }).kind).toBe('none')
    expect(
      importFollowUp({ ...base, dispatch: { kind: 'start', sessionNumber: 1, makerNames: 'the maker', canSend: false } }).kind
    ).toBe('none')
    expect(
      importFollowUp({ ...base, requesterEmail: null, dispatch: { kind: 'nudge', sessionNumber: 3, makerNames: 'Mae' } }).kind
    ).toBe('none')
    expect(
      importFollowUp({ ...base, loaded: false, dispatch: { kind: 'start', sessionNumber: 4, makerNames: 'Sam', canSend: true } }).kind
    ).toBe('none')
  })
})

describe('followUpMatchesImport', () => {
  const start = { kind: 'start', sessionNumber: 4, names: 'Sam' } as const
  const remind = { kind: 'remind', sessionNumber: 3, names: 'Sam' } as const

  it('runs a start only when the server did not apply the import to an open conversation', () => {
    expect(followUpMatchesImport(start, 'maker_replied')).toBe(true)
    expect(followUpMatchesImport(start, 'no_session')).toBe(true)
    expect(followUpMatchesImport(start, 'applied')).toBe(false)
    expect(followUpMatchesImport(start, null)).toBe(false)
  })

  it('runs a reminder only when the server applied the import to the open conversation', () => {
    expect(followUpMatchesImport(remind, 'applied')).toBe(true)
    expect(followUpMatchesImport(remind, 'maker_replied')).toBe(false)
    expect(followUpMatchesImport(remind, undefined)).toBe(false)
  })

  it('never runs for a plain import', () => {
    expect(followUpMatchesImport({ kind: 'none' }, 'applied')).toBe(false)
  })
})
