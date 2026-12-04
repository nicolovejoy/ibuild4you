import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { NextResponse } from 'next/server'
import { PATCH, DELETE } from '../route'

const mockApplyImport = vi.fn(async () => ({ result: 'applied', welcomePosted: true }))
const mockSupersede = vi.fn<(...args: unknown[]) => Promise<string | null>>(async () => null)
vi.mock('@/lib/rounds/pending', () => ({
  supersedePendingDraft: (...args: unknown[]) => mockSupersede(...args),
}))

vi.mock('@/lib/sessions/apply-import', () => ({
  applyImportToOpenSession: (...args: unknown[]) => (mockApplyImport as (...a: unknown[]) => unknown)(...args),
}))

// =============================================================================
// Tests for PATCH and DELETE /api/projects
//
// PATCH — updates allowed project fields (builder+ role required)
// DELETE — removes project and all related data (owner role required)
//
// Mock patterns follow share-rekey-email.test.ts: mockGetProjectRole controls
// the role returned, and requireRole uses real rank logic.
// =============================================================================

// Track Firestore operations
const updatedDocs: Record<string, { docId: string; data: Record<string, unknown> }[]> = {}
const deletedRefs: { collection: string; docId: string }[] = []

let lastCollectionName = ''
let lastDocId = ''

// Mock Firestore doc get — controls whether a doc "exists"
const mockDocGet = vi.fn()
// Mock Firestore doc update
const mockDocUpdate = vi.fn(async (data: Record<string, unknown>) => {
  if (!updatedDocs[lastCollectionName]) updatedDocs[lastCollectionName] = []
  updatedDocs[lastCollectionName].push({ docId: lastDocId, data })
})

// Mock .where().get() chain for DELETE subcollection queries
const mockWhereGet = vi.fn()
const mockWhere = vi.fn(() => ({
  where: mockWhere,
  limit: vi.fn(() => ({
    get: vi.fn(async () => ({ empty: true })), // no slug collisions in tests
  })),
  get: mockWhereGet,
}))

// Mock batch for DELETE
const mockBatchDelete = vi.fn()
const mockBatchCommit = vi.fn()

// Subcollection reads under a doc (projects/{id}/build_reports for DELETE).
const mockSubcollectionGet = vi.fn<
  (parent: string, sub: string) => Promise<{ docs: Array<{ ref: unknown }> }>
>(async () => ({ docs: [] }))

const mockDoc = vi.fn((id: string) => {
  lastDocId = id
  const parent = `${lastCollectionName}/${id}`
  return {
    get: mockDocGet,
    update: mockDocUpdate,
    ref: { collection: lastCollectionName, id },
    collection: (sub: string) => ({ get: () => mockSubcollectionGet(parent, sub) }),
  }
})

const mockCollection = vi.fn((name: string) => {
  lastCollectionName = name
  return {
    doc: mockDoc,
    where: mockWhere,
  }
})

// Mock role check
const mockGetProjectRole = vi.fn()

// Mock S3 object delete (project-delete sweep, #16 cleanup)
const mockDeleteS3Object = vi.fn(async (_key: string) => {})
vi.mock('@/lib/s3/client', () => ({
  deleteS3Object: (key: string) => mockDeleteS3Object(key),
}))

vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'user-123',
    email: 'nico@ibuild4you.com',
    error: null,
    systemRoles: [],
  })),
  getAdminDb: vi.fn(() => ({
    collection: mockCollection,
    batch: () => ({ delete: mockBatchDelete, commit: mockBatchCommit }),
  })),
  getProjectRole: (...args: unknown[]) => mockGetProjectRole(...args),
  requireRole: (role: string | null, minimum: string) => {
    const levels: Record<string, number> = { maker: 0, apprentice: 1, builder: 2, owner: 3 }
    if (!role || levels[role] < levels[minimum]) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    return null
  },
}))

