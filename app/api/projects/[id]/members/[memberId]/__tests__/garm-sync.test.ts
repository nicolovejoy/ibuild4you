import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { PATCH, DELETE } from '../route'

// =============================================================================
// Garm dual-write wiring check (follow-up to PR #158).
//
// The member lifecycle route (role-tier PATCH, restore PATCH, DELETE/remove)
// syncs the target member's email on every successful write via the shared
// `apply()` helper, but NOT when the planner rejects the change (e.g. last
// owner). Verified so far only by inspection.
// =============================================================================

const scheduleGarmGrantSyncMock = vi.fn()
vi.mock('@/lib/garm-grants', () => ({
  scheduleGarmGrantSync: (...args: unknown[]) => scheduleGarmGrantSyncMock(...args),
}))

const mockUpdate = vi.fn(async () => {})
const mockBatchUpdate = vi.fn()
const mockBatchCommit = vi.fn(async () => {})
type RosterDoc = {
  id: string
  email: string
  role: string
  removed_at: string | null
  also_signs_in_as?: string | null
  user_id?: string | null
}
let rosterDocs: RosterDoc[] = []
let authState = {
  uid: 'builder-uid',
  email: 'builder@example.com',
  error: null,
  systemRoles: [] as string[],
}

const mockCollection = vi.fn(() => ({
  where: vi.fn(() => ({
    get: vi.fn(async () => ({
      docs: rosterDocs.map((m) => ({
        id: m.id,
        data: () => ({
          email: m.email,
          role: m.role,
          removed_at: m.removed_at,
          also_signs_in_as: m.also_signs_in_as,
          user_id: m.user_id,
        }),
      })),
    })),
  })),
  doc: vi.fn((id: string) => ({ id, update: mockUpdate })),
}))

// Firebase Admin Auth, for the account a clear may release (F5).
const mockGetUser = vi.fn()
vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ getUser: (...args: unknown[]) => mockGetUser(...args) }),
}))

const mockGetProjectRole = vi.fn()
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => authState),
  hasSystemRole: (auth: { systemRoles: string[] }, role: string) => auth.systemRoles.includes(role),
  getAdminDb: vi.fn(() => ({
    collection: mockCollection,
    batch: () => ({ update: mockBatchUpdate, commit: mockBatchCommit }),
  })),
  getProjectRole: (...args: unknown[]) => mockGetProjectRole(...args),
  requireRole: (role: string | null, minimum: string) => {
    const levels: Record<string, number> = { maker: 0, apprentice: 1, builder: 2, owner: 3 }
    if (!role || levels[role] < levels[minimum]) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }
    return null
  },
}))

