import { describe, it, expect, vi } from 'vitest'
import { GET } from '../route'

// GET /api/projects/[id]/members returns each row's also_signs_in_as (#306),
// null when the row has none.

const rows = [
  { id: 'm1', data: { email: 'bill@aol.com', role: 'maker', also_signs_in_as: 'bill@gmail.com' } },
  { id: 'm2', data: { email: 'nico@me.com', role: 'owner' } },
]

vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'u1',
    email: 'nico@me.com',
    error: null,
    systemRoles: [],
  })),
  getAdminDb: vi.fn(() => ({
    collection: () => ({
      where: () => ({
        get: async () => ({ docs: rows.map((r) => ({ id: r.id, data: () => r.data })) }),
      }),
    }),
  })),
  getProjectRole: vi.fn(async () => 'builder'),
  requireRole: () => null,
  getUserDisplayName: vi.fn(async (_db: unknown, _uid: string, email: string) => email),
}))

describe('GET /api/projects/[id]/members', () => {
  it('includes also_signs_in_as, null when absent', async () => {
    const res = await GET(new Request('http://localhost/api/projects/p1/members'), {
      params: Promise.resolve({ id: 'p1' }),
    })
    const { members } = await res.json()
    const bill = members.find((m: { id: string }) => m.id === 'm1')
    const nico = members.find((m: { id: string }) => m.id === 'm2')
    expect(bill.also_signs_in_as).toBe('bill@gmail.com')
    expect(nico.also_signs_in_as).toBeNull()
  })
})
