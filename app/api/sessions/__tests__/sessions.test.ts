import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { GET, POST } from '../route'
import { copy } from '@/lib/copy'

// =============================================================================
// SESSION ROUTE TESTS
//
// POST /api/sessions does several things:
//   1. Validates project_id and checks builder role
//   2. Marks existing active sessions as completed (batch update)
//   3. Snapshots config from the project onto the new session
//   4. Adds welcome_message as first agent message (falls back to default)
//   5. Returns the new session
//
// The Firestore mock here is more complex because the route uses:
//   - doc(id).get() — read a specific document
//   - collection().where().where().get() — query with multiple filters
//   - batch() — atomic writes (update + set + set)
//   - collection().doc() — create a doc ref with auto-generated ID
//
// We mock each of these and track what was written.
// =============================================================================

// --- Track batch operations ---
const batchUpdates: { ref: unknown; data: Record<string, unknown> }[] = []
const batchSets: { ref: { id: string }; data: Record<string, unknown> }[] = []

const mockBatch = {
  update: vi.fn((ref: unknown, data: Record<string, unknown>) => {
    batchUpdates.push({ ref, data })
  }),
  set: vi.fn((ref: { id: string }, data: Record<string, unknown>) => {
    batchSets.push({ ref, data })
  }),
  commit: vi.fn(async () => {}),
}

// --- Mock project document ---
let mockProjectData: Record<string, unknown> | null = null
let mockProjectExists = true

// --- Mock active sessions query ---
// `created_at` is when the active session started (read for the maker-email check).
let mockActiveSessionDocs: { id: string; ref: { id: string }; created_at?: string }[] = []

// --- Mock messages per session (#214 I1, Project 5): the route reads every
// message of each active session and asks makerAnsweredOpening about them.
let mockSessionMessages: Record<string, Record<string, unknown>[]> = {}
const messagesQueries: string[] = []

// --- Mock "all sessions for this project" query (#70 first-session check,
// #21 session_count, #105 archived-exclusion). The route reads .docs and
// filters out archived; first-session + count derive from the live ones.
// Set mockExistingSessionsCount for N active prior sessions, or
// mockExistingSessionDocs to control per-session status (e.g. archived).
let mockExistingSessionsCount = 0
let mockExistingSessionDocs: { id?: string; data: () => Record<string, unknown> }[] | null = null

function existingSessionsSnap() {
  const docs =
    mockExistingSessionDocs ??
    Array.from({ length: mockExistingSessionsCount }, (_, i) => ({ id: `prior-${i}`, data: () => ({ status: 'active' }) }))
  return { empty: docs.length === 0, size: docs.length, docs }
}

// --- Mock sessions list (for GET) ---
let mockSessionDocs: { id: string; data: () => Record<string, unknown> }[] = []

// Build the chainable Firestore mock
const mockGet = vi.fn()
const mockOrderBy = vi.fn(() => ({ get: mockGet }))
const mockWhere2 = vi.fn(() => ({
  get: vi.fn(async () => ({
    docs: mockActiveSessionDocs.map((d) => ({ ...d, data: () => ({ status: 'active', created_at: d.created_at }) })),
  })),
}))
const mockWhere = vi.fn(() => ({
  where: mockWhere2,
  orderBy: mockOrderBy,
  // Existence + count query (#70 first-session, #21 session_count, #105 archived).
  get: vi.fn(async () => existingSessionsSnap()),
}))

const mockDoc = vi.fn((id?: string) => ({
  id: id || 'new-session-id',
  get: vi.fn(async () => ({
    exists: mockProjectExists,
    data: () => mockProjectData,
  })),
}))

function messagesCollection() {
  return {
    where: vi.fn((_field: string, _op: string, sessionId: string) => ({
      get: vi.fn(async () => {
        messagesQueries.push(sessionId)
        const rows = mockSessionMessages[sessionId] ?? []
        return { docs: rows.map((d, i) => ({ id: `m${i}`, data: () => d })) }
      }),
    })),
    doc: mockDoc,
  }
}

