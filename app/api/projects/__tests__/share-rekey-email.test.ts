import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'
import { PATCH } from '../share/route'

// Per-collection mocks so we can assert each of the three coupled writes
// (approved_emails, project_members, projects) independently.
const memberUpdate = vi.fn()
const projectUpdate = vi.fn()
const approvedSet = vi.fn()
const projectGet = vi.fn()
const membersGet = vi.fn()

// project_members chainable query: .where().where().limit().get() finds the
// originator's row; .where(project).get() reads the whole roster (#306).
const membersLimit = vi.fn(() => ({ get: membersGet }))
let rosterRows: Record<string, unknown>[] = []
const rosterGet = vi.fn(async () => ({
  docs: rosterRows.map((r) => ({ id: r.id as string, data: () => r })),
}))
const membersWhere = vi.fn(() => ({ where: membersWhere, limit: membersLimit, get: rosterGet }))

const mockCollection = vi.fn((name: string) => {
  if (name === 'projects') {
    return { doc: vi.fn(() => ({ get: projectGet, update: projectUpdate })) }
  }
  if (name === 'approved_emails') {
    return { doc: vi.fn(() => ({ set: approvedSet })) }
  }
  // project_members
  return { where: membersWhere }
})

vi.mock('@/lib/firebase/admin', () => ({
  getAdminDb: vi.fn(() => ({ collection: mockCollection })),
  getAdminAuth: vi.fn(),
}))

const mockGetProjectRole = vi.fn()
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'builder-uid',
    email: 'builder@example.com',
    error: null,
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

