import { describe, it, expect, vi, beforeEach } from 'vitest'
import { refreshPrepNudge } from '../prep-refresh'
import { prepConfigHash } from '../prep-outbound'

// =============================================================================
// refreshPrepNudge called directly, with no route in front of it. The route's
// behaviour is covered in app/api/projects/__tests__/prep-generate.test.ts;
// these tests pin the library function's contract.
// =============================================================================

const generateMock = vi.fn()
vi.mock('@/lib/agent/prep-outbound', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../prep-outbound')>()
  return { ...actual, generatePrepOutbound: (...args: unknown[]) => generateMock(...args) }
})
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getUserDisplayName: vi.fn(async () => 'Maker Person'),
}))

let projectExists = true
let projectData: Record<string, unknown> = {}
const projectUpdate = vi.fn(async () => {})
const emptySnap = { empty: true, docs: [] }
const chain: Record<string, unknown> = {}
chain.where = () => chain
chain.orderBy = () => chain
chain.limit = () => chain
chain.get = async () => emptySnap
const db = {
  collection: (name: string) =>
    name === 'projects'
      ? {
          doc: () => ({
            get: async () => ({ exists: projectExists, data: () => projectData, ref: { update: projectUpdate } }),
          }),
        }
      : chain,
} as unknown as FirebaseFirestore.Firestore

describe('refreshPrepNudge', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projectExists = true
    projectData = { title: 'BySide', session_mode: 'discover', requester_first_name: 'Sam' }
  })

  it('404 when the project does not exist, and no model call is made', async () => {
    projectExists = false
    const result = await refreshPrepNudge(db, 'p1', { force: false })
    expect(result).toEqual({ ok: false, status: 404, body: { error: 'Not found' } })
    expect(generateMock).not.toHaveBeenCalled()
  })

  it('serves the stored draft without a model call when the fingerprint matches', async () => {
    const hash = prepConfigHash({
      makerNames: 'Sam',
      sessionMode: 'discover',
      seedQuestions: [],
      builderDirectives: [],
      welcomeMessage: null,
      language: 'en',
      briefSignal: '',
    })
    projectData = { ...projectData, prep_config_hash: hash, prep_nudge: 'Stored nudge', prep_focus: 'Discover' }
    const result = await refreshPrepNudge(db, 'p1', { force: false })
    expect(result).toEqual({
      ok: true,
      status: 200,
      body: { focus: 'Discover', nudge_message: 'Stored nudge', cached: true },
    })
    expect(generateMock).not.toHaveBeenCalled()
  })

  it('force skips the cache and stores a fresh draft', async () => {
    projectData = { ...projectData, prep_config_hash: 'whatever', prep_nudge: 'Old', prep_focus: 'Old' }
    generateMock.mockResolvedValue({ focus: 'New focus', nudge_message: 'New nudge' })
    const result = await refreshPrepNudge(db, 'p1', { force: true })
    expect(result).toEqual({
      ok: true,
      status: 200,
      body: { focus: 'New focus', nudge_message: 'New nudge', cached: false },
    })
    expect(projectUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ prep_nudge: 'New nudge', prep_focus: 'New focus' })
    )
  })
})
