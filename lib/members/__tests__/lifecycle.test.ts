import { describe, it, expect } from 'vitest'
import {
  isActiveMember,
  planAccessTierChange,
  planRemoveMember,
  planRestoreMember,
  selfEditError,
  type MemberRow,
} from '../lifecycle'

const NOW = '2026-07-01T00:00:00.000Z'

function rows(...members: Array<Partial<MemberRow> & { id: string }>): MemberRow[] {
  return members.map((m) => ({ email: `${m.id}@x.com`, role: 'maker', removed_at: null, ...m }))
}

describe('isActiveMember', () => {
  it('is active when removed_at is missing or null', () => {
    expect(isActiveMember({})).toBe(true)
    expect(isActiveMember({ removed_at: null })).toBe(true)
  })
  it('is inactive once removed_at is set', () => {
    expect(isActiveMember({ removed_at: NOW })).toBe(false)
  })
})

describe('planAccessTierChange', () => {
  it('returns a role patch for a valid change', () => {
    const members = rows({ id: 'owner1', role: 'owner' }, { id: 'm', role: 'maker' })
    const plan = planAccessTierChange({ members, memberId: 'm', newRole: 'builder', now: NOW })
    expect(plan).toEqual({ patch: { role: 'builder', updated_at: NOW } })
  })

  it('errors when the target member is not found', () => {
    const plan = planAccessTierChange({
      members: rows({ id: 'a' }),
      memberId: 'ghost',
      newRole: 'builder',
      now: NOW,
    })
    expect(plan).toHaveProperty('error')
  })

  it('errors on an invalid role', () => {
    const plan = planAccessTierChange({
      members: rows({ id: 'a' }),
      memberId: 'a',
      newRole: 'wizard',
      now: NOW,
    })
    expect(plan).toHaveProperty('error')
  })

  it('refuses to change a removed member (restore first)', () => {
    const members = rows(
      { id: 'owner1', role: 'owner' },
      { id: 'm', role: 'maker', removed_at: NOW }
    )
    const plan = planAccessTierChange({ members, memberId: 'm', newRole: 'builder', now: NOW })
    expect(plan).toHaveProperty('error')
  })

  it('refuses to demote the last active owner', () => {
    const members = rows({ id: 'owner1', role: 'owner' }, { id: 'm', role: 'maker' })
    const plan = planAccessTierChange({ members, memberId: 'owner1', newRole: 'builder', now: NOW })
    expect(plan).toHaveProperty('error')
  })

  it('allows demoting an owner when another active owner remains', () => {
    const members = rows({ id: 'owner1', role: 'owner' }, { id: 'owner2', role: 'owner' })
    const plan = planAccessTierChange({ members, memberId: 'owner1', newRole: 'builder', now: NOW })
    expect(plan).toEqual({ patch: { role: 'builder', updated_at: NOW } })
  })

  it('does not count a removed owner toward the last-owner guard', () => {
    const members = rows(
      { id: 'owner1', role: 'owner' },
      { id: 'owner2', role: 'owner', removed_at: NOW }
    )
    // owner1 is the only ACTIVE owner → demotion refused
    const plan = planAccessTierChange({ members, memberId: 'owner1', newRole: 'maker', now: NOW })
    expect(plan).toHaveProperty('error')
  })

  it('promoting a non-owner to owner is always allowed', () => {
    const members = rows({ id: 'owner1', role: 'owner' }, { id: 'm', role: 'maker' })
    const plan = planAccessTierChange({ members, memberId: 'm', newRole: 'owner', now: NOW })
    expect(plan).toEqual({ patch: { role: 'owner', updated_at: NOW } })
  })
})

describe('planRemoveMember', () => {
  it('marks a member removed with who/when', () => {
    const members = rows({ id: 'owner1', role: 'owner' }, { id: 'm', role: 'maker' })
    const plan = planRemoveMember({ members, memberId: 'm', actorEmail: 'op@x.com', now: NOW })
    expect(plan).toEqual({ patch: { removed_at: NOW, removed_by: 'op@x.com', updated_at: NOW } })
  })

  it('errors when the target is not found', () => {
    const plan = planRemoveMember({
      members: rows({ id: 'a' }),
      memberId: 'ghost',
      actorEmail: 'op@x.com',
      now: NOW,
    })
    expect(plan).toHaveProperty('error')
  })

  it('errors when the member is already removed', () => {
    const members = rows(
      { id: 'owner1', role: 'owner' },
      { id: 'm', role: 'maker', removed_at: NOW }
    )
    const plan = planRemoveMember({ members, memberId: 'm', actorEmail: 'op@x.com', now: NOW })
    expect(plan).toHaveProperty('error')
  })

  it('refuses to remove the last active owner', () => {
    const members = rows({ id: 'owner1', role: 'owner' }, { id: 'm', role: 'maker' })
    const plan = planRemoveMember({ members, memberId: 'owner1', actorEmail: 'op@x.com', now: NOW })
    expect(plan).toHaveProperty('error')
  })

  it('removes an owner when another active owner remains', () => {
    const members = rows({ id: 'owner1', role: 'owner' }, { id: 'owner2', role: 'owner' })
    const plan = planRemoveMember({ members, memberId: 'owner1', actorEmail: 'op@x.com', now: NOW })
    expect(plan).toEqual({ patch: { removed_at: NOW, removed_by: 'op@x.com', updated_at: NOW } })
  })
})

