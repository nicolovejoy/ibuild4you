import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { POST } from '../route'
import { GET } from '../[id]/route'
import { POST as APPROVE } from '../[id]/approve/route'
import { POST as DISMISS } from '../[id]/dismiss/route'
import { getAuthenticatedUser } from '@/lib/api/firebase-server-helpers'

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
const mockApproveRound = vi.fn()
vi.mock('@/lib/rounds/approve', () => ({
  approveRound: (...args: unknown[]) => mockApproveRound(...args),
}))
const mockDismissRound = vi.fn()
vi.mock('@/lib/rounds/pending', () => ({
  dismissRound: (...args: unknown[]) => mockDismissRound(...args),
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

  it("answers 403 for someone who is not an owner of the draft's project", async () => {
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
    mockDraftGet.mockImplementation(async (name: string) =>
      name === 'round_drafts'
        ? {
            exists: true,
            id: 'draft-1',
            data: () => ({ project_id: 'p1', state: 'pending', payload: '{}' }),
          }
        : { exists: true, data: () => ({ slug: 'shapes', title: 'Shapes' }) }
    )
    const res = await GET(getReq(), params('draft-1'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      draft: { id: 'draft-1', project_id: 'p1', state: 'pending', payload: '{}' },
    })
    expect(mockDraftGet).toHaveBeenCalledWith('round_drafts', 'draft-1')
  })

  it("returns the project's slug, title and maker name", async () => {
    mockDraftGet.mockImplementation(async (name: string) =>
      name === 'round_drafts'
        ? { exists: true, id: 'draft-1', data: () => ({ project_id: 'p1', state: 'pending' }) }
        : {
            exists: true,
            data: () => ({
              slug: 'l6-shapes',
              title: 'L6 shapes',
              requester_first_name: 'Danny',
              requester_email: 'danny@example.com',
            }),
          }
    )
    const res = await GET(getReq(), params('draft-1'))
    const body = await res.json()
    expect(body.project).toEqual({
      slug: 'l6-shapes',
      title: 'L6 shapes',
      requester_first_name: 'Danny',
    })
    expect(mockDraftGet).toHaveBeenCalledWith('projects', 'p1')
  })

  it('gives a builder who is not an owner no project either', async () => {
    mockDraftGet.mockResolvedValue({
      exists: true,
      id: 'draft-1',
      data: () => ({ project_id: 'p1', state: 'pending' }),
    })
    mockGetProjectRole.mockResolvedValue('builder')
    const res = await GET(getReq(), params('draft-1'))
    expect(await res.json()).toEqual({ error: 'Forbidden' })
  })
})

// approve and dismiss share one shape: auth, read the draft, owner of its own
// project, then the lib function.
const writeRoutes = [
  { name: 'approve', handler: APPROVE, lib: mockApproveRound },
  { name: 'dismiss', handler: DISMISS, lib: mockDismissRound },
]
const postDraftReq = (name: string) =>
  new Request(`http://localhost/api/rounds/draft-1/${name}`, { method: 'POST' })
const draftSnap = { exists: true, id: 'draft-1', data: () => ({ project_id: 'p1' }) }

describe.each(writeRoutes)('POST /api/rounds/[id]/$name', ({ name, handler, lib }) => {
  beforeEach(() => {
    mockDraftGet.mockResolvedValue(draftSnap)
  })

  it('401 without a token', async () => {
    vi.mocked(getAuthenticatedUser).mockResolvedValueOnce({
      error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    } as never)
    const res = await handler(postDraftReq(name), params('draft-1'))
    expect(res.status).toBe(401)
    expect(lib).not.toHaveBeenCalled()
  })

  it('404 for an unknown draft', async () => {
    mockDraftGet.mockResolvedValue({ exists: false })
    const res = await handler(postDraftReq(name), params('nope'))
    expect(res.status).toBe(404)
    expect(lib).not.toHaveBeenCalled()
  })

  it('403 for a builder who is not an owner', async () => {
    mockGetProjectRole.mockResolvedValue('builder')
    const res = await handler(postDraftReq(name), params('draft-1'))
    expect(res.status).toBe(403)
    expect(lib).not.toHaveBeenCalled()
    // The role is read for the draft's own project.
    expect(mockGetProjectRole.mock.calls[0][1]).toBe('p1')
  })

  it('passes the lib answer through', async () => {
    lib.mockResolvedValue({ status: 409, body: { error: 'in_progress' } })
    const res = await handler(postDraftReq(name), params('draft-1'))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'in_progress' })
  })

  it('calls the lib function on the draft in the URL', async () => {
    lib.mockResolvedValue({ status: 200, body: { draft_id: 'draft-1' } })
    await handler(postDraftReq(name), params('draft-1'))
    expect(lib).toHaveBeenCalledTimes(1)
    expect(lib.mock.calls[0][0]).toBe(fakeDb)
    expect(lib.mock.calls[0][1]).toBe('draft-1')
  })
})

describe('POST /api/rounds/[id]/approve', () => {
  it("the approver is the caller's email", async () => {
    mockDraftGet.mockResolvedValue(draftSnap)
    mockApproveRound.mockResolvedValue({ status: 200, body: { draft_id: 'draft-1' } })
    await APPROVE(postDraftReq('approve'), params('draft-1'))
    const opts = mockApproveRound.mock.calls[0][2]
    expect(opts.approverEmail).toBe('owner@example.com')
    expect(opts.now).toBeInstanceOf(Date)
  })
})

describe('POST /api/rounds/[id]/approve when it throws', () => {
  it('500 when approveRound throws', async () => {
    mockDraftGet.mockResolvedValue(draftSnap)
    mockApproveRound.mockRejectedValue(new Error('firestore down'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await APPROVE(postDraftReq('approve'), params('draft-1'))
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'Internal error' })
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(JSON.parse(errorSpy.mock.calls[0][0] as string)).toEqual({
        event: 'round_approve_failed',
        project_id: 'p1',
        draft_id: 'draft-1',
        code: 'route_threw',
        message: 'firestore down',
      })
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('POST /api/rounds/[id]/dismiss when it throws', () => {
  it('500 and one log line when dismissRound throws', async () => {
    mockDraftGet.mockResolvedValue(draftSnap)
    mockDismissRound.mockRejectedValue(new Error('firestore down'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await DISMISS(postDraftReq('dismiss'), params('draft-1'))
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'Internal error' })
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(JSON.parse(errorSpy.mock.calls[0][0] as string)).toEqual({
        event: 'round_draft_dismiss_failed',
        project_id: 'p1',
        draft_id: 'draft-1',
        message: 'firestore down',
      })
    } finally {
      errorSpy.mockRestore()
    }
  })
})
