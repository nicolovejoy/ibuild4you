import { describe, it, expect } from 'vitest'
import {
  activeRowHoldingAddress,
  planAlsoSignsInAs,
  rowAddresses,
  rowMatchesAddress,
  type AliasMemberRow,
} from '../sign-in-address'

const NOW = '2026-11-29T00:00:00.000Z'

function rows(...members: Array<Partial<AliasMemberRow> & { id: string }>): AliasMemberRow[] {
  return members.map((m) => ({ email: `${m.id}@x.com`, role: 'maker', removed_at: null, ...m }))
}

function plan(
  members: AliasMemberRow[],
  memberId: string,
  address: string | null,
  claimedByOldAlias?: boolean
) {
  return planAlsoSignsInAs({ members, memberId, address, now: NOW, claimedByOldAlias })
}

describe('rowMatchesAddress', () => {
  const row = { email: 'Bill@AOL.com', also_signs_in_as: 'bill@gmail.com' }
  it('matches the email, normalized', () => {
    expect(rowMatchesAddress(row, ' BILL@aol.com ')).toBe(true)
  })
  it('matches the alias, normalized', () => {
    expect(rowMatchesAddress(row, 'Bill@Gmail.com')).toBe(true)
  })
  it('is false for another address', () => {
    expect(rowMatchesAddress(row, 'other@gmail.com')).toBe(false)
  })
  it('is false for an empty address, even when the alias is missing', () => {
    expect(rowMatchesAddress({ email: 'a@x.com' }, '')).toBe(false)
    expect(rowMatchesAddress({ email: 'a@x.com', also_signs_in_as: null }, '  ')).toBe(false)
  })
})