// Helper: create a PATCH request with JSON body
function makePatchRequest(body: Record<string, unknown>) {
  return new Request('http://localhost/api/projects', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

// Helper: create a DELETE request with query param
function makeDeleteRequest(projectId?: string) {
  const url = projectId
    ? `http://localhost/api/projects?project_id=${projectId}`
    : 'http://localhost/api/projects'
  return new Request(url, { method: 'DELETE' })
}

describe('PATCH /api/projects', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const key of Object.keys(updatedDocs)) delete updatedDocs[key]
    deletedRefs.length = 0
    // Default: builder role, project exists
    mockGetProjectRole.mockResolvedValue('builder')
    mockDocGet.mockResolvedValue({ exists: true, data: () => ({ title: 'Old Title' }) })
  })

  it('returns 400 when project_id is missing', async () => {
    const res = await PATCH(makePatchRequest({ title: 'New Title' }))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toBe('project_id is required')
  })

  it('returns 403 when caller is a maker (not builder+)', async () => {
    mockGetProjectRole.mockResolvedValue('maker')
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', title: 'New' }))
    expect(res.status).toBe(403)
  })

  it('returns 404 when project does not exist', async () => {
    mockDocGet.mockResolvedValue({ exists: false })
    const res = await PATCH(makePatchRequest({ project_id: 'proj-missing', title: 'New' }))
    expect(res.status).toBe(404)
    const data = await res.json()
    expect(data.error).toBe('Project not found')
  })

  it('updates allowed fields', async () => {
    const res = await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        context: 'New context',
        session_mode: 'converge',
        welcome_message: 'Hello!',
      })
    )
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.context).toBe('New context')
    expect(data.session_mode).toBe('converge')
    expect(data.welcome_message).toBe('Hello!')
    expect(data.id).toBe('proj-1')
  })

  // voice_sample was removed (2026-11-27): a PATCH carrying it is not stored.
  it('updates nudge_message and ignores voice_sample', async () => {
    const res = await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        nudge_message: 'Hand-written nudge text.',
        voice_sample: 'Short. Direct. No filler.',
      })
    )
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.nudge_message).toBe('Hand-written nudge text.')
    expect(data.voice_sample).toBeUndefined()
  })

  it('a paste supersedes a pending draft', async () => {
    mockSupersede.mockResolvedValueOnce('draft-9')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const res = await PATCH(
        makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-12-04T10:00:00.000Z' })
      )
      expect(res.status).toBe(200)
      expect(mockSupersede).toHaveBeenCalledTimes(1)
      expect(mockSupersede.mock.calls[0][1]).toBe('proj-1')
      // Other lines in this route are plain text; the structured ones are JSON.
      const lines = logSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((line) => line.startsWith('{'))
        .map((line) => JSON.parse(line))
      expect(lines).toContainEqual({
        event: 'round_draft_superseded',
        project_id: 'proj-1',
        draft_id: 'draft-9',
      })
    } finally {
      logSpy.mockRestore()
    }
  })

  it('an update without a paste does not', async () => {
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', context: 'New context' }))
    expect(res.status).toBe(200)
    expect(mockSupersede).not.toHaveBeenCalled()
  })

  it('a refused update does not supersede', async () => {
    mockDocGet.mockResolvedValue({ exists: false })
    const res = await PATCH(
      makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-12-04T10:00:00.000Z' })
    )
    expect(res.status).toBe(404)
    expect(mockSupersede).not.toHaveBeenCalled()
  })

  it('persists prep_copied_at, payload_pasted_at and payload_pasted_version verbatim', async () => {
    const res = await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        prep_copied_at: '2026-10-17T16:14:00.000Z',
        payload_pasted_at: '2026-10-17T16:20:00.000Z',
        payload_pasted_version: 5,
      })
    )
    expect(res.status).toBe(200)
    const written = updatedDocs['projects'][0].data
    expect(written.prep_copied_at).toBe('2026-10-17T16:14:00.000Z')
    expect(written.payload_pasted_at).toBe('2026-10-17T16:20:00.000Z')
    expect(written.payload_pasted_version).toBe(5)
  })

  it('updates language and hide_title_in_previews', async () => {
    const res = await PATCH(
      makePatchRequest({ project_id: 'proj-1', language: 'fr', hide_title_in_previews: true })
    )
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.language).toBe('fr')
    expect(data.hide_title_in_previews).toBe(true)
  })

  it('rejects an unsupported language', async () => {
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', language: 'de' }))
    expect(res.status).toBe(400)
  })

  it('stores an allowed model on PATCH (#189)', async () => {
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', model: 'claude-sonnet-4-6' }))
    expect(res.status).toBe(200)
    expect((await res.json()).model).toBe('claude-sonnet-4-6')
  })

  it('stores null for model "" and null (back to Default)', async () => {
    for (const model of ['', null]) {
      const res = await PATCH(makePatchRequest({ project_id: 'proj-1', model }))
      expect(res.status).toBe(200)
      expect((await res.json()).model).toBeNull()
    }
  })

  it('rejects an unknown model with 400 before any write', async () => {
    mockDocUpdate.mockClear()
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', model: 'gpt-4' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('model must be one of: claude-sonnet-4-6, claude-sonnet-5-5, claude-opus-5-5')
    expect(mockDocUpdate).not.toHaveBeenCalled()
  })

  it('rejects a non-boolean hide_title_in_previews', async () => {
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', hide_title_in_previews: 'yes' }))
    expect(res.status).toBe(400)
  })

  it('regenerates slug when title changes', async () => {
    const res = await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        title: 'My New Title',
      })
    )
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.title).toBe('My New Title')
    expect(data.slug).toBe('my-new-title')
  })

  it('ignores disallowed fields', async () => {
    const res = await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        status: 'archived',
        owner_id: 'hacker-uid',
        secret_field: 'should not appear',
        context: 'allowed',
      })
    )
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.context).toBe('allowed')
    expect(data.status).toBeUndefined()
    expect(data.owner_id).toBeUndefined()
    expect(data.secret_field).toBeUndefined()
  })

  it('PATCH with payload_pasted_at calls applyImportToOpenSession with the merged project', async () => {
    const res = await PATCH(
      makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z', welcome_message: 'New' })
    )
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(mockApplyImport).toHaveBeenCalledTimes(1)
    const [, projectId, merged, now] = mockApplyImport.mock.calls[0] as unknown as [unknown, string, Record<string, unknown>, string]
    expect(projectId).toBe('proj-1')
    expect(merged).toMatchObject({ title: 'Old Title', welcome_message: 'New', payload_pasted_at: '2026-10-17T00:00:00.000Z' })
    expect(now).toBe(data.updated_at)
  })

  it('PATCH logs the import outcome (no emails, no content)', async () => {
    mockApplyImport.mockResolvedValueOnce({ result: 'maker_replied', welcomePosted: false })
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await PATCH(makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z' }))
    expect(spy).toHaveBeenCalledWith('[projects] apply_import', { project_id: 'proj-1', result: 'maker_replied', welcome_posted: false })
    spy.mockRestore()
  })

  it('PATCH still answers 200 when applyImportToOpenSession throws', async () => {
    mockApplyImport.mockRejectedValueOnce(new Error('boom'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z' }))
    expect(res.status).toBe(200)
    expect(spy).toHaveBeenCalledWith('[projects] apply_import_failed', expect.any(Error))
    spy.mockRestore()
  })

  it('PATCH without payload_pasted_at does not', async () => {
    await PATCH(makePatchRequest({ project_id: 'proj-1', context: 'x' }))
    expect(mockApplyImport).not.toHaveBeenCalled()
  })

  it('PATCH with payload_pasted_at answers what the import did', async () => {
    mockApplyImport.mockResolvedValueOnce({ result: 'applied', welcomePosted: true })
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z' }))
    expect((await res.json()).import_applied).toBe('applied')
    mockApplyImport.mockResolvedValueOnce({ result: 'maker_replied', welcomePosted: false })
    const res2 = await PATCH(makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z' }))
    expect((await res2.json()).import_applied).toBe('maker_replied')
  })

  it('PATCH answers whether the import posted a welcome', async () => {
    mockApplyImport.mockResolvedValueOnce({ result: 'applied', welcomePosted: false })
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z' }))
    const body = await res.json()
    expect(body.import_applied).toBe('applied')
    expect(body.import_welcome_posted).toBe(false)
    mockApplyImport.mockResolvedValueOnce({ result: 'applied', welcomePosted: true })
    const res2 = await PATCH(makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z' }))
    expect((await res2.json()).import_welcome_posted).toBe(true)
  })

  it('PATCH answers import_applied null when the import step threw', async () => {
    mockApplyImport.mockRejectedValueOnce(new Error('boom'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', payload_pasted_at: '2026-10-17T00:00:00.000Z' }))
    const body = await res.json()
    expect(body.import_applied).toBeNull()
    expect(body.import_welcome_posted).toBe(false)
    spy.mockRestore()
  })

  it('PATCH without payload_pasted_at has no import_applied', async () => {
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', context: 'x' }))
    const body = await res.json()
    expect('import_applied' in body).toBe(false)
    expect('import_welcome_posted' in body).toBe(false)
  })

  it('marks a PATCHed last_nudged_at as a copy', async () => {
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', last_nudged_at: '2026-11-23T22:10:00.000Z' }))
    expect(res.status).toBe(200)
    expect(mockDocUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        last_nudged_at: expect.any(String),
        last_nudged_method: 'copy',
      })
    )
  })

  it('a copy does not touch the last email (its addresses or its time)', async () => {
    await PATCH(makePatchRequest({ project_id: 'proj-1', last_nudged_at: '2026-11-23T22:10:00.000Z' }))
    const written = mockDocUpdate.mock.calls[0][0]
    expect('last_nudged_to' in written).toBe(false)
    expect('last_nudge_emailed_at' in written).toBe(false)
  })

  it('a client cannot write last_nudge_emailed_at', async () => {
    await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        last_nudged_at: '2026-11-23T22:10:00.000Z',
        last_nudge_emailed_at: '2026-11-23T22:10:00.000Z',
      })
    )
    const written = mockDocUpdate.mock.calls[0][0]
    expect('last_nudge_emailed_at' in written).toBe(false)
  })

  describe('a copy is timed by the server, not the browser clock', () => {
    const SERVER_NOW = '2026-11-23T22:10:00.000Z'
    const CLIENT_CLOCK = '2026-11-20T01:00:00.000Z' // a browser clock that is days off
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(SERVER_NOW))
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('stores the server time for last_nudged_at and the builder activity sent with it', async () => {
      await PATCH(
        makePatchRequest({ project_id: 'proj-1', last_nudged_at: CLIENT_CLOCK, last_builder_activity_at: CLIENT_CLOCK })
      )
      expect(mockDocUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ last_nudged_at: SERVER_NOW, last_builder_activity_at: SERVER_NOW })
      )
    })

    it('does not add builder activity when the request did not send it', async () => {
      await PATCH(makePatchRequest({ project_id: 'proj-1', last_nudged_at: CLIENT_CLOCK }))
      const written = mockDocUpdate.mock.calls[0][0]
      expect(written.last_nudged_at).toBe(SERVER_NOW)
      expect('last_builder_activity_at' in written).toBe(false)
    })

    it('leaves last_builder_activity_at alone when sent without last_nudged_at', async () => {
      await PATCH(makePatchRequest({ project_id: 'proj-1', last_builder_activity_at: CLIENT_CLOCK }))
      const written = mockDocUpdate.mock.calls[0][0]
      expect(written.last_builder_activity_at).toBe(CLIENT_CLOCK)
      expect('last_nudged_at' in written).toBe(false)
    })
  })

  it('ignores last_nudged_method and last_nudged_to sent by the client', async () => {
    const res = await PATCH(
      makePatchRequest({ project_id: 'proj-1', last_nudged_method: 'email', last_nudged_to: ['a@x.com'], context: 'x' })
    )
    expect(res.status).toBe(200)
    const written = mockDocUpdate.mock.calls[0][0]
    expect('last_nudged_method' in written).toBe(false)
    expect('last_nudged_to' in written).toBe(false)
  })

  it('a client cannot claim an email by sending last_nudged_at with method email', async () => {
    await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        last_nudged_at: '2026-11-23T22:10:00.000Z',
        last_nudged_method: 'email',
        last_nudged_to: ['a@x.com'],
      })
    )
    expect(mockDocUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ last_nudged_method: 'copy' })
    )
    expect('last_nudged_to' in mockDocUpdate.mock.calls[0][0]).toBe(false)
  })

  it('PATCH ignores maker_waiting_since from the client', async () => {
    const res = await PATCH(makePatchRequest({ project_id: 'proj-1', maker_waiting_since: null, context: 'x' }))
    const data = await res.json()
    expect('maker_waiting_since' in data).toBe(false)
  })

  it('always adds updated_at', async () => {
    const res = await PATCH(
      makePatchRequest({
        project_id: 'proj-1',
        context: 'Something',
      })
    )
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.updated_at).toBeDefined()
    // Should be a valid ISO string
    expect(new Date(data.updated_at).toISOString()).toBe(data.updated_at)
  })
})

