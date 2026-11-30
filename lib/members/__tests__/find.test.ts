import { describe, it, expect } from 'vitest'
import { findMemberRows, findMemberRowsByAddress, findViewerMemberRows } from '../find'

// A fake project_members collection: rows keyed by the second where() field.
function fakeDb(rows: {
  user_id?: Record<string, unknown>[]
  email?: Record<string, unknown>[]
  also_signs_in_as?: Record<string, unknown>[]
}) {
  return {
    collection: () => ({
      where: () => ({
        where: (field: 'user_id' | 'email' | 'also_signs_in_as') => ({
          get: async () => ({ docs: (rows[field] ?? []).map((data) => ({ data: () => data })) }),
        }),
      }),
    }),
  } as unknown as FirebaseFirestore.Firestore
}

const REMOVED = { role: 'maker', removed_at: '2026-11-01T00:00:00.000Z' }
const ACTIVE = { role: 'builder', removed_at: null }

describe('findMemberRows', () => {
  it('picks the active row, whatever the order', async () => {
    const found = await findMemberRows(fakeDb({ email: [REMOVED, ACTIVE] }), 'p1', 'email', 'a@x.com')
    expect(found.active?.data()).toBe(ACTIVE)
    expect(found.removed?.data()).toBe(REMOVED)
  })

  it('returns no active row when the only row is removed', async () => {
    const found = await findMemberRows(fakeDb({ email: [REMOVED] }), 'p1', 'email', 'a@x.com')
    expect(found.active).toBeUndefined()
    expect(found.removed?.data()).toBe(REMOVED)
  })

  it('returns nothing when there is no row', async () => {
    expect(await findMemberRows(fakeDb({}), 'p1', 'email', 'a@x.com')).toEqual({
      active: undefined,
      removed: undefined,
    })
  })
})

describe('findViewerMemberRows', () => {
  it('takes the active row by uid first', async () => {
    const byEmail = { role: 'maker', removed_at: null }
    const found = await findViewerMemberRows(fakeDb({ user_id: [ACTIVE], email: [byEmail] }), 'p1', 'u1', 'a@x.com')
    expect(found.active?.data()).toBe(ACTIVE)
  })

  it('passes over a removed row by uid for an active row by email', async () => {
    const found = await findViewerMemberRows(fakeDb({ user_id: [REMOVED], email: [ACTIVE] }), 'p1', 'u1', 'a@x.com')
    expect(found.active?.data()).toBe(ACTIVE)
    expect(found.removed?.data()).toBe(REMOVED)
  })

  it('reports the removed row when there is no active one', async () => {
    const found = await findViewerMemberRows(fakeDb({ email: [REMOVED] }), 'p1', 'u1', 'a@x.com')
    expect(found.active).toBeUndefined()
    expect(found.removed?.data()).toBe(REMOVED)
  })
})

describe('findMemberRowsByAddress', () => {
  it('finds a row held only as also_signs_in_as', async () => {
    const found = await findMemberRowsByAddress(fakeDb({ also_signs_in_as: [ACTIVE] }), 'p1', 'bill@gmail.com')
    expect(found.active?.data()).toBe(ACTIVE)
  })

  it('finds a row by its email', async () => {
    const found = await findMemberRowsByAddress(fakeDb({ email: [ACTIVE] }), 'p1', 'bill@aol.com')
    expect(found.active?.data()).toBe(ACTIVE)
  })

  it('prefers an active row from either query over a removed one', async () => {
    const found = await findMemberRowsByAddress(
      fakeDb({ email: [REMOVED], also_signs_in_as: [ACTIVE] }),
      'p1',
      'bill@gmail.com'
    )
    expect(found.active?.data()).toBe(ACTIVE)
    expect(found.removed?.data()).toBe(REMOVED)
  })

  it('does not give access through a removed row, by alias or by email', async () => {
    const found = await findMemberRowsByAddress(
      fakeDb({ email: [REMOVED], also_signs_in_as: [REMOVED] }),
      'p1',
      'bill@gmail.com'
    )
    expect(found.active).toBeUndefined()
    expect(found.removed?.data()).toBe(REMOVED)
  })

  it('normalizes the address before the queries', async () => {
    const seen: unknown[] = []
    const db = {
      collection: () => ({
        where: () => ({
          where: (_field: string, _op: string, value: unknown) => {
            seen.push(value)
            return { get: async () => ({ docs: [] }) }
          },
        }),
      }),
    } as unknown as FirebaseFirestore.Firestore
    await findMemberRowsByAddress(db, 'p1', '  Bill@Gmail.COM ')
    expect(seen).toEqual(['bill@gmail.com', 'bill@gmail.com'])
  })
})

describe('findViewerMemberRows, alias', () => {
  it('finds the active row by the second address when uid and email match nothing', async () => {
    const found = await findViewerMemberRows(fakeDb({ also_signs_in_as: [ACTIVE] }), 'p1', 'u1', 'bill@gmail.com')
    expect(found.active?.data()).toBe(ACTIVE)
  })
})
