import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { PATCH, DELETE } from '../route'

// =============================================================================
// Tests for PATCH /api/admin/feedback/[id].
// Updates status / internal_notes / github_issue_url / archived. Never emails the submitter (#281).
// =============================================================================

const mockGetAuthenticatedUser = vi.fn()
const mockHasSystemRole = vi.fn()
const mockDocGet = vi.fn()
const mockDocDelete = vi.fn(async () => undefined)
const mockReplyDelete = vi.fn(async () => undefined)
const mockRepliesGet = vi.fn()
const mockUpdate = vi.fn<(patch: Record<string, unknown>) => Promise<void>>(async () => undefined)
const mockResendSend = vi.fn<(payload: Record<string, unknown>) => Promise<{ id: string }>>(
  async () => ({ id: 'email-1' })
)

vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: (req: Request) => mockGetAuthenticatedUser(req),
  hasSystemRole: (auth: unknown, role: string) => mockHasSystemRole(auth, role),
  getAdminDb: () => ({
    collection: () => ({
      doc: () => ({
        get: mockDocGet,
        update: mockUpdate,
        delete: mockDocDelete,
        collection: () => ({ get: mockRepliesGet }),
      }),
    }),
  }),
}))

const mockRequireFeedbackAccess = vi.fn()
vi.mock('@/lib/api/feedback-access', () => ({
  requireFeedbackAccess: (...args: unknown[]) => mockRequireFeedbackAccess(...args),
}))

vi.mock('resend', () => ({
  Resend: vi.fn(() => ({ emails: { send: mockResendSend } })),
}))

const adminAuth = { uid: 'u1', email: 'admin@x.com', systemRoles: ['admin'], error: null }