describe('DELETE /api/projects', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const key of Object.keys(updatedDocs)) delete updatedDocs[key]
    deletedRefs.length = 0
    mockBatchDelete.mockClear()
    mockBatchCommit.mockClear()
    mockDeleteS3Object.mockClear()
    mockDeleteS3Object.mockResolvedValue(undefined)
    mockSubcollectionGet.mockReset()
    mockSubcollectionGet.mockResolvedValue({ docs: [] })
    // Default: owner role, project exists
    mockGetProjectRole.mockResolvedValue('owner')
    mockDocGet.mockResolvedValue({ exists: true, data: () => ({ title: 'Test' }) })
  })

  it('returns 400 when project_id is missing', async () => {
    const res = await DELETE(makeDeleteRequest())
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toBe('project_id is required')
  })

  it('returns 403 when caller is not owner', async () => {
    mockGetProjectRole.mockResolvedValue('builder')
    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(403)
  })

  it('returns 404 when project does not exist', async () => {
    mockDocGet.mockResolvedValue({ exists: false })
    const res = await DELETE(makeDeleteRequest('proj-missing'))
    expect(res.status).toBe(404)
    const data = await res.json()
    expect(data.error).toBe('Project not found')
  })

  it('deletes project and all related docs', async () => {
    // Sessions with messages
    const sessionRef = { collection: 'sessions', id: 'sess-1' }
    const messageRef = { collection: 'messages', id: 'msg-1' }
    const briefRef = { collection: () => ({ get: async () => ({ docs: [] }) }), id: 'brief-1' }
    const memberRef = { collection: 'project_members', id: 'member-1' }
    const fileRef = { collection: 'files', id: 'file-1' }

    // Mock subcollection queries based on collection name
    mockWhereGet.mockImplementation(async () => {
      // Determine which collection is being queried by checking mockWhere calls
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const lastWhereCall = (mockWhere.mock.calls as any[]).at(-1)
      const field = lastWhereCall?.[0] as string

      if (field === 'project_id') {
        // Could be sessions, briefs, members, or files — determine by lastCollectionName
        if (lastCollectionName === 'sessions') {
          return {
            docs: [{ id: 'sess-1', ref: sessionRef }],
          }
        }
        if (lastCollectionName === 'briefs') {
          return { docs: [{ id: 'brief-1', ref: briefRef }] }
        }
        if (lastCollectionName === 'project_members') {
          return { docs: [{ id: 'member-1', ref: memberRef }] }
        }
        if (lastCollectionName === 'files') {
          return {
            docs: [{ id: 'file-1', ref: fileRef, data: () => ({ storage_path: 'projects/proj-1/file-1.pdf' }) }],
          }
        }
      }
      if (field === 'session_id') {
        // Messages for a session
        return { docs: [{ id: 'msg-1', ref: messageRef }] }
      }
      return { docs: [] }
    })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.deleted).toBe(true)
    expect(data.project_id).toBe('proj-1')

    // Should have batch-deleted: message + session + brief + member + file + project = 6 refs
    expect(mockBatchDelete.mock.calls.length).toBe(6)
    expect(mockBatchCommit).toHaveBeenCalled()
    // And dropped the file's S3 object
    expect(mockDeleteS3Object).toHaveBeenCalledWith('projects/proj-1/file-1.pdf')
  })

  it('also deletes each brief\'s archived versions (no subcollection cascade; #194)', async () => {
    const v1 = { id: 'v1' }
    const v2 = { id: 'v2' }
    const briefRef = {
      id: 'brief-1',
      collection: (name: string) => ({
        get: async () => ({
          docs: name === 'versions' ? [{ ref: v1 }, { ref: v2 }] : [],
        }),
      }),
    }
    mockWhereGet.mockImplementation(async () => {
      if (lastCollectionName === 'briefs') return { docs: [{ id: 'brief-1', ref: briefRef }] }
      return { docs: [] }
    })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)
    const deleted = mockBatchDelete.mock.calls.map((c) => c[0])
    expect(deleted).toContain(v1)
    expect(deleted).toContain(v2)
    expect(deleted).toContain(briefRef)
  })

  it('deletes the notes subcollection', async () => {
    const n1 = { id: 'n1' }
    const briefRef = {
      id: 'brief-1',
      collection: (name: string) => ({
        get: async () => ({ docs: name === 'notes' ? [{ ref: n1 }] : [] }),
      }),
    }
    mockWhereGet.mockImplementation(async () => {
      if (lastCollectionName === 'briefs') return { docs: [{ id: 'brief-1', ref: briefRef }] }
      return { docs: [] }
    })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)
    expect(mockBatchDelete.mock.calls.map((c) => c[0])).toContain(n1)
  })

  it("deletes the project's build reports (no subcollection cascade)", async () => {
    const r1 = { id: 'r1' }
    const r2 = { id: 'r2' }
    mockSubcollectionGet.mockImplementation(async (parent: string, sub: string) => ({
      docs: parent === 'projects/proj-1' && sub === 'build_reports' ? [{ ref: r1 }, { ref: r2 }] : [],
    }))
    mockWhereGet.mockResolvedValue({ docs: [] })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)
    expect(mockSubcollectionGet).toHaveBeenCalledWith('projects/proj-1', 'build_reports')
    const deleted = mockBatchDelete.mock.calls.map((c) => c[0])
    expect(deleted).toContain(r1)
    expect(deleted).toContain(r2)
  })

  it("deletes the project's round drafts (top-level round_drafts)", async () => {
    const d1 = { id: 'draft-1' }
    const d2 = { id: 'draft-2' }
    mockWhereGet.mockImplementation(async () => {
      if (lastCollectionName === 'round_drafts') return { docs: [{ ref: d1 }, { ref: d2 }] }
      return { docs: [] }
    })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)
    const deleted = mockBatchDelete.mock.calls.map((c) => c[0])
    expect(deleted).toContain(d1)
    expect(deleted).toContain(d2)
  })

  it("deletes the curator's memory files and each one's archived versions", async () => {
    const v1 = { id: 'v1' }
    const aboutRef = {
      id: 'about',
      collection: (name: string) => ({
        get: async () => ({ docs: name === 'versions' ? [{ ref: v1 }] : [] }),
      }),
    }
    mockSubcollectionGet.mockImplementation(async (parent: string, sub: string) => ({
      docs: parent === 'projects/proj-1' && sub === 'curator_memory' ? [{ ref: aboutRef }] : [],
    }))
    mockWhereGet.mockResolvedValue({ docs: [] })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)
    expect(mockSubcollectionGet).toHaveBeenCalledWith('projects/proj-1', 'curator_memory')
    const deleted = mockBatchDelete.mock.calls.map((c) => c[0])
    expect(deleted).toContain(aboutRef)
    expect(deleted).toContain(v1)
  })

  it("deletes the project's emails (top-level project_emails, email-in)", async () => {
    const e1 = { id: 'em1_proj-1' }
    const e2 = { id: 'em2_proj-1' }
    mockWhereGet.mockImplementation(async () => {
      if (lastCollectionName === 'project_emails') return { docs: [{ ref: e1 }, { ref: e2 }] }
      return { docs: [] }
    })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)
    expect(mockCollection).toHaveBeenCalledWith('project_emails')
    expect(mockWhere).toHaveBeenCalledWith('project_id', '==', 'proj-1')
    const deleted = mockBatchDelete.mock.calls.map((c) => c[0])
    expect(deleted).toContain(e1)
    expect(deleted).toContain(e2)
  })

  it('deletes S3 objects for ready files but skips pending ones', async () => {
    mockWhereGet.mockImplementation(async () => {
      if (lastCollectionName === 'files') {
        return {
          docs: [
            { id: 'f-ready', ref: { collection: 'files', id: 'f-ready' }, data: () => ({ storage_path: 'projects/p/ready.png' }) },
            { id: 'f-pending', ref: { collection: 'files', id: 'f-pending' }, data: () => ({ storage_path: undefined }) },
          ],
        }
      }
      return { docs: [] }
    })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)

    // Only the ready file has an S3 object to drop
    expect(mockDeleteS3Object).toHaveBeenCalledTimes(1)
    expect(mockDeleteS3Object).toHaveBeenCalledWith('projects/p/ready.png')
    // Both file docs + the project doc get batch-deleted (3 refs)
    expect(mockBatchDelete.mock.calls.length).toBe(3)
  })

  it('still deletes the file doc when its S3 delete fails', async () => {
    mockDeleteS3Object.mockRejectedValue(new Error('S3 down'))
    mockWhereGet.mockImplementation(async () => {
      if (lastCollectionName === 'files') {
        return {
          docs: [
            { id: 'f-1', ref: { collection: 'files', id: 'f-1' }, data: () => ({ storage_path: 'projects/p/x.pdf' }) },
          ],
        }
      }
      return { docs: [] }
    })

    const res = await DELETE(makeDeleteRequest('proj-1'))
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.deleted).toBe(true)
    // file doc + project doc still batch-deleted despite the S3 failure
    expect(mockBatchDelete.mock.calls.length).toBe(2)
    expect(mockBatchCommit).toHaveBeenCalled()
  })

  it('handles project with no sessions', async () => {
    // All subcollection queries return empty
    mockWhereGet.mockResolvedValue({ docs: [] })

    const res = await DELETE(makeDeleteRequest('proj-empty'))
    expect(res.status).toBe(200)

    const data = await res.json()
    expect(data.deleted).toBe(true)
    expect(data.project_id).toBe('proj-empty')

    // Should still delete the project doc itself (1 ref)
    expect(mockBatchDelete.mock.calls.length).toBe(1)
    expect(mockBatchCommit).toHaveBeenCalled()
  })
})
