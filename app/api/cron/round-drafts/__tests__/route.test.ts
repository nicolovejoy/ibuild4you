import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mocks must be declared before the route import.
const mockDb = { name: 'admin-db' }
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAdminDb: () => mockDb,
}))

const mockClient = { name: 'curator-client' }
vi.mock('@/lib/rounds/curator', () => ({
  newCuratorClient: () => mockClient,
}))

const SUMMARY = {
  checked: 2,
  drafted: 1,
  failed: 0,
  skipped: 1,
  emailed: 0,
  failure_emailed: 0,
  errors: 0,
  deferred: 0,
}
const mockRun = vi.fn()
vi.mock('@/lib/rounds/cron', () => ({
  runRoundDraftsCron: (...args: unknown[]) => mockRun(...args),
}))

import { GET } from '../route'

const ROUTE_URL = 'http://localhost/api/cron/round-drafts'

describe('GET /api/cron/round-drafts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRun.mockResolvedValue(SUMMARY)
    process.env.CRON_SECRET = 'test-secret'
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('401 without an Authorization header, and the runner is not called', async () => {
    const res = await GET(new Request(ROUTE_URL))
    expect(res.status).toBe(401)
    expect(mockRun).not.toHaveBeenCalled()
  })

  it('401 with a wrong secret', async () => {
    const res = await GET(new Request(ROUTE_URL, { headers: { Authorization: 'Bearer wrong' } }))
    expect(res.status).toBe(401)
    expect(mockRun).not.toHaveBeenCalled()
  })

  it('401 when CRON_SECRET is unset, even with a header', async () => {
    delete process.env.CRON_SECRET
    const res = await GET(
      new Request(ROUTE_URL, { headers: { Authorization: 'Bearer undefined' } })
    )
    expect(res.status).toBe(401)
    expect(mockRun).not.toHaveBeenCalled()
  })

  it('200 with the runner summary for the right secret', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line)
    })
    const res = await GET(
      new Request(ROUTE_URL, { headers: { Authorization: 'Bearer test-secret' } })
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(SUMMARY)
    const done = lines.map((l) => JSON.parse(l)).find((l) => l.event === 'round_cron_done')
    expect(done).toMatchObject({ failure_emailed: 0, emailed: 0 })
    expect(mockRun).toHaveBeenCalledTimes(1)
    expect(mockRun.mock.calls[0][0]).toBe(mockDb)
    expect(mockRun.mock.calls[0][1]).toMatchObject({ client: mockClient })
    expect(mockRun.mock.calls[0][1].now).toBeInstanceOf(Date)
  })

  it('500 with a round_cron_failed line when the runner throws', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line)
    })
    mockRun.mockRejectedValue(new Error('firestore down'))
    const res = await GET(
      new Request(ROUTE_URL, { headers: { Authorization: 'Bearer test-secret' } })
    )
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'round_cron_failed' })
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { event: 'round_cron_failed', error: 'firestore down' },
    ])
  })
})