function makeReq(body: Record<string, unknown>) {
  return new Request('http://localhost/api/admin/feedback/abc', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const params = Promise.resolve({ id: 'abc' })

beforeEach(() => {
  vi.clearAllMocks()
  mockGetAuthenticatedUser.mockResolvedValue(adminAuth)
  mockHasSystemRole.mockReturnValue(true)
  mockRequireFeedbackAccess.mockResolvedValue(null)
  mockRepliesGet.mockResolvedValue({
    docs: [{ ref: { delete: mockReplyDelete } }, { ref: { delete: mockReplyDelete } }],
  })
  mockDocGet.mockResolvedValue({
    exists: true,
    data: () => ({
      project_id: 'sample-cafe',
      type: 'bug',
      body: 'Footer link broken',
      status: 'new',
      submitter_email: 'sam@example.com',
    }),
  })
})

describe('PATCH /api/admin/feedback/[id]', () => {
  it('returns 401 when unauthenticated', async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce({
      error: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    })
    const res = await PATCH(makeReq({ status: 'closed' }), { params })
    expect(res.status).toBe(401)
  })

  it('returns 403 for a non-admin without access to the row\'s app', async () => {
    mockHasSystemRole.mockReturnValue(false)
    mockRequireFeedbackAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await PATCH(makeReq({ status: 'closed' }), { params })
    expect(res.status).toBe(403)
    expect(mockRequireFeedbackAccess).toHaveBeenCalledWith(expect.anything(), 'sample-cafe')
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('lets a non-admin collaborator on the row\'s app update it', async () => {
    mockHasSystemRole.mockReturnValue(false)
    const res = await PATCH(makeReq({ status: 'closed' }), { params })
    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledOnce()
  })

  it('returns 404 (not 403) for a missing row, even for a non-admin', async () => {
    mockHasSystemRole.mockReturnValue(false)
    mockDocGet.mockResolvedValueOnce({ exists: false, data: () => undefined })
    const res = await PATCH(makeReq({ status: 'closed' }), { params })
    expect(res.status).toBe(404)
  })

  it('returns 404 when the doc does not exist', async () => {
    mockDocGet.mockResolvedValueOnce({ exists: false, data: () => undefined })
    const res = await PATCH(makeReq({ status: 'closed' }), { params })
    expect(res.status).toBe(404)
  })

  it('never emails the submitter, whatever the status change', async () => {
    for (const status of ['closed', 'open']) {
      mockUpdate.mockClear()
      const res = await PATCH(makeReq({ status }), { params })
      expect(res.status).toBe(200)
      expect(mockUpdate).toHaveBeenCalledOnce()
      expect(mockUpdate.mock.calls[0][0].status).toBe(status)
    }
    expect(mockResendSend).not.toHaveBeenCalled()
  })

  it('accepts open and closed', async () => {
    const closed = await PATCH(makeReq({ status: 'closed' }), { params })
    expect(closed.status).toBe(200)
    expect(mockUpdate.mock.calls[0][0].status).toBe('closed')
    const open = await PATCH(makeReq({ status: 'open' }), { params })
    expect(open.status).toBe(200)
    expect(mockUpdate.mock.calls[1][0].status).toBe('open')
  })

  it('rejects invalid status', async () => {
    const res = await PATCH(makeReq({ status: 'banana' }), { params })
    expect(res.status).toBe(400)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('rejects every old status value', async () => {
    for (const status of ['new', 'acknowledged', 'in_progress', 'done', 'wontfix', 'spam']) {
      const res = await PATCH(makeReq({ status }), { params })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'Invalid status' })
    }
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('answers the mapped status when the stored value is old', async () => {
    const stored = (status: string) => ({
      exists: true,
      data: () => ({ project_id: 'sample-cafe', type: 'bug', body: 'x', status }),
    })
    mockDocGet.mockResolvedValueOnce(stored('acknowledged'))
    const a = await PATCH(makeReq({ internal_notes: 'x' }), { params })
    expect((await a.json()).status).toBe('open')

    mockDocGet.mockResolvedValueOnce(stored('done'))
    const b = await PATCH(makeReq({ archived: true }), { params })
    expect((await b.json()).status).toBe('closed')
  })

  describe('legacy spam rows the backfill has not reached', () => {
    const stored = (extra: Record<string, unknown> = {}) => ({
      exists: true,
      data: () => ({ project_id: 'sample-cafe', type: 'bug', body: 'x', status: 'spam', ...extra }),
    })

    it('archives a stored spam row on a save that does not mention archived', async () => {
      mockDocGet.mockResolvedValueOnce(stored())
      const res = await PATCH(makeReq({ internal_notes: 'x', status: 'closed' }), { params })
      expect(res.status).toBe(200)
      expect(typeof mockUpdate.mock.calls[0][0].archived_at).toBe('string')
    })

    it('lets an explicit archived: false win and writes closed so the row shows', async () => {
      mockDocGet.mockResolvedValueOnce(stored())
      const res = await PATCH(makeReq({ archived: false }), { params })
      expect(res.status).toBe(200)
      const patch = mockUpdate.mock.calls[0][0]
      expect(patch.archived_at).toBeNull()
      expect(patch.status).toBe('closed')
    })

    it('does not archive a stored spam row that the save reopens', async () => {
      mockDocGet.mockResolvedValueOnce(stored())
      const res = await PATCH(makeReq({ status: 'open' }), { params })
      expect(res.status).toBe(200)
      const patch = mockUpdate.mock.calls[0][0]
      expect(patch.status).toBe('open')
      expect('archived_at' in patch).toBe(false)
    })

    it('does not add archived_at for a row that is not spam', async () => {
      mockDocGet.mockResolvedValueOnce(stored({ status: 'done' }))
      const res = await PATCH(makeReq({ status: 'closed' }), { params })
      expect(res.status).toBe(200)
      expect('archived_at' in mockUpdate.mock.calls[0][0]).toBe(false)
    })
  })

  it('updates internal_notes and github_issue_url without sending email', async () => {
    const res = await PATCH(
      makeReq({ internal_notes: 'Talked to Sam', github_issue_url: 'https://github.com/x/y/issues/1' }),
      { params }
    )
    expect(res.status).toBe(200)
    const patch = mockUpdate.mock.calls[0][0]
    expect(patch.internal_notes).toBe('Talked to Sam')
    expect(patch.github_issue_url).toBe('https://github.com/x/y/issues/1')
    expect(mockResendSend).not.toHaveBeenCalled()
  })

  it('rejects a github_issue_url that is not https://github.com/, even for an admin', async () => {
    for (const u of ['javascript:alert(1)', 'http://github.com/x/y/issues/1', 'https://evil.com/github.com/']) {
      const res = await PATCH(makeReq({ github_issue_url: u }), { params })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'github_issue_url must be a https://github.com/ URL' })
    }
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('allows clearing github_issue_url with null', async () => {
    const res = await PATCH(makeReq({ github_issue_url: null }), { params })
    expect(res.status).toBe(200)
    expect(mockUpdate.mock.calls[0][0].github_issue_url).toBeNull()
  })

  it('allows clearing internal_notes with null', async () => {
    const res = await PATCH(makeReq({ internal_notes: null }), { params })
    expect(res.status).toBe(200)
    const patch = mockUpdate.mock.calls[0][0]
    expect(patch.internal_notes).toBeNull()
  })

  it('rejects non-string non-null internal_notes', async () => {
    const res = await PATCH(makeReq({ internal_notes: 123 }), { params })
    expect(res.status).toBe(400)
  })
})

describe('PATCH archived', () => {
  it('archives with an ISO UTC timestamp', async () => {
    const res = await PATCH(makeReq({ archived: true }), { params })
    expect(res.status).toBe(200)
    expect(mockUpdate.mock.calls[0][0].archived_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/)
  })

  it('unarchives with null', async () => {
    const res = await PATCH(makeReq({ archived: false }), { params })
    expect(res.status).toBe(200)
    expect(mockUpdate.mock.calls[0][0].archived_at).toBeNull()
  })

  it('rejects a non-boolean archived', async () => {
    const res = await PATCH(makeReq({ archived: 'yes' }), { params })
    expect(res.status).toBe(400)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('lets a collaborator archive', async () => {
    mockHasSystemRole.mockReturnValue(false)
    const res = await PATCH(makeReq({ archived: true }), { params })
    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledOnce()
  })
})

describe('DELETE /api/admin/feedback/[id]', () => {
  const delReq = () => new Request('http://localhost/api/admin/feedback/abc', { method: 'DELETE' })

  it('returns 401 when unauthenticated', async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce({
      error: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    })
    const res = await DELETE(delReq(), { params })
    expect(res.status).toBe(401)
    expect(mockDocDelete).not.toHaveBeenCalled()
  })

  it('returns 403 for a non-admin before reading anything', async () => {
    mockHasSystemRole.mockReturnValue(false)
    const res = await DELETE(delReq(), { params })
    expect(res.status).toBe(403)
    expect(mockDocGet).not.toHaveBeenCalled()
    expect(mockDocDelete).not.toHaveBeenCalled()
    expect(mockReplyDelete).not.toHaveBeenCalled()
  })

  it('returns 404 for a missing row', async () => {
    mockDocGet.mockResolvedValueOnce({ exists: false, data: () => undefined })
    const res = await DELETE(delReq(), { params })
    expect(res.status).toBe(404)
    expect(mockDocDelete).not.toHaveBeenCalled()
  })

  it('deletes replies and the row for an admin', async () => {
    const res = await DELETE(delReq(), { params })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ id: 'abc', deleted: true })
    expect(mockReplyDelete).toHaveBeenCalledTimes(2)
    expect(mockDocDelete).toHaveBeenCalledOnce()
  })
})
