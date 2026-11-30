import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextResponse } from 'next/server'
import { POST } from '../route'
import * as route from '../route'
import { copy } from '@/lib/copy'

const mockGetAuthenticatedUser = vi.fn()
const mockHasSystemRole = vi.fn()
const mockDocGet = vi.fn()
const mockDocUpdate = vi.fn<(patch: Record<string, unknown>) => Promise<void>>(async () => undefined)
const mockTxUpdate = vi.fn<(patch: Record<string, unknown>) => void>()
// The stored row, shared by the plain read, the transaction and ref.update.
let txRow: Record<string, unknown>
// When true, the transaction's read finds no row (deleted between read and claim).
let txGone = false
let txChain: Promise<unknown> = Promise.resolve()
function runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
  const run = txChain.then(() =>
    fn({
      get: async () => ({ exists: !txGone, data: () => ({ ...txRow }) }),
      update: (_ref: unknown, patch: Record<string, unknown>) => {
        mockTxUpdate(patch)
        Object.assign(txRow, patch)
      },
    })
  )
  txChain = run.catch(() => {})
  return run
}
const mockAppDocGet = vi.fn()
const mockAppLegacyGet = vi.fn()
const mockCollectionNames: string[] = []

vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: (req: Request) => mockGetAuthenticatedUser(req),
  hasSystemRole: (auth: unknown, role: string) => mockHasSystemRole(auth, role),
  getAdminDb: () => ({
    runTransaction,
    collection: (name: string) => {
      if (name === 'feedback') {
        return { doc: () => ({ get: mockDocGet, update: mockDocUpdate }) }
      }
      mockCollectionNames.push(name)
      // 'apps': direct doc lookup, then legacy_slugs array-contains
      return {
        doc: () => ({ get: mockAppDocGet }),
        where: () => ({ limit: () => ({ get: mockAppLegacyGet }) }),
      }
    },
  }),
}))

const mockRequireFeedbackAccess = vi.fn()
vi.mock('@/lib/api/feedback-access', () => ({
  requireFeedbackAccess: (...args: unknown[]) => mockRequireFeedbackAccess(...args),
}))

const adminAuth = { uid: 'u1', email: 'admin@x.com', systemRoles: ['admin'], error: null }
const params = Promise.resolve({ id: 'fb_1' })

function makeReq() {
  return new Request('http://localhost/api/admin/feedback/fb_1/to-github', { method: 'POST' })
}

const baseFeedback = {
  project_id: 'sample-cafe',
  type: 'bug' as const,
  body: 'Footer link broken',
  submitter_email: 'sam@example.com',
  submitter_uid: null,
  page_url: 'https://samplecafe.com/menu',
  user_agent: 'UA',
  viewport: '375x812',
  status: 'open' as const,
  internal_notes: null,
  github_issue_url: null,
  created_at: '2026-05-13T18:00:00.000Z',
  updated_at: '2026-05-13T18:00:00.000Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.GITHUB_TOKEN = 'test-token'
  mockGetAuthenticatedUser.mockResolvedValue(adminAuth)
  mockHasSystemRole.mockReturnValue(true)
  mockRequireFeedbackAccess.mockResolvedValue(null)
  txRow = { ...baseFeedback }
  txGone = false
  txChain = Promise.resolve()
  mockDocGet.mockImplementation(async () => ({ exists: true, data: () => ({ ...txRow }) }))
  mockDocUpdate.mockImplementation(async (patch) => {
    Object.assign(txRow, patch)
  })
  mockCollectionNames.length = 0
  mockAppDocGet.mockResolvedValue({
    exists: true,
    id: 'sample-cafe',
    data: () => ({ name: 'Sample Cafe', github_repo: 'nicolovejoy/sample-cafe' }),
  })
  mockAppLegacyGet.mockResolvedValue({ empty: true, docs: [] })
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(
      JSON.stringify({ number: 7, html_url: 'https://github.com/nicolovejoy/sample-cafe/issues/7' }),
      { status: 201 }
    )
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.GITHUB_TOKEN
})