describe('planRestoreMember', () => {
  it('clears removal fields for a removed member', () => {
    const members = rows({ id: 'm', role: 'maker', removed_at: '2026-06-01T00:00:00.000Z' })
    const plan = planRestoreMember({ members, memberId: 'm', now: NOW })
    expect(plan).toEqual({ patch: { removed_at: null, removed_by: null, merged_into: null, updated_at: NOW } })
  })

  // #309: a row merged away, then restored once its address is free, must not
  // keep saying it was merged into another row.
  it('clears merged_into', () => {
    const members = rows({ id: 'm', role: 'maker', removed_at: '2026-06-01T00:00:00.000Z' })
    const plan = planRestoreMember({ members, memberId: 'm', now: NOW })
    expect('patch' in plan && plan.patch.merged_into).toBeNull()
  })

  it('errors when the target is not found', () => {
    const plan = planRestoreMember({ members: rows({ id: 'a' }), memberId: 'ghost', now: NOW })
    expect(plan).toHaveProperty('error')
  })

  it('errors when the member is already active', () => {
    const members = rows({ id: 'm', role: 'maker' })
    const plan = planRestoreMember({ members, memberId: 'm', now: NOW })
    expect(plan).toHaveProperty('error')
  })

  // #306: a row merged away by "also signs in as" is removed; restoring it
  // would bring back the duplicate the merge took away.
  it("refuses a row whose email is now another active row's second address", () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com' },
      { id: 'gmail', email: 'bill@gmail.com', removed_at: '2026-06-01T00:00:00.000Z' }
    )
    expect(planRestoreMember({ members, memberId: 'gmail', now: NOW })).toEqual({
      error:
        'bill@gmail.com is now a second sign-in address on another member of this brief. Remove it there first, then restore.',
    })
  })

  it("refuses a row whose second address is another active row's email", () => {
    const members = rows(
      { id: 'yahoo', email: 'bill@yahoo.com' },
      {
        id: 'aol',
        email: 'bill@aol.com',
        also_signs_in_as: 'Bill@Yahoo.com',
        removed_at: '2026-06-01T00:00:00.000Z',
      }
    )
    // #309: that row holds it as its main address, so the sentence says so.
    expect(planRestoreMember({ members, memberId: 'aol', now: NOW })).toEqual({
      error:
        'bill@yahoo.com is now the address of another member of this brief. Remove that member or change their address first, then restore.',
    })
  })

  it("refuses a row whose email is another active row's email, in the same words", () => {
    const members = rows(
      { id: 'new', email: 'bill@aol.com' },
      { id: 'old', email: 'Bill@AOL.com', removed_at: '2026-06-01T00:00:00.000Z' }
    )
    expect(planRestoreMember({ members, memberId: 'old', now: NOW })).toEqual({
      error:
        'bill@aol.com is now the address of another member of this brief. Remove that member or change their address first, then restore.',
    })
  })

  it('still restores when no active row holds its addresses', () => {
    const members = rows(
      { id: 'aol', email: 'bill@aol.com', also_signs_in_as: 'bill@yahoo.com' },
      // Another removed row with the same address does not block.
      { id: 'old', email: 'bill@gmail.com', removed_at: '2026-05-01T00:00:00.000Z' },
      {
        id: 'gmail',
        email: 'bill@gmail.com',
        also_signs_in_as: 'bill@work.com',
        removed_at: '2026-06-01T00:00:00.000Z',
      }
    )
    expect(planRestoreMember({ members, memberId: 'gmail', now: NOW })).toEqual({
      patch: { removed_at: null, removed_by: null, merged_into: null, updated_at: NOW },
    })
  })
})

describe('selfEditError (#245)', () => {
  const MSG = "You can't change your own access on a brief. Ask another owner or an admin."
  it('refuses when target is the actor', () => {
    expect(selfEditError('nico@me.com', 'nico@me.com')).toBe(MSG)
  })
  it('normalizes case and padding', () => {
    expect(selfEditError(' Nico@Me.com ', 'nico@me.com')).toBe(MSG)
  })
  it('allows another person', () => {
    expect(selfEditError('danny@example.com', 'nico@me.com')).toBeNull()
  })
  it('allows when both are empty', () => {
    expect(selfEditError('', '')).toBeNull()
  })
  it("refuses when the actor signs in as the row's alias", () => {
    expect(selfEditError('bill@aol.com', 'Bill@Gmail.com', 'bill@gmail.com')).toBe(MSG)
  })
  it('allows another person when the row has an alias', () => {
    expect(selfEditError('bill@aol.com', 'nico@me.com', 'bill@gmail.com')).toBeNull()
    expect(selfEditError('bill@aol.com', 'nico@me.com', null)).toBeNull()
  })
})