const mockCollection = vi.fn((name?: string) =>
  name === 'messages'
    ? messagesCollection()
    : {
        where: mockWhere,
        doc: mockDoc,
      },
)

const mockGetProjectRole = vi.fn()

vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'builder-uid',
    email: 'builder@ibuild4you.com',
    error: null,
  })),
  getAdminDb: vi.fn(() => ({
    collection: mockCollection,
    batch: () => mockBatch,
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

function makePostRequest(body: Record<string, unknown>) {
  return new Request('http://localhost/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('GET /api/sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetProjectRole.mockResolvedValue('builder')
    mockSessionDocs = []
  })

  it('returns 400 when project_id is missing', async () => {
    const req = new Request('http://localhost/api/sessions')
    const res = await GET(req)
    expect(res.status).toBe(400)
  })

  it('returns 404 when user has no role on the project', async () => {
    mockGetProjectRole.mockResolvedValue(null)
    const req = new Request('http://localhost/api/sessions?project_id=proj1')
    const res = await GET(req)
    expect(res.status).toBe(404)
  })

  it('returns sessions for a valid project', async () => {
    mockSessionDocs = [
      { id: 's1', data: () => ({ project_id: 'proj1', status: 'active', created_at: '2026-01-01' }) },
    ]
    mockGet.mockResolvedValue({ docs: mockSessionDocs })

    const req = new Request('http://localhost/api/sessions?project_id=proj1')
    const res = await GET(req)
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data).toHaveLength(1)
    expect(data[0].id).toBe('s1')
  })
})

