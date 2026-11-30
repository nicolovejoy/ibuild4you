import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { POST } from '../share/route'

// =============================================================================
// POST /api/projects/share — invite a person to a brief (builder+).
//
// Focus: multi-person invites must NOT clobber the project's `requester_email`.
// The first share sets requester_email/shared_at; inviting a *second* distinct
// person creates a new project_members row but leaves the originator's identity
// on the project doc untouched.
// =============================================================================

// Captured writes.
const memberAdds: Record<string, unknown>[] = []
const projectUpdates: Record<string, unknown>[] = []
const approvedSets: Record<string, unknown>[] = []

let lastCollection = ''
// Per-test project doc data (controls whether requester_email is already set).
let projectDocData: Record<string, unknown> = {}
// Whether an existing member with the invited email already exists.
let existingMemberEmpty = true
// The rows the invited email matches, when a test needs more than "one active
// row" (#295: removed rows). null = fall back to existingMemberEmpty.
let invitedRows: Record<string, unknown>[] | null = null
const memberUpdates: Record<string, unknown>[] = []

const mockProjectDocGet = vi.fn(async () => ({ exists: true, data: () => projectDocData }))
const mockProjectDocUpdate = vi.fn(async (data: Record<string, unknown>) => {
  projectUpdates.push(data)
})

function membersWhereChain() {
  // .where().where().get() — every row for the invited email
  const get = async () => {
    const rows = invitedRows ?? (existingMemberEmpty ? [] : [{}])
    return {
      empty: rows.length === 0,
      docs: rows.map((row) => ({
        ref: { update: vi.fn(async (d: Record<string, unknown>) => { memberUpdates.push({ ...d, _row: row }) }) },
        data: () => row,
      })),
    }
  }
  return { where: () => ({ get, limit: () => ({ get }) }) }
}

// Welcome-on-share fixtures. activeSession null → the welcome block is skipped.
let activeSession: { id: string; data: Record<string, unknown> } | null = null
let allSessions: { id: string; data: Record<string, unknown> }[] = []
const messageAdds: Record<string, unknown>[] = []
const sessionUpdates: Record<string, unknown>[] = []
let sessionHasMessages = false

const mockCollection = vi.fn((name: string) => {
  lastCollection = name
  if (name === 'approved_emails') {
    return { doc: () => ({ set: async (d: Record<string, unknown>) => { approvedSets.push(d) } }) }
  }
  if (name === 'project_members') {
    return {
      where: membersWhereChain,
      add: async (d: Record<string, unknown>) => { memberAdds.push(d); return { id: 'new-member' } },
    }
  }
  if (name === 'projects') {
    return { doc: () => ({ get: mockProjectDocGet, update: mockProjectDocUpdate }) }
  }
  if (name === 'sessions') {
    const toDoc = (s: { id: string; data: Record<string, unknown> }) => ({
      id: s.id,
      data: () => s.data,
      ref: { update: vi.fn(async (d: Record<string, unknown>) => { sessionUpdates.push(d) }) },
    })
    return {
      where: () => ({
        // .where(project).where(status).limit(1).get() — the active session
        where: () => ({
          limit: () => ({
            get: async () => ({ empty: !activeSession, docs: activeSession ? [toDoc(activeSession)] : [] }),
          }),
        }),
        // .where(project).get() — every session on the project
        get: async () => ({ docs: allSessions.map(toDoc) }),
      }),
    }
  }
  if (name === 'messages') {
    return {
      where: () => ({ limit: () => ({ get: async () => ({ empty: !sessionHasMessages }) }) }),
      add: async (d: Record<string, unknown>) => { messageAdds.push(d); return { id: 'msg' } },
    }
  }
  return { where: () => ({}), doc: () => ({}) }
})

const mockGetProjectRole = vi.fn()
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'builder-uid',
    email: 'builder@example.com',
    error: null,
    systemRoles: [],
  })),
  getAdminDb: vi.fn(() => ({ collection: mockCollection })),
  getProjectRole: (...args: unknown[]) => mockGetProjectRole(...args),
  requireRole: (role: string | null, minimum: string) => {
    const levels: Record<string, number> = { maker: 0, apprentice: 1, builder: 2, owner: 3 }
    if (!role || levels[role] < levels[minimum]) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }
    return null
  },
}))

vi.mock('@/lib/agent/welcome-message', () => ({
  generateWelcomeMessage: vi.fn(async () => 'Welcome!'),
}))

