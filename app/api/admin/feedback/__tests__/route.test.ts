import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { GET } from '../route'

// =============================================================================
// Tests for GET /api/admin/feedback (list with optional filters).
// Filters: ?projectId=...&status=open|closed&type=... project_id is a Firestore
// filter; status, type, spam and archived are applied in memory.
// =============================================================================

const mockGetAuthenticatedUser = vi.fn()
const mockHasSystemRole = vi.fn()

type WhereCall = { field: string; op: string; value: unknown }
let whereCalls: WhereCall[] = []
let orderByCall: { field: string; dir: string } | null = null
const mockGet = vi.fn()

function chain() {
  return {
    where(field: string, op: string, value: unknown) {
      whereCalls.push({ field, op, value })
      return chain()
    },
    orderBy(field: string, dir: string) {
      orderByCall = { field, dir }
      return chain()
    },
    get: mockGet,
  }
}

vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: (req: Request) => mockGetAuthenticatedUser(req),
  hasSystemRole: (auth: unknown, role: string) => mockHasSystemRole(auth, role),
  getAdminDb: () => ({
    collection: () => chain(),
  }),
}))

const mockFindAppBySlug = vi.fn()
vi.mock('@/lib/api/apps', () => ({
  findAppBySlug: (...args: unknown[]) => mockFindAppBySlug(...args),
}))

const mockRequireFeedbackAccess = vi.fn()
vi.mock('@/lib/api/feedback-access', () => ({
  requireFeedbackAccess: (...args: unknown[]) => mockRequireFeedbackAccess(...args),
}))

const adminAuth = { uid: 'u1', email: 'admin@x.com', systemRoles: ['admin'], error: null }

beforeEach(() => {
  vi.clearAllMocks()
  whereCalls = []
  orderByCall = null
  mockGetAuthenticatedUser.mockResolvedValue(adminAuth)
  mockHasSystemRole.mockReturnValue(true)
  mockRequireFeedbackAccess.mockResolvedValue(null)
  mockFindAppBySlug.mockResolvedValue(null)
})

function makeReq(qs = '') {
  return new Request(`http://localhost/api/admin/feedback${qs}`)
}