describe('POST /api/admin/feedback/[id]/to-github', () => {
  it('returns 401 when unauthenticated', async () => {
    mockGetAuthenticatedUser.mockResolvedValueOnce({
      error: new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(401)
  })

  it('returns 403 for a non-admin without access to the row\'s app', async () => {
    mockHasSystemRole.mockReturnValue(false)
    mockRequireFeedbackAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(403)
    expect(mockRequireFeedbackAccess).toHaveBeenCalledWith(expect.anything(), 'sample-cafe')
    expect(mockDocUpdate).not.toHaveBeenCalled()
    expect(mockTxUpdate).not.toHaveBeenCalled()
  })

  it('lets a non-admin collaborator on the row\'s app file the issue', async () => {
    mockHasSystemRole.mockReturnValue(false)
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    expect(mockDocUpdate).toHaveBeenCalledOnce()
  })

  it('returns 500 when GITHUB_TOKEN is missing', async () => {
    delete process.env.GITHUB_TOKEN
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(500)
    expect((await res.json()).code).toBe('no_token')
  })

  it('returns 404 when feedback does not exist', async () => {
    mockDocGet.mockResolvedValueOnce({ exists: false, data: () => undefined })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('not_found')
  })

  it('is idempotent — returns existing url without hitting GitHub', async () => {
    mockDocGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ ...baseFeedback, github_issue_url: 'https://github.com/x/y/issues/1' }),
    })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.github_issue_url).toBe('https://github.com/x/y/issues/1')
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(mockDocUpdate).not.toHaveBeenCalled()
  })

  it('answers the mapped status when the stored value is old', async () => {
    mockDocGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ ...baseFeedback, status: 'acknowledged' }),
    })
    const created = await POST(makeReq(), { params })
    expect(created.status).toBe(200)
    expect((await created.json()).status).toBe('open')

    vi.mocked(globalThis.fetch).mockClear()
    mockDocGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ ...baseFeedback, status: 'done', github_issue_url: 'https://github.com/x/y/issues/1' }),
    })
    const idempotent = await POST(makeReq(), { params })
    expect((await idempotent.json()).status).toBe('closed')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('404 Unknown app when no app matches the feedback slug', async () => {
    mockAppDocGet.mockResolvedValueOnce({ exists: false, data: () => undefined })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(404)
    const body = await res.json()
    expect(body.error).toBe('Unknown app')
    expect(body.code).toBe('unknown_app')
  })

  it('400 when the app has no github_repo', async () => {
    mockAppDocGet.mockResolvedValueOnce({ exists: true, id: 'sample-cafe', data: () => ({ name: 'X' }) })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('App has no github_repo set')
    expect(body.code).toBe('no_repo')
    // Never falls through to a projects lookup (would 500/404 for app-only slugs).
    expect(mockCollectionNames).not.toContain('projects')
  })

  it('resolves a legacy slug stored on older feedback rows', async () => {
    mockAppDocGet.mockResolvedValueOnce({ exists: false, data: () => undefined })
    mockAppLegacyGet.mockResolvedValueOnce({
      empty: false,
      docs: [{ id: 'sample-cafe', data: () => ({ name: 'Sample Cafe', github_repo: 'nicolovejoy/sample-cafe' }) }],
    })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
  })

  it('issue title uses apps.name', async () => {
    mockAppDocGet.mockResolvedValueOnce({
      exists: true,
      id: 'sample-cafe',
      data: () => ({ name: 'The Sample Cafe App', github_repo: 'nicolovejoy/sample-cafe' }),
    })
    await POST(makeReq(), { params })
    const [, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(init.body as string).body).toContain('The Sample Cafe App')
  })

  it('returns 400 when github_repo is malformed', async () => {
    mockAppDocGet.mockResolvedValueOnce({
      exists: true,
      id: 'sample-cafe',
      data: () => ({ name: 'X', github_repo: 'not-a-repo' }),
    })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('bad_repo')
  })

  it('creates the issue, persists the url, and returns the updated feedback', async () => {
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.github_issue_url).toBe('https://github.com/nicolovejoy/sample-cafe/issues/7')

    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.github.com/repos/nicolovejoy/sample-cafe/issues')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer test-token')
    const body = JSON.parse(init.body as string)
    expect(body.title).toContain('[bug]')
    expect(body.labels).toEqual(['feedback', 'bug'])

    expect(mockDocUpdate).toHaveBeenCalledOnce()
    const patch = mockDocUpdate.mock.calls[0][0]
    expect(patch.github_issue_url).toBe('https://github.com/nicolovejoy/sample-cafe/issues/7')
    expect(patch.github_issue_claim_at).toBeNull()
  })

  it('returns 502 when the GitHub API call fails', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 })
    )
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(502)
    const data = await res.json()
    expect(data.error).toContain('Bad credentials')
    expect(data.code).toBe('github_failed')
    expect(mockDocUpdate).toHaveBeenCalledOnce()
    expect(mockDocUpdate).toHaveBeenCalledWith({ github_issue_claim_at: null })
    expect(txRow.github_issue_claim_at).toBeNull()
  })

  it('has no GET handler', () => {
    expect('GET' in route).toBe(false)
  })

  it('returns the existing issue before checking the app or the token', async () => {
    delete process.env.GITHUB_TOKEN
    mockDocGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({ ...baseFeedback, github_issue_url: 'https://github.com/x/y/issues/1' }),
    })
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    expect((await res.json()).github_issue_url).toBe('https://github.com/x/y/issues/1')
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(mockAppDocGet).not.toHaveBeenCalled()
  })

  it('claims the row before calling GitHub', async () => {
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    expect(mockTxUpdate).toHaveBeenCalledOnce()
    expect(mockTxUpdate).toHaveBeenCalledWith({ github_issue_claim_at: expect.any(String) })
    expect(mockTxUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(globalThis.fetch).mock.invocationCallOrder[0]
    )
  })

  it('answers 409 in_progress while a fresh claim is held', async () => {
    txRow.github_issue_claim_at = new Date(Date.now() - 10_000).toISOString()
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: copy.adminFeedback.makeIssueInProgress,
      code: 'in_progress',
    })
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('takes over a claim older than 60 s', async () => {
    txRow.github_issue_claim_at = new Date(Date.now() - 120_000).toISOString()
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('returns an issue another call stored between the read and the claim', async () => {
    mockDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ ...baseFeedback }) })
    txRow.github_issue_url = 'https://github.com/x/y/issues/5'
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    expect((await res.json()).github_issue_url).toBe('https://github.com/x/y/issues/5')
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(mockTxUpdate).not.toHaveBeenCalled()
  })

  it('does not release the claim when GitHub times out (an issue may have been made)', async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(
      new DOMException('The operation timed out.', 'TimeoutError')
    )
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: copy.adminFeedback.makeIssueTimeout,
      code: 'github_failed',
    })
    expect(mockDocUpdate).not.toHaveBeenCalled()
    expect(txRow.github_issue_claim_at).toEqual(expect.any(String))
  })

  it('treats an AbortError like a timeout and keeps the claim', async () => {
    vi.mocked(globalThis.fetch).mockRejectedValueOnce(new DOMException('aborted', 'AbortError'))
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(502)
    expect((await res.json()).error).toBe(copy.adminFeedback.makeIssueTimeout)
    expect(mockDocUpdate).not.toHaveBeenCalled()
  })

  it('answers 200 with the issue url when the final store fails twice, and logs it', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockDocUpdate.mockRejectedValue(new Error('firestore down'))
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    expect((await res.json()).github_issue_url).toBe(
      'https://github.com/nicolovejoy/sample-cafe/issues/7'
    )
    expect(mockDocUpdate).toHaveBeenCalledTimes(2)
    expect(errSpy).toHaveBeenCalledWith('[to-github] store failed', {
      id: 'fb_1',
      url: 'https://github.com/nicolovejoy/sample-cafe/issues/7',
    })
    errSpy.mockRestore()
  })

  it('stores the url on the second try when the first store fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockDocUpdate.mockRejectedValueOnce(new Error('blip'))
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    expect((await res.json()).github_issue_url).toBe(
      'https://github.com/nicolovejoy/sample-cafe/issues/7'
    )
    expect(mockDocUpdate).toHaveBeenCalledTimes(2)
    expect(txRow.github_issue_url).toBe('https://github.com/nicolovejoy/sample-cafe/issues/7')
    expect(errSpy).not.toHaveBeenCalled()
    errSpy.mockRestore()
  })

  it('still answers 502 and logs when releasing the claim fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockDocUpdate.mockRejectedValue(new Error('firestore down'))
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Bad credentials' }), { status: 401 })
    )
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(502)
    expect((await res.json()).code).toBe('github_failed')
    expect(errSpy).toHaveBeenCalledWith('[to-github] claim release failed', { id: 'fb_1' })
    errSpy.mockRestore()
  })

  it('answers 404 not_found when the row is gone by the time of the claim', async () => {
    txGone = true
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(404)
    expect((await res.json()).code).toBe('not_found')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('answers the mapped status for an issue stored between the read and the claim', async () => {
    mockDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ ...baseFeedback }) })
    txRow.status = 'done'
    txRow.github_issue_url = 'https://github.com/x/y/issues/5'
    const res = await POST(makeReq(), { params })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.status).toBe('closed')
    expect(data.github_issue_url).toBe('https://github.com/x/y/issues/5')
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('two calls at once make one issue', async () => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 20))
      return new Response(
        JSON.stringify({ number: 7, html_url: 'https://github.com/nicolovejoy/sample-cafe/issues/7' }),
        { status: 201 }
      )
    })
    const [a, b] = await Promise.all([POST(makeReq(), { params }), POST(makeReq(), { params })])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    const third = await POST(makeReq(), { params })
    expect(third.status).toBe(200)
    expect((await third.json()).github_issue_url).toBe(
      'https://github.com/nicolovejoy/sample-cafe/issues/7'
    )
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })
})