// Garm PR A: share/route.ts also mints a password-setup link per invite.
const ensureInviteResetLinkMock = vi.fn(async (email: string) => `https://example.com/reset/${email}`)
vi.mock('@/lib/auth/ensure-invite-account', () => ({
  ensureInviteResetLink: (...args: [string]) => ensureInviteResetLinkMock(...args),
}))

function makeReq(body: Record<string, unknown>) {
  return new Request('http://localhost/api/projects/share', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/projects/share', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    memberAdds.length = 0
    projectUpdates.length = 0
    approvedSets.length = 0
    projectDocData = {}
    existingMemberEmpty = true
    invitedRows = null
    memberUpdates.length = 0
    activeSession = null
    allSessions = []
    messageAdds.length = 0
    sessionUpdates.length = 0
    sessionHasMessages = false
    lastCollection = ''
    mockGetProjectRole.mockResolvedValue('builder')
  })

  it('refuses to invite yourself (#245)', async () => {
    const res = await POST(makeReq({ project_id: 'p1', email: '  Builder@Example.com ', role: 'apprentice' }))
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: "You're already on this brief. You can't invite yourself." })
    expect(memberAdds).toHaveLength(0)
    expect(approvedSets).toHaveLength(0)
    expect(projectUpdates).toHaveLength(0)
  })

  // #306: signed in with your row's second address, inviting your row's main
  // address is inviting yourself (it used to rewrite your own role).
  it('refuses to invite your own main address while signed in with your second address', async () => {
    invitedRows = [
      { role: 'owner', email: 'nico@me.com', also_signs_in_as: 'builder@example.com', removed_at: null },
    ]
    const res = await POST(makeReq({ project_id: 'p1', email: 'Nico@Me.com', role: 'maker' }))
    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: "You're already on this brief. You can't invite yourself." })
    expect(memberAdds).toHaveLength(0)
    expect(memberUpdates).toHaveLength(0)
    expect(approvedSets).toHaveLength(0)
    expect(projectUpdates).toHaveLength(0)
  })

  // #306: an address that is some row's second address is already on the brief.
  // Inviting it would make a second row for the same person.
  it("refuses an address that is another member's also_signs_in_as (409)", async () => {
    invitedRows = [
      { role: 'maker', email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com', removed_at: null },
    ]
    const res = await POST(makeReq({ project_id: 'p1', email: 'Bill@Gmail.com' }))
    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toEqual({
      error: 'bill@gmail.com already signs in as part of another member on this brief.',
    })
    expect(memberAdds).toHaveLength(0)
    expect(memberUpdates).toHaveLength(0)
    expect(approvedSets).toHaveLength(0)
  })

  // The welcome posted into an empty active conversation on share follows the
  // same rule as session creation (lib/sessions/welcome.ts).
  it('posts the welcome into the first conversation on share', async () => {
    projectDocData = { title: 'Cafe App', welcome_message: 'Hi Sam' }
    activeSession = { id: 's1', data: {} }
    allSessions = [activeSession]
    await POST(makeReq({ project_id: 'p1', email: 'first@example.com' }))
    expect(messageAdds.map((m) => m.content)).toEqual(['Hi Sam'])
  })

  it('refreshes agent_model on an empty session at share time (#189)', async () => {
    projectDocData = { title: 'Cafe App', model: 'claude-opus-5-5' }
    activeSession = { id: 's1', data: { agent_model: null } }
    allSessions = [activeSession]
    await POST(makeReq({ project_id: 'p1', email: 'first@example.com' }))
    expect(sessionUpdates.some((u) => u.agent_model === 'claude-opus-5-5')).toBe(true)
  })

  it('keeps agent_model on a session that already has messages (#189)', async () => {
    projectDocData = { title: 'Cafe App', model: 'claude-opus-5-5' }
    activeSession = { id: 's1', data: { agent_model: null } }
    allSessions = [activeSession]
    sessionHasMessages = true
    await POST(makeReq({ project_id: 'p1', email: 'first@example.com' }))
    expect(sessionUpdates.some((u) => 'agent_model' in u)).toBe(false)
  })

  it('does not replay an earlier conversation\'s welcome into an empty return conversation', async () => {
    projectDocData = { title: 'Cafe App', welcome_message: 'Hi Sam' }
    activeSession = { id: 's2', data: {} }
    allSessions = [{ id: 's1', data: { welcome_message: 'Hi Sam' } }, activeSession]
    await POST(makeReq({ project_id: 'p1', email: 'first@example.com' }))
    expect(messageAdds).toHaveLength(0)
  })

  it('posts a new welcome verbatim into an empty return conversation', async () => {
    projectDocData = { title: 'Cafe App', welcome_message: 'Round two: https://app.example.com' }
    activeSession = { id: 's2', data: {} }
    allSessions = [{ id: 's1', data: { welcome_message: 'Hi Sam' } }, activeSession]
    await POST(makeReq({ project_id: 'p1', email: 'first@example.com' }))
    expect(messageAdds.map((m) => m.content)).toEqual(['Round two: https://app.example.com'])
  })

  // #295: the invite used to update the removed row and leave removed_at set,
  // so the email went out and the link answered "not found".
  it('refuses to invite a removed member and writes nothing (#295)', async () => {
    invitedRows = [{ role: 'maker', removed_at: '2026-11-01T00:00:00.000Z' }]
    const res = await POST(makeReq({ project_id: 'p1', email: 'gone@example.com' }))
    expect(res.status).toBe(409)
    const data = await res.json()
    expect(data.error).toMatch(/removed from the brief/)
    expect(memberAdds).toHaveLength(0)
    expect(memberUpdates).toHaveLength(0)
    expect(approvedSets).toHaveLength(0)
    expect(projectUpdates).toHaveLength(0)
    expect(ensureInviteResetLinkMock).not.toHaveBeenCalled()
  })

  it('re-shares onto the active row when a removed row sits beside it (#295)', async () => {
    const active = { role: 'maker', removed_at: null }
    invitedRows = [{ role: 'maker', removed_at: '2026-11-01T00:00:00.000Z' }, active]
    const res = await POST(makeReq({ project_id: 'p1', email: 'back@example.com', role: 'apprentice' }))
    expect(res.status).toBe(200)
    expect(memberAdds).toHaveLength(0)
    expect(memberUpdates).toHaveLength(1)
    expect(memberUpdates[0]._row).toBe(active)
    expect(memberUpdates[0].role).toBe('apprentice')
  })

  it('returns 400 and writes nothing for a malformed email', async () => {
    const res = await POST(makeReq({ project_id: 'p1', email: 'first@example' }))
    expect(res.status).toBe(400)
    expect(memberAdds).toHaveLength(0)
    expect(approvedSets).toHaveLength(0)
  })

  it('first share sets requester_email and shared_at on the project', async () => {
    projectDocData = { title: 'Cafe App' } // no requester yet
    const res = await POST(makeReq({ project_id: 'p1', email: 'first@example.com', brief_role: 'originator' }))
    expect(res.status).toBe(200)
    expect(memberAdds).toHaveLength(1)
    expect(projectUpdates).toHaveLength(1)
    expect(projectUpdates[0].requester_email).toBe('first@example.com')
    expect(projectUpdates[0].shared_at).toBeDefined()
  })

  it('inviting a SECOND distinct person does NOT overwrite requester_email', async () => {
    projectDocData = { title: 'Cafe App', requester_email: 'first@example.com', shared_at: 'earlier' }
    const res = await POST(makeReq({ project_id: 'p1', email: 'second@example.com', brief_role: 'contributor' }))
    expect(res.status).toBe(200)
    // New member row created for the second person.
    expect(memberAdds).toHaveLength(1)
    expect(memberAdds[0].email).toBe('second@example.com')
    expect(memberAdds[0].brief_role).toBe('contributor')
    // Approved for sign-in.
    expect(approvedSets).toHaveLength(1)
    // Project doc requester identity is untouched.
    const update = projectUpdates[0] || {}
    expect(update.requester_email).toBeUndefined()
    expect(update.shared_at).toBeUndefined()
    // Returns the new person's password-setup link. No passcode anywhere —
    // Garm PR D retired passcode auth entirely.
    const data = await res.json()
    expect(data.email).toBe('second@example.com')
    expect(data.passcode).toBeUndefined()
    expect(memberAdds[0].passcode).toBeUndefined()
    expect(data.reset_link).toBe('https://example.com/reset/second@example.com')
    expect(ensureInviteResetLinkMock).toHaveBeenCalledWith('second@example.com')
  })

  it('re-sharing the original requester keeps requester_email and may update name', async () => {
    projectDocData = { title: 'Cafe App', requester_email: 'first@example.com', shared_at: 'earlier' }
    existingMemberEmpty = false // member already exists → role updated in place
    const res = await POST(
      makeReq({ project_id: 'p1', email: 'first@example.com', first_name: 'First', brief_role: 'originator' })
    )
    expect(res.status).toBe(200)
    const update = projectUpdates[0] || {}
    // Same requester — name update allowed, email not clobbered with a different value.
    expect(update.requester_first_name).toBe('First')
  })
})
