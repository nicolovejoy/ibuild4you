import { describe, it, expect, vi } from 'vitest'

// The loader reads a project's member rows. getUserDisplayName reads the users
// collection; it is stubbed so the test needs no Firestore for names.
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getUserDisplayName: vi.fn(async (_db: unknown, _uid: string, email: string) => email.split('@')[0]),
}))

import { loadSenderMembers } from '../members'
import { memberForAddress } from '../sender'

function fakeDb(rows: Record<string, unknown>[]) {
  return {
    collection: () => ({
      where: () => ({ get: async () => ({ docs: rows.map((r) => ({ data: () => r })) }) }),
    }),
  } as unknown as import('firebase-admin/firestore').Firestore
}

const PROJECT = { id: 'p1', requester_email: '', requester_name: null }

describe('loadSenderMembers', () => {
  it('email-in loader passes also_signs_in_as through', async () => {
    const members = await loadSenderMembers(
      fakeDb([{ email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com', role: 'maker', user_id: 'u1' }]),
      PROJECT
    )
    expect(members).toHaveLength(1)
    expect(members[0].also_signs_in_as).toBe('bill@gmail.com')
    // and the sender check finds the row by it, with the name from the row
    expect(memberForAddress('bill@gmail.com', members)).toEqual({ role: 'maker', name: 'bill' })
  })

  it('leaves it out when the row has none', async () => {
    const members = await loadSenderMembers(
      fakeDb([{ email: 'bill@aol.com', role: 'maker', user_id: 'u1' }]),
      PROJECT
    )
    expect(members[0].also_signs_in_as).toBeUndefined()
  })
})