describe('GET /api/admin/feedback', () => {
  it('returns 401 when unauthenticated', async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce({
      error: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    })
    const res = await GET(makeReq())
    expect(res.status).toBe(401)
  })

  it('returns 403 for a non-admin who names no app', async () => {
    mockHasSystemRole.mockReturnValue(false)
    const res = await GET(makeReq())
    expect(res.status).toBe(403)
    expect(mockRequireFeedbackAccess).not.toHaveBeenCalled()
  })

  it('returns 403 for a non-admin without access to the app', async () => {
    mockHasSystemRole.mockReturnValue(false)
    mockRequireFeedbackAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(makeReq('?projectId=byside'))
    expect(res.status).toBe(403)
    expect(mockGet).not.toHaveBeenCalled()
  })

  it('lists an app\'s feedback for a non-admin collaborator', async () => {
    mockHasSystemRole.mockReturnValue(false)
    mockFindAppBySlug.mockResolvedValue({ slug: 'byside', legacy_slugs: ['old-byside'] })
    mockGet.mockResolvedValue({ docs: [] })
    const res = await GET(makeReq('?projectId=byside'))
    expect(res.status).toBe(200)
    expect(mockRequireFeedbackAccess).toHaveBeenCalledWith(expect.anything(), 'byside')
    expect(whereCalls).toContainEqual({ field: 'project_id', op: '==', value: 'old-byside' })
  })

  it('returns all feedback ordered by created_at desc when no filters', async () => {
    mockGet.mockResolvedValueOnce({
      docs: [
        { id: 'f1', data: () => ({ project_id: 'p1', type: 'bug', status: 'new' }) },
        { id: 'f2', data: () => ({ project_id: 'p2', type: 'idea', status: 'new' }) },
      ],
    })
    const res = await GET(makeReq())
    expect(res.status).toBe(200)
    const rows = await res.json()
    expect(rows).toHaveLength(2)
    expect(whereCalls).toEqual([])
    expect(orderByCall).toEqual({ field: 'created_at', dir: 'desc' })
  })

  it('filters by projectId', async () => {
    mockGet.mockResolvedValueOnce({ docs: [] })
    await GET(makeReq('?projectId=sample-cafe'))
    expect(whereCalls).toContainEqual({ field: 'project_id', op: '==', value: 'sample-cafe' })
  })

  it('filters by status in memory, with no Firestore status filter', async () => {
    const docs = () => ({
      docs: [
        { id: 's-new', data: () => ({ status: 'new' }) },
        { id: 's-ack', data: () => ({ status: 'acknowledged' }) },
        { id: 's-prog', data: () => ({ status: 'in_progress' }) },
        { id: 's-done', data: () => ({ status: 'done' }) },
        { id: 's-wont', data: () => ({ status: 'wontfix' }) },
        { id: 's-open', data: () => ({ status: 'open' }) },
        { id: 's-closed', data: () => ({ status: 'closed' }) },
        { id: 's-none', data: () => ({}) },
      ],
    })
    mockGet.mockResolvedValueOnce(docs())
    const open = await (await GET(makeReq('?status=open'))).json()
    expect(open.map((r: { id: string }) => r.id)).toEqual(['s-new', 's-ack', 's-prog', 's-open', 's-none'])
    expect(open.every((r: { status: string }) => r.status === 'open')).toBe(true)
    expect(whereCalls.find((w) => w.field === 'status')).toBeUndefined()

    mockGet.mockResolvedValueOnce(docs())
    const closed = await (await GET(makeReq('?status=closed'))).json()
    expect(closed.map((r: { id: string }) => r.id)).toEqual(['s-done', 's-wont', 's-closed'])
    expect(closed.every((r: { status: string }) => r.status === 'closed')).toBe(true)
  })

  it('maps old stored values in the default view', async () => {
    mockGet.mockResolvedValueOnce({
      docs: [
        { id: 'a', data: () => ({ status: 'new' }) },
        { id: 'b', data: () => ({ status: 'done' }) },
        { id: 'c', data: () => ({ status: 'wontfix' }) },
      ],
    })
    const rows = await (await GET(makeReq())).json()
    expect(rows.map((r: { status: string }) => r.status)).toEqual(['open', 'closed', 'closed'])
  })

  it('rejects invalid status, old values included', async () => {
    for (const status of ['banana', 'new', 'acknowledged', 'in_progress', 'done', 'wontfix', 'spam']) {
      const res = await GET(makeReq(`?status=${status}`))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'Invalid status' })
    }
  })

  it('filters by type in memory (no Firestore where clause)', async () => {
    mockGet.mockResolvedValueOnce({
      docs: [
        { id: 'f1', data: () => ({ type: 'bug', status: 'new' }) },
        { id: 'f2', data: () => ({ type: 'idea', status: 'new' }) },
        { id: 'f3', data: () => ({ type: 'bug', status: 'new' }) },
      ],
    })
    const res = await GET(makeReq('?type=bug'))
    const rows = await res.json()
    expect(rows).toHaveLength(2)
    expect(whereCalls.find((w) => w.field === 'type')).toBeUndefined()
  })

  it('composes projectId + status: only project_id goes to Firestore', async () => {
    mockGet.mockResolvedValueOnce({ docs: [] })
    await GET(makeReq('?projectId=sample-cafe&status=open'))
    expect(whereCalls).toContainEqual({ field: 'project_id', op: '==', value: 'sample-cafe' })
    expect(whereCalls.find((w) => w.field === 'status')).toBeUndefined()
  })

  // A row still stored as spam (before the #281 backfill archives it) is hidden
  // from the default view.
  it('hides spam rows from the default view (in memory)', async () => {
    mockGet.mockResolvedValueOnce({
      docs: [
        { id: 'f1', data: () => ({ type: 'bug', status: 'new' }) },
        { id: 'f2', data: () => ({ type: 'idea', status: 'spam' }) },
        { id: 'f3', data: () => ({ type: 'bug', status: 'done' }) },
      ],
    })
    const res = await GET(makeReq())
    const rows = await res.json()
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['f1', 'f3'])
    expect(rows.map((r: { status: string }) => r.status)).toEqual(['open', 'closed'])
  })

  it('shows a legacy spam row as closed under include_archived', async () => {
    const docs = () => ({
      docs: [
        { id: 'f1', data: () => ({ status: 'new' }) },
        { id: 'f2', data: () => ({ status: 'spam' }) },
      ],
    })
    mockGet.mockResolvedValueOnce(docs())
    const all = await (await GET(makeReq('?include_archived=1'))).json()
    expect(all.map((r: { id: string }) => r.id)).toEqual(['f1', 'f2'])
    expect(all[1].status).toBe('closed')

    mockGet.mockResolvedValueOnce(docs())
    const closed = await (await GET(makeReq('?status=closed&include_archived=1'))).json()
    expect(closed.map((r: { id: string }) => r.id)).toEqual(['f2'])

    mockGet.mockResolvedValueOnce(docs())
    const hidden = await (await GET(makeReq('?status=closed'))).json()
    expect(hidden).toEqual([])
  })

  it('projectId filter also returns rows stored under that app’s legacy slug', async () => {
    mockFindAppBySlug.mockResolvedValueOnce({ id: 'byside', slug: 'byside', legacy_slugs: ['byside-old-brief'] })
    mockGet
      .mockResolvedValueOnce({
        docs: [{ id: 'new1', data: () => ({ project_id: 'byside', type: 'bug', status: 'new', created_at: '2026-10-29T10:00:00Z' }) }],
      })
      .mockResolvedValueOnce({
        docs: [
          { id: 'old1', data: () => ({ project_id: 'byside-old-brief', type: 'bug', status: 'new', created_at: '2026-10-30T10:00:00Z' }) },
          { id: 'old0', data: () => ({ project_id: 'byside-old-brief', type: 'bug', status: 'new', created_at: '2026-10-01T10:00:00Z' }) },
        ],
      })
    const res = await GET(makeReq('?projectId=byside-old-brief'))
    const rows = await res.json()
    expect(whereCalls).toContainEqual({ field: 'project_id', op: '==', value: 'byside' })
    expect(whereCalls).toContainEqual({ field: 'project_id', op: '==', value: 'byside-old-brief' })
    // merged newest first
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['old1', 'new1', 'old0'])
  })

  describe('archived rows', () => {
    const docs = () => ({
      docs: [
        { id: 'f1', data: () => ({ type: 'bug', status: 'new' }) },
        { id: 'f2', data: () => ({ type: 'bug', status: 'new', archived_at: '2026-11-01T00:00:00.000Z' }) },
      ],
    })

    it('hides archived rows by default', async () => {
      mockGet.mockResolvedValueOnce(docs())
      const rows = await (await GET(makeReq())).json()
      expect(rows.map((r: { id: string }) => r.id)).toEqual(['f1'])
    })

    it('keeps archived rows with include_archived=1', async () => {
      mockGet.mockResolvedValueOnce(docs())
      const rows = await (await GET(makeReq('?include_archived=1'))).json()
      expect(rows.map((r: { id: string }) => r.id)).toEqual(['f1', 'f2'])
    })

    it('still hides archived rows under a status filter', async () => {
      mockGet.mockResolvedValueOnce(docs())
      const rows = await (await GET(makeReq('?status=open'))).json()
      expect(rows.map((r: { id: string }) => r.id)).toEqual(['f1'])
    })
  })
})