function makeReq(method: string, body?: Record<string, unknown>) {
  return new Request('http://localhost/api/projects/p1/members/m2', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const params = Promise.resolve({ id: 'p1', memberId: 'm2' })

describe('PATCH/DELETE /api/projects/[id]/members/[memberId] → scheduleGarmGrantSync', () => {
  beforeEach(() => {
    scheduleGarmGrantSyncMock.mockClear()
    mockUpdate.mockClear()
    mockBatchUpdate.mockClear()
    mockBatchCommit.mockClear()
    authState = {
      uid: 'builder-uid',
      email: 'builder@example.com',
      error: null,
      systemRoles: [],
    }
    mockGetProjectRole.mockResolvedValue('builder')
    rosterDocs = [
      { id: 'm1', email: 'owner@example.com', role: 'owner', removed_at: null },
      { id: 'm2', email: 'target@example.com', role: 'maker', removed_at: null },
    ]
  })

  it('syncs the target member email on a role-tier PATCH', async () => {
    const res = await PATCH(makeReq('PATCH', { role: 'builder' }), { params })
    expect(res.status).toBe(200)
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('target@example.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledTimes(1)
  })

  it('syncs the target member email on a restore PATCH', async () => {
    rosterDocs[1].removed_at = '2026-01-01T00:00:00.000Z'
    const res = await PATCH(makeReq('PATCH', { removed: false }), { params })
    expect(res.status).toBe(200)
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('target@example.com')
  })

  it('syncs the target member email on DELETE (remove)', async () => {
    const res = await DELETE(makeReq('DELETE'), { params })
    expect(res.status).toBe(200)
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('target@example.com')
  })

  // #309: a removed row's second address must lose its grant too, and get it
  // back on restore.
  it('syncs both addresses of the row on DELETE (remove)', async () => {
    rosterDocs[1].also_signs_in_as = 'Second@Example.com'
    const res = await DELETE(makeReq('DELETE'), { params })
    expect(res.status).toBe(200)
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('target@example.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('second@example.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledTimes(2)
  })

  it('syncs both addresses of the row on a restore PATCH', async () => {
    rosterDocs[1].removed_at = '2026-01-01T00:00:00.000Z'
    rosterDocs[1].also_signs_in_as = 'second@example.com'
    const res = await PATCH(makeReq('PATCH', { removed: false }), { params })
    expect(res.status).toBe(200)
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('target@example.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('second@example.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledTimes(2)
  })

  it('syncs both addresses of the row on a role-tier PATCH', async () => {
    rosterDocs[1].also_signs_in_as = 'second@example.com'
    const res = await PATCH(makeReq('PATCH', { role: 'builder' }), { params })
    expect(res.status).toBe(200)
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('second@example.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledTimes(2)
  })

  // #306: the row a merge removed must not come back as a duplicate.
  it("refuses to restore a row whose email is now another row's second address", async () => {
    rosterDocs = [
      { id: 'm1', email: 'owner@example.com', role: 'owner', removed_at: null },
      {
        id: 'm3',
        email: 'bill@aol.com',
        role: 'maker',
        removed_at: null,
        also_signs_in_as: 'target@example.com',
      },
      { id: 'm2', email: 'target@example.com', role: 'maker', removed_at: '2026-01-01T00:00:00.000Z' },
    ]
    const res = await PATCH(makeReq('PATCH', { removed: false }), { params })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error:
        'target@example.com is now a second sign-in address on another member of this brief. Remove it there first, then restore.',
    })
    expect(mockUpdate).not.toHaveBeenCalled()
    expect(scheduleGarmGrantSyncMock).not.toHaveBeenCalled()
  })

  it('does NOT sync when the plan errors (e.g. demoting the last owner)', async () => {
    rosterDocs = [{ id: 'm2', email: 'target@example.com', role: 'owner', removed_at: null }]
    const res = await PATCH(makeReq('PATCH', { role: 'builder' }), { params })
    expect(res.status).toBe(400)
    expect(scheduleGarmGrantSyncMock).not.toHaveBeenCalled()
  })
})

// =============================================================================
// also_signs_in_as (#306): set, merge, clear.
// =============================================================================

describe('PATCH /api/projects/[id]/members/[memberId] { also_signs_in_as }', () => {
  beforeEach(() => {
    scheduleGarmGrantSyncMock.mockClear()
    mockUpdate.mockClear()
    mockBatchUpdate.mockClear()
    mockBatchCommit.mockClear()
    authState = {
      uid: 'builder-uid',
      email: 'builder@example.com',
      error: null,
      systemRoles: [],
    }
    mockGetProjectRole.mockResolvedValue('builder')
    rosterDocs = [
      { id: 'm1', email: 'builder@example.com', role: 'builder', removed_at: null },
      { id: 'm2', email: 'bill@aol.com', role: 'maker', removed_at: null },
    ]
  })

  it('sets the address', async () => {
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: ' Bill@Gmail.com ' }), { params })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      also_signs_in_as: 'bill@gmail.com',
      merged_member_id: null,
    })
    expect(mockBatchUpdate).toHaveBeenCalledTimes(1)
    expect(mockBatchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm2' }),
      expect.objectContaining({ also_signs_in_as: 'bill@gmail.com' })
    )
    expect(mockBatchCommit).toHaveBeenCalledTimes(1)
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('bill@aol.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('bill@gmail.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledTimes(2)
  })

  it('merges in one batch', async () => {
    rosterDocs.push({
      id: 'm3',
      email: 'bill@gmail.com',
      role: 'maker',
      removed_at: null,
      user_id: 'bill-uid',
    })
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@gmail.com' }), { params })
    expect(res.status).toBe(200)
    expect((await res.json()).merged_member_id).toBe('m3')
    expect(mockBatchUpdate).toHaveBeenCalledTimes(2)
    expect(mockBatchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'm2' }),
      expect.objectContaining({ also_signs_in_as: 'bill@gmail.com', user_id: 'bill-uid' })
    )
    const removed = mockBatchUpdate.mock.calls.find(([ref]) => ref.id === 'm3')
    // Removed the way a Remove does (removed_by), and pointing at the row it
    // was merged into.
    expect(removed?.[1]).toEqual({
      removed_at: expect.any(String),
      removed_by: 'builder@example.com',
      merged_into: 'm2',
      updated_at: expect.any(String),
    })
    expect(mockBatchCommit).toHaveBeenCalledTimes(1)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('syncs only after the batch has committed', async () => {
    const order: string[] = []
    mockBatchCommit.mockImplementationOnce(async () => {
      order.push('commit')
    })
    scheduleGarmGrantSyncMock.mockImplementation(() => order.push('sync'))
    await PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@gmail.com' }), { params })
    expect(order[0]).toBe('commit')
    expect(order.slice(1).every((x) => x === 'sync')).toBe(true)
    scheduleGarmGrantSyncMock.mockReset()
  })

  it('does not sync when the batch fails', async () => {
    mockBatchCommit.mockRejectedValueOnce(new Error('boom'))
    await expect(
      PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@gmail.com' }), { params })
    ).rejects.toThrow('boom')
    expect(scheduleGarmGrantSyncMock).not.toHaveBeenCalled()
  })

  it('refuses a maker', async () => {
    mockGetProjectRole.mockResolvedValue('maker')
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@gmail.com' }), { params })
    expect(res.status).toBe(403)
    expect(mockBatchCommit).not.toHaveBeenCalled()
  })

  it('refuses a builder on their own row', async () => {
    authState.email = 'bill@aol.com'
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@gmail.com' }), { params })
    expect(res.status).toBe(400)
    expect(mockBatchCommit).not.toHaveBeenCalled()
  })

  it('refuses a builder signed in with their own second address', async () => {
    rosterDocs[1].also_signs_in_as = 'bill@gmail.com'
    authState.email = 'bill@gmail.com'
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: null }), { params })
    expect(res.status).toBe(400)
    expect(mockBatchCommit).not.toHaveBeenCalled()
  })

  it('allows an admin on their own row', async () => {
    authState.email = 'bill@aol.com'
    authState.systemRoles = ['admin']
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@gmail.com' }), { params })
    expect(res.status).toBe(200)
    expect(mockBatchCommit).toHaveBeenCalledTimes(1)
  })

  it('null clears the field', async () => {
    rosterDocs[1].also_signs_in_as = 'bill@gmail.com'
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: null }), { params })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, also_signs_in_as: null, merged_member_id: null })
    const [, data] = mockBatchUpdate.mock.calls[0]
    expect(data.also_signs_in_as).toEqual(FieldValue.delete())
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('bill@aol.com')
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledWith('bill@gmail.com')
  })

  // F5: Remove means the old address loses access.
  describe('the account that claimed the row through the old address', () => {
    beforeEach(() => {
      mockGetUser.mockReset()
      rosterDocs[1].also_signs_in_as = 'bill@gmail.com'
      rosterDocs[1].user_id = 'claimer-uid'
    })

    it('a clear releases it when its email is the old address', async () => {
      mockGetUser.mockResolvedValue({ uid: 'claimer-uid', email: 'Bill@Gmail.com' })
      const res = await PATCH(makeReq('PATCH', { also_signs_in_as: null }), { params })
      expect(res.status).toBe(200)
      expect(mockGetUser).toHaveBeenCalledWith('claimer-uid')
      expect(mockBatchUpdate).toHaveBeenCalledTimes(1)
      const [ref, data] = mockBatchUpdate.mock.calls[0]
      expect(ref.id).toBe('m2')
      expect(data.also_signs_in_as).toEqual(FieldValue.delete())
      expect(data.user_id).toEqual(FieldValue.delete())
      expect(mockBatchCommit).toHaveBeenCalledTimes(1)
    })

    it('a replace releases it too', async () => {
      mockGetUser.mockResolvedValue({ uid: 'claimer-uid', email: 'bill@gmail.com' })
      const res = await PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@yahoo.com' }), { params })
      expect(res.status).toBe(200)
      const [, data] = mockBatchUpdate.mock.calls[0]
      expect(data.also_signs_in_as).toBe('bill@yahoo.com')
      expect(data.user_id).toEqual(FieldValue.delete())
    })

    it('keeps user_id when the account is the main address', async () => {
      mockGetUser.mockResolvedValue({ uid: 'claimer-uid', email: 'bill@aol.com' })
      const res = await PATCH(makeReq('PATCH', { also_signs_in_as: null }), { params })
      expect(res.status).toBe(200)
      const [, data] = mockBatchUpdate.mock.calls[0]
      expect('user_id' in data).toBe(false)
    })

    it('keeps user_id when the account no longer exists', async () => {
      mockGetUser.mockRejectedValue(Object.assign(new Error('no user'), { code: 'auth/user-not-found' }))
      const res = await PATCH(makeReq('PATCH', { also_signs_in_as: null }), { params })
      expect(res.status).toBe(200)
      const [, data] = mockBatchUpdate.mock.calls[0]
      expect('user_id' in data).toBe(false)
    })

    it('answers 500 and writes nothing when the lookup fails otherwise', async () => {
      mockGetUser.mockRejectedValue(Object.assign(new Error('auth down'), { code: 'auth/internal-error' }))
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const res = await PATCH(makeReq('PATCH', { also_signs_in_as: null }), { params })
      errorSpy.mockRestore()
      expect(res.status).toBe(500)
      expect(mockBatchUpdate).not.toHaveBeenCalled()
      expect(mockBatchCommit).not.toHaveBeenCalled()
      expect(scheduleGarmGrantSyncMock).not.toHaveBeenCalled()
    })

    it('does not look up a row with no user_id', async () => {
      rosterDocs[1].user_id = null
      const res = await PATCH(makeReq('PATCH', { also_signs_in_as: null }), { params })
      expect(res.status).toBe(200)
      expect(mockGetUser).not.toHaveBeenCalled()
    })
  })

  it('refuses an empty string and non-string values (only null clears)', async () => {
    for (const value of ['', '   ', 5, false, {}]) {
      const res = await PATCH(makeReq('PATCH', { also_signs_in_as: value }), { params })
      expect(res.status).toBe(400)
    }
    expect(mockBatchCommit).not.toHaveBeenCalled()
  })

  it('refuses a planner error as a 400 and does not sync', async () => {
    const res = await PATCH(makeReq('PATCH', { also_signs_in_as: 'bill@aol.com' }), { params })
    expect(res.status).toBe(400)
    expect(mockBatchCommit).not.toHaveBeenCalled()
    expect(scheduleGarmGrantSyncMock).not.toHaveBeenCalled()
  })

  it('refuses a body that mixes also_signs_in_as with another change', async () => {
    const res = await PATCH(
      makeReq('PATCH', { also_signs_in_as: 'bill@gmail.com', role: 'builder' }),
      { params }
    )
    expect(res.status).toBe(400)
    expect(mockBatchCommit).not.toHaveBeenCalled()
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('stops a builder signed in with their second address from changing their own tier', async () => {
    rosterDocs[1] = {
      id: 'm2',
      email: 'bill@aol.com',
      role: 'builder',
      removed_at: null,
      also_signs_in_as: 'bill@gmail.com',
    }
    authState.email = 'bill@gmail.com'
    const res = await PATCH(makeReq('PATCH', { role: 'owner' }), { params })
    expect(res.status).toBe(400)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('stops a builder signed in with their second address from removing themselves', async () => {
    rosterDocs[1] = {
      id: 'm2',
      email: 'bill@aol.com',
      role: 'builder',
      removed_at: null,
      also_signs_in_as: 'bill@gmail.com',
    }
    authState.email = 'bill@gmail.com'
    const res = await DELETE(makeReq('DELETE'), { params })
    expect(res.status).toBe(400)
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})
