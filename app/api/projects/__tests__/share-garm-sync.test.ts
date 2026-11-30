import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { POST, PATCH } from '../share/route'

// =============================================================================
// Garm dual-write wiring check (follow-up to PR #158).
//
// POST /api/projects/share (invite) syncs the invited email; PATCH (rekey)
// syncs BOTH the new and the old email (the old one may still hold grants via
// another brief). Verified so far only by inspection.
// =============================================================================

const scheduleGarmGrantSyncMock = vi.fn()
const syncGarmGrantForEmailMock = vi.fn(
  async (_email: string): Promise<'synced' | 'skipped' | 'failed'> => 'synced'
)
vi.mock('@/lib/garm-grants', () => ({
  scheduleGarmGrantSync: (...args: unknown[]) => scheduleGarmGrantSyncMock(...args),
  syncGarmGrantForEmail: (email: string) => syncGarmGrantForEmailMock(email),
}))

const memberAdds: Record<string, unknown>[] = []
let projectDocData: Record<string, unknown> = {}
let existingMemberEmpty = true

const mockProjectDocGet = vi.fn(async () => ({ exists: true, data: () => projectDocData }))
const mockProjectDocUpdate = vi.fn(async () => {})

function membersWhereChain() {
  const get = async () => ({
    empty: existingMemberEmpty,
    docs: existingMemberEmpty
      ? []
      : [{ ref: { update: vi.fn(async () => {}) }, data: () => ({}) }],
  })
  return {
    // POST reads every matching row (.get()); the PATCH re-key still uses limit(1).
    where: () => ({ get, limit: () => ({ get }) }),
    // The PATCH re-key also reads the whole roster (.where(project).get(), #306).
    get,
  }
}

const mockCollection = vi.fn((name: string) => {
  if (name === 'approved_emails') {
    return { doc: () => ({ set: async () => {} }) }
  }
  if (name === 'project_members') {
    return {
      where: membersWhereChain,
      add: async (d: Record<string, unknown>) => { memberAdds.push(d); return { id: 'new-member' } },
    }
  }
  if (name === 'projects') {
    return { doc: () => ({ get: mockProjectDocGet, update: mockProjectDocUpdate }) }
  }
  if (name === 'sessions') {
    return { where: () => ({ where: () => ({ limit: () => ({ get: async () => ({ empty: true }) }) }) }) }
  }
  return { where: () => ({}), doc: () => ({}) }
})

const mockGetProjectRole = vi.fn()
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'builder-uid',
    email: 'builder@example.com',
    error: null,
    systemRoles: [],
  })),
  getAdminDb: vi.fn(() => ({ collection: mockCollection })),
  getProjectRole: (...args: unknown[]) => mockGetProjectRole(...args),
  requireRole: (role: string | null, minimum: string) => {
    const levels: Record<string, number> = { maker: 0, apprentice: 1, builder: 2, owner: 3 }
    if (!role || levels[role] < levels[minimum]) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }
    return null
  },
}))

vi.mock('@/lib/agent/welcome-message', () => ({
  generateWelcomeMessage: vi.fn(async () => 'Welcome!'),
}))

vi.mock('@/lib/auth/ensure-invite-account', () => ({
  ensureInviteResetLink: vi.fn(async (email: string) => `https://example.com/reset/${email}`),
}))

function makeReq(method: string, body: Record<string, unknown>) {
  return new Request('http://localhost/api/projects/share', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST/PATCH /api/projects/share → scheduleGarmGrantSync', () => {
  beforeEach(() => {
    scheduleGarmGrantSyncMock.mockClear()
    syncGarmGrantForEmailMock.mockClear()
    syncGarmGrantForEmailMock.mockImplementation(async () => 'synced' as const)
    memberAdds.length = 0
    projectDocData = {}
    existingMemberEmpty = true
    mockGetProjectRole.mockResolvedValue('builder')
  })

  it('POST awaits the Garm sync for the invitee and returns garm_sync: synced', async () => {
    const res = await POST(makeReq('POST', { project_id: 'p1', email: 'Sam@Example.com' }))
    expect(res.status).toBe(200)
    expect(syncGarmGrantForEmailMock).toHaveBeenCalledWith('sam@example.com')
    expect(scheduleGarmGrantSyncMock).not.toHaveBeenCalled()
    await expect(res.json()).resolves.toMatchObject({ email: 'sam@example.com', garm_sync: 'synced' })
  })

  it('POST still creates membership and returns 200 with garm_sync: failed when Garm fails', async () => {
    syncGarmGrantForEmailMock.mockResolvedValueOnce('failed')
    const res = await POST(makeReq('POST', { project_id: 'p1', email: 'sam@example.com' }))
    expect(res.status).toBe(200)
    expect(memberAdds).toHaveLength(1)
    await expect(res.json()).resolves.toMatchObject({ garm_sync: 'failed' })
  })

  it('POST returns garm_sync: skipped when the dual-write is off (no warning case)', async () => {
    syncGarmGrantForEmailMock.mockResolvedValueOnce('skipped')
    const res = await POST(makeReq('POST', { project_id: 'p1', email: 'sam@example.com' }))
    await expect(res.json()).resolves.toMatchObject({ garm_sync: 'skipped' })
  })

  it('syncs both the new AND old email on PATCH (rekey)', async () => {
    projectDocData = { title: 'Cafe App', requester_email: 'old@example.com' }
    const res = await PATCH(makeReq('PATCH', { project_id: 'p1', new_email: 'new@example.com' }))
    expect(res.status).toBe(200)
    const calledWith = scheduleGarmGrantSyncMock.mock.calls.map((c) => c[0])
    expect(calledWith).toEqual(expect.arrayContaining(['new@example.com', 'old@example.com']))
    expect(scheduleGarmGrantSyncMock).toHaveBeenCalledTimes(2)
  })
})