describe('activeRowHoldingAddress', () => {
  const members = rows(
    { id: 'aol', email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com' },
    { id: 'maya', email: 'maya@x.com' },
    { id: 'gone', email: 'gone@x.com', also_signs_in_as: 'gone@work.com', removed_at: NOW }
  )
  it('finds the active row by its email or its second address, normalized', () => {
    expect(activeRowHoldingAddress(members, ' Maya@X.com ')?.id).toBe('maya')
    expect(activeRowHoldingAddress(members, 'BILL@gmail.com')?.id).toBe('aol')
  })
  it('leaves out the row named as the exception', () => {
    expect(activeRowHoldingAddress(members, 'bill@gmail.com', 'aol')).toBeUndefined()
  })
  it('never answers with a removed row', () => {
    expect(activeRowHoldingAddress(members, 'gone@x.com')).toBeUndefined()
    expect(activeRowHoldingAddress(members, 'gone@work.com')).toBeUndefined()
  })
  it('is undefined for an empty or unknown address', () => {
    expect(activeRowHoldingAddress(members, '')).toBeUndefined()
    expect(activeRowHoldingAddress(members, null)).toBeUndefined()
    expect(activeRowHoldingAddress(members, 'nobody@x.com')).toBeUndefined()
  })
})

describe('rowAddresses', () => {
  it('is the email, normalized, then the second address when there is one', () => {
    expect(rowAddresses({ email: ' Bill@AOL.com ', also_signs_in_as: 'bill@gmail.com' })).toEqual([
      'bill@aol.com',
      'bill@gmail.com',
    ])
    expect(rowAddresses({ email: 'maya@x.com', also_signs_in_as: null })).toEqual(['maya@x.com'])
    expect(rowAddresses({ email: 'maya@x.com' })).toEqual(['maya@x.com'])
  })
  it('is empty for a row with no address', () => {
    expect(rowAddresses({ email: '' })).toEqual([])
  })
})

describe('planAlsoSignsInAs', () => {
  it('sets the address, normalized', () => {
    const result = plan(rows({ id: 'bill', email: 'bill@aol.com' }), 'bill', ' Bill@Gmail.com ')
    expect(result).toEqual({
      patch: { also_signs_in_as: 'bill@gmail.com', updated_at: NOW },
      mergeFrom: null,
      syncEmails: ['bill@aol.com', 'bill@gmail.com'],
    })
  })

  it('merges a same-tier row', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com', role: 'maker' },
      { id: 'gmail', email: 'bill@gmail.com', role: 'maker', user_id: 'g1' }
    )
    const result = plan(members, 'aol', 'bill@gmail.com')
    expect(result).toEqual({
      patch: { also_signs_in_as: 'bill@gmail.com', updated_at: NOW, user_id: 'g1' },
      mergeFrom: 'gmail',
      syncEmails: expect.arrayContaining(['bill@aol.com', 'bill@gmail.com']),
    })
  })

  it("merge keeps the target's user_id when it has one", () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com', user_id: 'a1' },
      { id: 'gmail', email: 'bill@gmail.com', user_id: 'g1' }
    )
    const result = plan(members, 'aol', 'bill@gmail.com')
    expect(result).toMatchObject({ mergeFrom: 'gmail' })
    expect('patch' in result && 'user_id' in result.patch).toBe(false)
  })

  it('merge adds no user_id when neither row has one', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com' },
      { id: 'gmail', email: 'bill@gmail.com' }
    )
    const result = plan(members, 'aol', 'bill@gmail.com')
    expect(result).toMatchObject({ mergeFrom: 'gmail' })
    expect('patch' in result && 'user_id' in result.patch).toBe(false)
  })

  it('refuses a different-tier row', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com', role: 'maker' },
      { id: 'gmail', email: 'bill@gmail.com', role: 'builder' }
    )
    expect(plan(members, 'aol', 'bill@gmail.com')).toEqual({
      error:
        'bill@gmail.com already has its own row on this brief with a different access level. Remove that row first, then add the address.',
    })
  })

  it('refuses the row own email', () => {
    const members = rows({ id: 'aol', email: 'bill@aol.com' })
    expect(plan(members, 'aol', ' BILL@aol.com')).toHaveProperty('error')
  })

  it('refuses an invalid address', () => {
    const members = rows({ id: 'aol', email: 'bill@aol.com' })
    expect(plan(members, 'aol', 'not-an-email')).toHaveProperty('error')
  })

  it('refuses an address another active row holds as its alias', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com' },
      { id: 'other', email: 'other@x.com', also_signs_in_as: 'bill@gmail.com' }
    )
    expect(plan(members, 'aol', 'bill@gmail.com')).toHaveProperty('error')
  })

  it('refuses a same-tier row that already has an alias of its own', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com' },
      { id: 'gmail', email: 'bill@gmail.com', also_signs_in_as: 'bill@yahoo.com' }
    )
    expect(plan(members, 'aol', 'bill@gmail.com')).toHaveProperty('error')
  })

  it('ignores removed rows', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com' },
      {
        id: 'gone',
        email: 'bill@gmail.com',
        role: 'builder',
        removed_at: '2026-11-01T00:00:00.000Z',
      },
      { id: 'gone2', email: 'x@x.com', also_signs_in_as: 'bill@gmail.com', removed_at: 'earlier' }
    )
    expect(plan(members, 'aol', 'bill@gmail.com')).toEqual({
      patch: { also_signs_in_as: 'bill@gmail.com', updated_at: NOW },
      mergeFrom: null,
      syncEmails: ['bill@aol.com', 'bill@gmail.com'],
    })
  })

  it('refuses a removed target, for a set, a merge and a clear', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com', removed_at: '2026-11-01T00:00:00.000Z' },
      { id: 'gmail', email: 'bill@gmail.com', user_id: 'g1' }
    )
    const error = {
      error: 'This member has been removed. Restore them before changing their second address.',
    }
    expect(plan(members, 'aol', 'bill@gmail.com')).toEqual(error)
    expect(plan(members, 'aol', 'bill@yahoo.com')).toEqual(error)
    expect(plan(members, 'aol', null)).toEqual(error)
  })

  it('errors when the member is not on the brief', () => {
    expect(plan(rows({ id: 'aol' }), 'nope', 'bill@gmail.com')).toHaveProperty('error')
  })

  it('clears', () => {
    const members = rows({ id: 'aol', email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com' })
    expect(plan(members, 'aol', null)).toEqual({
      patch: { also_signs_in_as: '__delete__', updated_at: NOW },
      mergeFrom: null,
      syncEmails: ['bill@aol.com', 'bill@gmail.com'],
    })
  })

  it('replacing an alias resyncs the old one too, without duplicates', () => {
    const members = rows({ id: 'aol', email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com' })
    const result = plan(members, 'aol', 'bill@yahoo.com')
    expect(result).toMatchObject({ mergeFrom: null })
    expect('syncEmails' in result && result.syncEmails.sort()).toEqual([
      'bill@aol.com',
      'bill@gmail.com',
      'bill@yahoo.com',
    ])
  })

  // F5: Remove means the old address loses access. When the account that
  // claimed the row did so through the old second address, the claim goes too.
  describe('releasing the account that claimed through the old address', () => {
    const claimed = () =>
      rows({ id: 'aol', email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com', user_id: 'gmail-uid' })

    it('a clear with the flag deletes user_id', () => {
      expect(plan(claimed(), 'aol', null, true)).toMatchObject({
        patch: { also_signs_in_as: '__delete__', user_id: '__delete__', updated_at: NOW },
      })
    })
    it('a clear without the flag keeps user_id', () => {
      const result = plan(claimed(), 'aol', null, false)
      expect('patch' in result && 'user_id' in result.patch).toBe(false)
    })
    it('a replace with the flag deletes user_id', () => {
      expect(plan(claimed(), 'aol', 'bill@yahoo.com', true)).toMatchObject({
        patch: { also_signs_in_as: 'bill@yahoo.com', user_id: '__delete__' },
      })
    })
    it('a replace without the flag keeps user_id', () => {
      const result = plan(claimed(), 'aol', 'bill@yahoo.com')
      expect('patch' in result && 'user_id' in result.patch).toBe(false)
    })
    it('saving the same address again keeps user_id, whatever the flag', () => {
      const result = plan(claimed(), 'aol', 'Bill@Gmail.com', true)
      expect('patch' in result && 'user_id' in result.patch).toBe(false)
    })
    it("a replace that merges takes the merged row's user_id instead", () => {
      const members = [
        ...claimed(),
        ...rows({ id: 'yahoo', email: 'bill@yahoo.com', user_id: 'yahoo-uid' }),
      ]
      expect(plan(members, 'aol', 'bill@yahoo.com', true)).toMatchObject({
        patch: { also_signs_in_as: 'bill@yahoo.com', user_id: 'yahoo-uid' },
        mergeFrom: 'yahoo',
      })
    })
  })
})
