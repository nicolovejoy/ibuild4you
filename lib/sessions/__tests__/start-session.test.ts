import { describe, it, expect, vi, beforeEach } from 'vitest'
import { startSession } from '../start'

// =============================================================================
// startSession called directly, with no route in front of it. The route's
// behaviour is covered in app/api/sessions/__tests__/sessions.test.ts; these
// tests pin the library function's contract: a result, not a Response.
// =============================================================================

const batch = { update: vi.fn(), set: vi.fn(), commit: vi.fn(async () => {}) }
let projectExists = true
const emptySnap = { empty: true, size: 0, docs: [] }
// What the sessions queries answer. Empty by default: a first conversation.
let sessionsSnap: unknown = emptySnap
const db = {
  collection: (name: string) => {
    if (name === 'projects') {
      return {
        doc: () => ({
          get: async () => ({
            exists: projectExists,
            data: () => ({ title: 'BySide', session_mode: 'discover' }),
            ref: { id: 'p1' },
          }),
        }),
      }
    }
    if (name === 'sessions') {
      const chain: Record<string, unknown> = {}
      chain.where = () => chain
      chain.get = async () => sessionsSnap
      chain.doc = () => ({ id: 'new-session' })
      return chain
    }
    // messages
    return { doc: () => ({ id: 'new-msg' }), where: () => ({ get: async () => emptySnap }) }
  },
  batch: () => batch,
} as unknown as FirebaseFirestore.Firestore

describe('startSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    projectExists = true
    sessionsSnap = emptySnap
  })

  it('404 when the project does not exist, and nothing is committed', async () => {
    projectExists = false
    const result = await startSession(db, 'p1')
    expect(result).toEqual({ ok: false, status: 404, body: { error: 'Not found' } })
    expect(batch.commit).not.toHaveBeenCalled()
  })

  it('201 with the new session id and the snapshot, stamped with the given time', async () => {
    const result = await startSession(db, 'p1', '2026-12-03T10:00:00.000Z')
    expect(result.ok).toBe(true)
    expect(result.status).toBe(201)
    expect(result.body).toMatchObject({
      id: 'new-session',
      project_id: 'p1',
      status: 'active',
      created_at: '2026-12-03T10:00:00.000Z',
      session_mode: 'discover',
      session_number: 1,
    })
    // A first conversation always opens with a welcome (the default copy here).
    // It is beside the body, not in it: the route's answer does not change.
    expect(result.ok && result.welcomePosted).toBe(true)
    expect(result.body).not.toHaveProperty('welcome_posted')
    expect(batch.commit).toHaveBeenCalledTimes(1)
  })

  it('a return conversation with no new welcome says welcomePosted false', async () => {
    // One earlier, completed conversation; the project has no welcome_message.
    const earlier = { id: 's1', ref: { id: 's1' }, data: () => ({ status: 'completed' }) }
    sessionsSnap = { empty: false, size: 1, docs: [earlier] }
    const result = await startSession(db, 'p1')
    expect(result.ok && result.welcomePosted).toBe(false)
    expect(result.body).toMatchObject({ session_number: 2 })
  })
})