function patchReq(body: Record<string, unknown>) {
  return new Request('http://localhost/api/projects/share', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('PATCH /api/projects/share — re-key requester email (#12)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetProjectRole.mockResolvedValue('builder')
    projectGet.mockResolvedValue({
      exists: true,
      data: () => ({ requester_email: 'typo@old.com' }),
    })
    membersGet.mockResolvedValue({
      empty: false,
      docs: [{ id: 'maker-row', ref: { update: memberUpdate }, data: () => ({ email: 'typo@old.com' }) }],
    })
    rosterRows = []
  })

  // #306: one address per person. Nothing is written when a check refuses.
  function expectNothingWritten() {
    expect(approvedSet).not.toHaveBeenCalled()
    expect(memberUpdate).not.toHaveBeenCalled()
    expect(projectUpdate).not.toHaveBeenCalled()
  }

  it("refuses the caller's own main address when they are signed in with their second address", async () => {
    rosterRows = [
      { id: 'b1', email: 'nico@me.com', role: 'builder', also_signs_in_as: 'builder@example.com', removed_at: null },
    ]
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'Nico@Me.com' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("You can't set the maker's email to your own.")
    expectNothingWritten()
  })

  it("refuses the caller's own second address", async () => {
    rosterRows = [
      { id: 'b1', email: 'builder@example.com', role: 'builder', also_signs_in_as: 'builder@gmail.com', removed_at: null },
    ]
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'builder@gmail.com' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe("You can't set the maker's email to your own.")
    expectNothingWritten()
  })

  it("refuses the maker row's own second address (409)", async () => {
    membersGet.mockResolvedValue({
      empty: false,
      docs: [
        {
          id: 'maker-row',
          ref: { update: memberUpdate },
          data: () => ({ email: 'typo@old.com', also_signs_in_as: 'bill@gmail.com' }),
        },
      ],
    })
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'Bill@Gmail.com' }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(
      "bill@gmail.com is already this member's second sign-in address. Remove it under People first, then change the email."
    )
    expectNothingWritten()
  })

  it("refuses another active row's main address (409)", async () => {
    rosterRows = [
      { id: 'maker-row', email: 'typo@old.com', role: 'maker', removed_at: null },
      { id: 'tom', email: 'tom@example.com', role: 'maker', removed_at: null },
    ]
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'tom@example.com' }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('tom@example.com already belongs to another member on this brief.')
    expectNothingWritten()
  })

  it("refuses another active row's second address (409)", async () => {
    rosterRows = [
      { id: 'maker-row', email: 'typo@old.com', role: 'maker', removed_at: null },
      { id: 'tom', email: 'tom@example.com', role: 'maker', also_signs_in_as: 'tom@gmail.com', removed_at: null },
    ]
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'tom@gmail.com' }))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('tom@gmail.com already belongs to another member on this brief.')
    expectNothingWritten()
  })

  it('re-keys when only a removed row holds the address', async () => {
    rosterRows = [
      { id: 'maker-row', email: 'typo@old.com', role: 'maker', removed_at: null },
      { id: 'old', email: 'fixed@new.com', role: 'maker', removed_at: '2026-11-01T00:00:00.000Z' },
    ]
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'fixed@new.com' }))
    expect(res.status).toBe(200)
    expect(memberUpdate).toHaveBeenCalledWith(expect.objectContaining({ email: 'fixed@new.com' }))
  })

  it('returns 400 when new_email is missing (passcode reset path retired — PR D)', async () => {
    const res = await PATCH(patchReq({ project_id: 'proj1' }))
    expect(res.status).toBe(400)
    expect(memberUpdate).not.toHaveBeenCalled()
  })

  it('returns 400 and re-keys nothing for a malformed new_email', async () => {
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'fixed@new' }))
    expect(res.status).toBe(400)
    expect(memberUpdate).not.toHaveBeenCalled()
  })

  it("refuses to set the maker's email to the caller's own (#245)", async () => {
    // Padded + mixed case: the guard compares normalized addresses.
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: '  Builder@Example.COM ' }))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toBe("You can't set the maker's email to your own.")
    expect(approvedSet).not.toHaveBeenCalled()
    expect(memberUpdate).not.toHaveBeenCalled()
    expect(projectUpdate).not.toHaveBeenCalled()
  })

  it('returns 403 when caller is a maker', async () => {
    mockGetProjectRole.mockResolvedValue('maker')
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'fixed@new.com' }))
    expect(res.status).toBe(403)
  })

  it('returns 404 when the project does not exist', async () => {
    projectGet.mockResolvedValue({ exists: false })
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'fixed@new.com' }))
    expect(res.status).toBe(404)
  })

  it('approves the new email, re-keys the member, and updates the project', async () => {
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'Fixed@New.com' }))
    expect(res.status).toBe(200)
    const data = await res.json()

    // normalized + returned; no passcode anywhere (retired — PR D)
    expect(data.email).toBe('fixed@new.com')
    expect(data.passcode).toBeUndefined()

    // 1. approved_emails gets the new (normalized) address
    expect(approvedSet).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'fixed@new.com' })
    )

    // 2. member row re-keyed to the new email, and no passcode written
    expect(memberUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'fixed@new.com' })
    )
    expect(memberUpdate.mock.calls[0][0].passcode).toBeUndefined()

    // 3. project.requester_email updated
    expect(projectUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ requester_email: 'fixed@new.com' })
    )
  })

  it('does not delete the old approved_emails entry', async () => {
    // The mock has no delete; assert we never attempt one by ensuring the
    // approved_emails doc was only written via .set (covered above) — there is
    // no .delete in the chain, so a delete call would throw. Sanity: succeeds.
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'fixed@new.com' }))
    expect(res.status).toBe(200)
  })

  it('falls back to the maker-role member when no row matches the old email', async () => {
    // First lookup (by old email) is empty; second (by role) returns the member.
    membersGet
      .mockResolvedValueOnce({ empty: true })
      .mockResolvedValueOnce({
        empty: false,
        docs: [{ ref: { update: memberUpdate }, data: () => ({}) }],
      })
    const res = await PATCH(patchReq({ project_id: 'proj1', new_email: 'fixed@new.com' }))
    expect(res.status).toBe(200)
    expect(memberUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'fixed@new.com' })
    )
  })
})
