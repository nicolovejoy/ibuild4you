import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { POST } from '../route'
import { GET } from '../[id]/route'

// Firestore fake for GET: collection('round_drafts').doc(id).get()
const mockDraftGet = vi.fn()
const mockCollection = vi.fn((name: string) => ({
  doc: (id: string) => ({ get: () => mockDraftGet(name, id) }),
}))
const fakeDb = { collection: mockCollection }

const mockGetProjectRole = vi.fn()
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'user-1',
    email: 'owner@example.com',
    error: null,
    systemRoles: [],
  })),
  getAdminDb: vi.fn(() => fakeDb),
  getProjectRole: (...args: unknown[]) => mockGetProjectRole(...args),
  requireRole: (role: string | null, minimum: string) => {
    const levels: Record<string, number> = { maker: 0, apprentice: 1, builder: 2, owner: 3 }
    if (!role || levels[role] < levels[minimum]) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    return null
  },
}))

const mockDraftRound = vi.fn()
const fakeClient = { messages: { stream: vi.fn() } }
vi.mock('@/lib/rounds/draft', () => ({
  draftRound: (...args: unknown[]) => mockDraftRound(...args),
}))
vi.mock('@/lib/rounds/curator', () => ({
  newCuratorClient: () => fakeClient,
}))

function postReq(body: unknown) {
  return new Request('http://localhost/api/rounds', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}
const getReq = () => new Request('http://localhost/api/rounds/draft-1')
const params = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  vi.clearAllMocks()
  mockGetProjectRole.mockResolvedValue('owner')
})

describe('POST /api/rounds', () => {
  it('answers 400 without project_id', async () => {
    const res = await POST(postReq({}))
    expect(res.status).toBe(400)
    expect(mockDraftRound).not.toHaveBeenCalled()
  })

  it('answers 400 when the body is not JSON', async () => {
    const res = await POST(postReq('not json'))
    expect(res.status).toBe(400)
  })

  it('answers 403 for a builder who is not an owner', async () => {
    mockGetProjectRole.mockResolvedValue('builder')
    const res = await POST(postReq({ project_id: 'p1' }))
    expect(res.status).toBe(403)
    expect(mockDraftRound).not.toHaveBeenCalled()
  })

  it("drafts as a manual press and returns draftRound's status and body", async () => {
    mockDraftRound.mockResolvedValue({
      status: 429,
      body: { error: 'daily_cap' },
    })
    const res = await POST(postReq({ project_id: 'p1' }))
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({ error: 'daily_cap' })

    expect(mockDraftRound).toHaveBeenCalledTimes(1)
    const [db, projectId, opts] = mockDraftRound.mock.calls[0]
    expect(db).toBe(fakeDb)
    expect(projectId).toBe('p1')
    expect(opts.trigger).toBe('manual')
    expect(opts.now).toBeInstanceOf(Date)
    expect(opts.client).toBe(fakeClient)
  })

  it('passes a 409 in_progress through', async () => {
    mockDraftRound.mockResolvedValue({ status: 409, body: { error: 'in_progress' } })
    const res = await POST(postReq({ project_id: 'p1' }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'in_progress' })
  })

  it('logs one round_draft_route_failed line and answers 500 when draftRound throws', async () => {
    mockDraftRound.mockRejectedValue(new Error('firestore down'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await POST(postReq({ project_id: 'p1' }))
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'Internal error' })
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(JSON.parse(errorSpy.mock.calls[0][0] as string)).toEqual({
        event: 'round_draft_route_failed',
        project_id: 'p1',
        error: 'firestore down',
      })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('returns a pending draft with 200', async () => {
    mockDraftRound.mockResolvedValue({
      status: 200,
      body: { draft_id: 'd1', state: 'pending', reused: false },
    })
    const res = await POST(postReq({ project_id: 'p1' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ draft_id: 'd1', state: 'pending', reused: false })
  })
})

describe('GET /api/rounds/[id]', () => {
  it('answers 404 for an unknown draft', async () => {
    mockDraftGet.mockResolvedValue({ exists: false })
    const res = await GET(getReq(), params('nope'))
    expect(res.status).toBe(404)
  })

  it('answers 403 for someone who is not an owner of the draft\'s project', async () => {
    mockDraftGet.mockResolvedValue({
      exists: true,
      id: 'draft-1',
      data: () => ({ project_id: 'p1', state: 'pending' }),
    })
    mockGetProjectRole.mockResolvedValue(null)
    const res = await GET(getReq(), params('draft-1'))
    expect(res.status).toBe(403)
    // The role is read for the draft's own project, not one the caller names.
    expect(mockGetProjectRole.mock.calls[0][1]).toBe('p1')
  })

  it('answers 403 for a builder', async () => {
    mockDraftGet.mockResolvedValue({
      exists: true,
      id: 'draft-1',
      data: () => ({ project_id: 'p1', state: 'pending' }),
    })
    mockGetProjectRole.mockResolvedValue('builder')
    const res = await GET(getReq(), params('draft-1'))
    expect(res.status).toBe(403)
  })

  it('returns the draft with its id to an owner', async () => {
    mockDraftGet.mockResolvedValue({
      exists: true,
      id: 'draft-1',
      data: () => ({ project_id: 'p1', state: 'pending', payload: '{}' }),
    })
    const res = await GET(getReq(), params('draft-1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      draft: { id: 'draft-1', project_id: 'p1', state: 'pending', payload: '{}' },
    })
    expect(mockDraftGet).toHaveBeenCalledWith('round_drafts', 'draft-1')
  })
})