describe('POST /api/sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    batchUpdates.length = 0
    batchSets.length = 0
    mockGetProjectRole.mockResolvedValue('builder')
    mockProjectExists = true
    mockProjectData = {
      title: 'Test Project',
      session_mode: 'discover',
      seed_questions: ['Q1', 'Q2'],
      builder_directives: ['D1'],
      welcome_message: 'Hello maker!',
    }
    mockActiveSessionDocs = []
    mockExistingSessionsCount = 0 // default: this is the project's first session
    mockExistingSessionDocs = null
    mockSessionMessages = {}
    messagesQueries.length = 0
  })

  // --- Validation ---

  it('returns 400 when project_id is missing', async () => {
    const res = await POST(makePostRequest({}))
    expect(res.status).toBe(400)
  })

  it('returns 403 when caller is a maker', async () => {
    mockGetProjectRole.mockResolvedValue('maker')
    const res = await POST(makePostRequest({ project_id: 'proj1' }))
    expect(res.status).toBe(403)
  })

  it('returns 404 when project does not exist', async () => {
    mockProjectExists = false
    const res = await POST(makePostRequest({ project_id: 'proj1' }))
    expect(res.status).toBe(404)
  })

  // --- Session creation ---

  it('creates a new session with 201 status', async () => {
    const res = await POST(makePostRequest({ project_id: 'proj1' }))
    expect(res.status).toBe(201)

    const data = await res.json()
    expect(data.project_id).toBe('proj1')
    expect(data.status).toBe('active')
  })

  it('snapshots config from project onto the session', async () => {
    await POST(makePostRequest({ project_id: 'proj1' }))

    // The session should be the first batch.set() call
    const sessionSet = batchSets.find((s) => s.data.project_id === 'proj1')
    expect(sessionSet).toBeDefined()
    expect(sessionSet!.data).toMatchObject({
      session_mode: 'discover',
      seed_questions: ['Q1', 'Q2'],
      builder_directives: ['D1'],
      welcome_message: 'Hello maker!',
    })
  })

  it('snapshots the project model as agent_model, null when absent (#189)', async () => {
    mockProjectData = { title: 'P', model: 'claude-opus-5-5' }
    await POST(makePostRequest({ project_id: 'proj1' }))
    expect(batchSets.find((s) => s.data.project_id === 'proj1')!.data.agent_model).toBe('claude-opus-5-5')

    batchSets.length = 0
    mockProjectData = { title: 'P' }
    await POST(makePostRequest({ project_id: 'proj1' }))
    expect(batchSets.find((s) => s.data.project_id === 'proj1')!.data.agent_model).toBeNull()
  })

  it('does not snapshot undefined config fields', async () => {
    // Project with no config
    mockProjectData = { title: 'Bare Project' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    const sessionSet = batchSets.find((s) => s.data.project_id === 'proj1')
    expect(sessionSet!.data.session_mode).toBeUndefined()
    expect(sessionSet!.data.seed_questions).toBeUndefined()
    expect(sessionSet!.data.welcome_message).toBeUndefined()
  })

  // --- Welcome message ---

  it('adds welcome message as first agent message', async () => {
    await POST(makePostRequest({ project_id: 'proj1' }))

    // Should have 2 batch.set() calls: session + welcome message
    expect(batchSets).toHaveLength(2)
    const msgSet = batchSets.find((s) => s.data.role === 'agent')
    expect(msgSet).toBeDefined()
    expect(msgSet!.data.content).toBe('Hello maker!')
    expect(msgSet!.data.role).toBe('agent')
  })

  it('uses default welcome message when project has none configured', async () => {
    mockProjectData = { title: 'No Welcome' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    // 2 batch.set() calls: session + default welcome message
    expect(batchSets).toHaveLength(2)
    const msgSet = batchSets.find((s) => s.data.role === 'agent')
    expect(msgSet).toBeDefined()
    expect(msgSet!.data.content).toBe(copy.chat.defaultWelcomeMessage('No Welcome'))
  })

  // #70: the canned welcome is first-contact copy — it should NOT replay on
  // return sessions. A welcome an earlier conversation already used is stale;
  // Sam greets contextually instead (kickoff).
  it('does NOT replay a welcome an earlier conversation already used', async () => {
    mockExistingSessionDocs = [{ data: () => ({ status: 'completed', welcome_message: 'Hello maker!' }) }]

    await POST(makePostRequest({ project_id: 'proj1' }))

    // Only the session is written — no welcome message.
    expect(batchSets).toHaveLength(1)
    expect(batchSets.find((s) => s.data.role === 'agent')).toBeUndefined()
    expect(batchSets[0].data.project_id).toBe('proj1')
  })

  // A welcome written for this round is posted word for word on a return
  // conversation — builders put links and test steps in it that Sam's
  // generated greeting dropped (Weather & Tides, session 2 lost the app URL).
  it('posts a new welcome verbatim on a return conversation', async () => {
    mockExistingSessionDocs = [{ data: () => ({ status: 'completed', welcome_message: 'Round one hello' }) }]
    mockProjectData = { ...mockProjectData, welcome_message: 'Round two: try https://app.example.com' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    const msgSet = batchSets.find((s) => s.data.role === 'agent')
    expect(msgSet!.data.content).toBe('Round two: try https://app.example.com')
  })

  // #214 I1: an import posts the new welcome into the open session (and
  // snapshots it there); the builder then clicks Start. The maker never spoke
  // in that session, so its welcome was not used: replay it into the new one.
  it('replays a welcome whose active session the maker never spoke in', async () => {
    mockExistingSessionDocs = [
      { id: 's1', data: () => ({ status: 'completed', welcome_message: 'Round one hello' }) },
      { id: 's2', data: () => ({ status: 'active', welcome_message: 'Round two hello' }) },
    ]
    mockActiveSessionDocs = [{ id: 's2', ref: { id: 's2' } }]
    // s2 holds only Sam's welcome: the maker never spoke in it.
    mockSessionMessages = {
      s2: [{ role: 'agent', content: 'Round two hello', created_at: '2026-10-10T08:00:00.000Z' }],
    }
    mockProjectData = { ...mockProjectData, welcome_message: 'Round two hello' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    expect(messagesQueries).toEqual(['s2'])
    const msgSet = batchSets.find((s) => s.data.role === 'agent')
    expect(msgSet?.data.content).toBe('Round two hello')
  })

  // A maker who answered by email used the welcome, as one who answered in chat did.
  it('does not replay a welcome the maker answered by email', async () => {
    mockExistingSessionDocs = [
      { id: 's1', data: () => ({ status: 'completed', welcome_message: 'Round one hello' }) },
      { id: 's2', data: () => ({ status: 'active', welcome_message: 'Round two hello' }) },
    ]
    mockActiveSessionDocs = [{ id: 's2', ref: { id: 's2' }, created_at: '2026-10-10T07:00:00.000Z' }]
    mockSessionMessages = {
      s2: [{ role: 'agent', content: 'Round two hello', created_at: '2026-10-10T08:00:00.000Z' }],
    }
    mockProjectData = {
      ...mockProjectData,
      welcome_message: 'Round two hello',
      last_maker_email_at: '2026-10-10T09:00:00.000Z',
    }

    await POST(makePostRequest({ project_id: 'proj1' }))

    expect(batchSets.find((s) => s.data.role === 'agent')).toBeUndefined()
  })

  it('still replays the welcome when the maker email is from before that session', async () => {
    mockExistingSessionDocs = [
      { id: 's1', data: () => ({ status: 'completed', welcome_message: 'Round one hello' }) },
      { id: 's2', data: () => ({ status: 'active', welcome_message: 'Round two hello' }) },
    ]
    mockActiveSessionDocs = [{ id: 's2', ref: { id: 's2' }, created_at: '2026-10-10T07:00:00.000Z' }]
    mockSessionMessages = {
      s2: [{ role: 'agent', content: 'Round two hello', created_at: '2026-10-10T08:00:00.000Z' }],
    }
    mockProjectData = {
      ...mockProjectData,
      welcome_message: 'Round two hello',
      last_maker_email_at: '2026-10-09T09:00:00.000Z',
    }

    await POST(makePostRequest({ project_id: 'proj1' }))

    expect(batchSets.find((s) => s.data.role === 'agent')?.data.content).toBe('Round two hello')
  })

  it('does not replay a welcome whose active session the maker spoke in', async () => {
    mockExistingSessionDocs = [
      { id: 's1', data: () => ({ status: 'completed', welcome_message: 'Round one hello' }) },
      { id: 's2', data: () => ({ status: 'active', welcome_message: 'Round two hello' }) },
    ]
    mockActiveSessionDocs = [{ id: 's2', ref: { id: 's2' } }]
    mockSessionMessages = { s2: [{ role: 'user', created_at: '2026-10-10T09:00:00.000Z' }] }
    mockProjectData = { ...mockProjectData, welcome_message: 'Round two hello' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    expect(batchSets.find((s) => s.data.role === 'agent')).toBeUndefined()
  })

  // Project 5: the maker spoke, then an import posted a new welcome (kind
  // 'welcome') into the same conversation. The maker has not answered that
  // welcome, so it was not used: replay it into the new conversation.
  it('replays a welcome the maker has not answered when an import posted it after their last message', async () => {
    mockExistingSessionDocs = [
      { id: 's1', data: () => ({ status: 'completed', welcome_message: 'Round one hello' }) },
      { id: 's2', data: () => ({ status: 'active', welcome_message: 'Round two hello' }) },
    ]
    mockActiveSessionDocs = [{ id: 's2', ref: { id: 's2' } }]
    mockSessionMessages = {
      s2: [
        { role: 'user', created_at: '2026-10-10T09:00:00.000Z' },
        { role: 'agent', content: 'Sam reply', created_at: '2026-10-10T10:00:00.000Z' },
        { role: 'agent', kind: 'welcome', content: 'Round two hello', created_at: '2026-10-10T11:00:00.000Z' },
      ],
    }
    mockProjectData = { ...mockProjectData, welcome_message: 'Round two hello' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    const msgSet = batchSets.find((s) => s.data.role === 'agent')
    expect(msgSet?.data.content).toBe('Round two hello')
  })

  it('does not replay an import-posted welcome the maker answered', async () => {
    mockExistingSessionDocs = [
      { id: 's1', data: () => ({ status: 'completed', welcome_message: 'Round one hello' }) },
      { id: 's2', data: () => ({ status: 'active', welcome_message: 'Round two hello' }) },
    ]
    mockActiveSessionDocs = [{ id: 's2', ref: { id: 's2' } }]
    mockSessionMessages = {
      s2: [
        { role: 'user', created_at: '2026-10-10T09:00:00.000Z' },
        { role: 'agent', content: 'Sam reply', created_at: '2026-10-10T10:00:00.000Z' },
        { role: 'agent', kind: 'welcome', content: 'Round two hello', created_at: '2026-10-10T11:00:00.000Z' },
        { role: 'user', created_at: '2026-10-10T12:00:00.000Z' },
      ],
    }
    mockProjectData = { ...mockProjectData, welcome_message: 'Round two hello' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    expect(batchSets.find((s) => s.data.role === 'agent')).toBeUndefined()
  })

  it('posts no default welcome on a return conversation when none is set', async () => {
    mockExistingSessionDocs = [{ data: () => ({ status: 'completed' }) }]
    mockProjectData = { title: 'No Welcome' }

    await POST(makePostRequest({ project_id: 'proj1' }))

    expect(batchSets.find((s) => s.data.role === 'agent')).toBeUndefined()
  })

  it('inserts the welcome only on the first session (none exist yet)', async () => {
    mockExistingSessionsCount = 0

    await POST(makePostRequest({ project_id: 'proj1' }))

    expect(batchSets).toHaveLength(2)
    expect(batchSets.find((s) => s.data.role === 'agent')).toBeDefined()
  })

  // #105: archived conversations don't count. After an admin reset-to-fresh,
  // the only prior sessions are archived → treat as a genuine first session.
  it('treats a project with only archived sessions as a fresh first session', async () => {
    mockExistingSessionDocs = [{ data: () => ({ status: 'archived' }) }]

    await POST(makePostRequest({ project_id: 'proj1' }))

    // Welcome inserted (first session) and session_count is 1, not 2.
    expect(batchSets.find((s) => s.data.role === 'agent')).toBeDefined()
    const projectUpdate = batchUpdates.find((u) => 'session_count' in u.data)
    expect(projectUpdate!.data.session_count).toBe(1)
  })

  // --- Completing old sessions ---

  it('marks active sessions as completed', async () => {
    // Simulate 2 existing active sessions
    mockActiveSessionDocs = [
      { id: 'old-session-1', ref: { id: 'old-session-1' } },
      { id: 'old-session-2', ref: { id: 'old-session-2' } },
    ]

    await POST(makePostRequest({ project_id: 'proj1' }))

    // batch.update should have been called for each old session (+ one more
    // for the project-doc latest_session_created_at denormalization).
    const completed = batchUpdates.filter((u) => u.data.status === 'completed')
    expect(completed).toHaveLength(2)

    // The project doc is updated with the latest session timestamp so the
    // maker-reminders cron can anchor its cadence on it.
    const projectUpdate = batchUpdates.find((u) => 'latest_session_created_at' in u.data)
    expect(projectUpdate).toBeDefined()
    expect(typeof projectUpdate!.data.latest_session_created_at).toBe('string')
  })

  // A maker who came back to an answered conversation got the canned greeting
  // and the "Maker waiting" flag. The import no longer goes into that
  // conversation, so starting the next one is what ends the wait.
  it('clears the maker-waiting flag on the project', async () => {
    await POST(makePostRequest({ project_id: 'proj1' }))

    const projectUpdate = batchUpdates.find((u) => 'latest_session_created_at' in u.data)
    expect(projectUpdate!.data.maker_waiting_since).toBeNull()
  })

  it('denormalizes session_count onto the project (#21: existing count + 1)', async () => {
    mockExistingSessionsCount = 2 // two prior conversations → this one is #3

    await POST(makePostRequest({ project_id: 'proj1' }))

    const projectUpdate = batchUpdates.find((u) => 'session_count' in u.data)
    expect(projectUpdate).toBeDefined()
    expect(projectUpdate!.data.session_count).toBe(3)
  })

  it('commits all operations in a single batch', async () => {
    mockActiveSessionDocs = [{ id: 'old-1', ref: { id: 'old-1' } }]

    await POST(makePostRequest({ project_id: 'proj1' }))

    // batch.commit() should be called exactly once
    expect(mockBatch.commit).toHaveBeenCalledTimes(1)
  })
})
