import { describe, it, expect, vi, beforeEach } from 'vitest'
import { applyBriefPaste, wholeBriefDryRun } from '../apply-paste'
import { briefWithoutProvenance } from '@/lib/api/brief-merge'
import { briefSizeChars } from '@/lib/agent/brief-size'
import { overBudgetBrief, rewrittenBrief } from '@/lib/rounds/__tests__/fixtures/over-budget'

// =============================================================================
// applyBriefPaste called directly, with no route in front of it. The route's
// own behaviour is covered in app/api/briefs/__tests__/briefs.test.ts; these
// tests pin the library function's contract, which the round approval relies on:
// a result ({ ok, status, body }) instead of a Response, and nothing written
// when a paste is refused.
// =============================================================================

const mockUpsertBrief = vi.fn()
vi.mock('@/lib/api/briefs', () => ({
  upsertBrief: (...args: unknown[]) => mockUpsertBrief(...args),
}))

const mockListUnfoldedNotes = vi.fn()
const mockFoldNotes = vi.fn()
vi.mock('@/lib/api/brief-notes', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api/brief-notes')>()
  return {
    ...actual,
    listUnfoldedNotes: (...args: unknown[]) => mockListUnfoldedNotes(...args),
    foldNotes: (...args: unknown[]) => mockFoldNotes(...args),
  }
})

const mockFoldReports = vi.fn()
vi.mock('@/lib/build-status/reports', () => ({
  foldReports: (...args: unknown[]) => mockFoldReports(...args),
}))

// An in-memory db: only the "latest brief of a project" query is used.
let storedBrief: { version: number; content: Record<string, unknown> } | null = null
const db = {
  collection: () => ({
    where: () => ({
      orderBy: () => ({
        limit: () => ({
          get: async () =>
            storedBrief
              ? {
                  empty: false,
                  docs: [
                    {
                      id: 'brief-1',
                      data: () => ({
                        project_id: 'proj1',
                        version: storedBrief!.version,
                        content: storedBrief!.content,
                        updated_at: '2026-10-20T18:00:00.000Z',
                        source: 'paste',
                      }),
                    },
                  ],
                }
              : { empty: true, docs: [] },
        }),
      }),
    }),
  }),
} as unknown as FirebaseFirestore.Firestore

const lockedDecision = {
  topic: 'Payment',
  decision: 'Stripe only',
  locked: true,
  decided_in_session: 's1',
  decided_at: '2026-10-01T18:00:00.000Z',
}
const liveContent = {
  problem: 'p',
  target_users: '',
  features: ['Menu'],
  constraints: '',
  additional_context: '',
  decisions: [lockedDecision],
  open_risks: [],
}

const note = (id: string) => ({
  id,
  session_id: `sess-${id}`,
  created_at: '2026-10-25T18:00:00.000Z',
  folded_at: null,
  text: '',
  decisions: [],
  risks_added: [],
  risks_resolved: [],
  lock_reversals: [],
})

describe('applyBriefPaste', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    storedBrief = { version: 3, content: liveContent }
    mockUpsertBrief.mockResolvedValue({ id: 'brief-1', project_id: 'proj1', version: 4, content: liveContent })
    mockListUnfoldedNotes.mockResolvedValue([])
    mockFoldNotes.mockResolvedValue(undefined)
    mockFoldReports.mockResolvedValue([])
  })

  it('a stamped whole-brief paste saves what wholeBriefDryRun says it will', async () => {
    storedBrief = { version: 3, content: overBudgetBrief as unknown as Record<string, unknown> }
    const result = await applyBriefPaste(db, 'proj1', {
      content: rewrittenBrief,
      prep_stamp: { brief_version: 3, note_ids: [] },
    })
    expect(result.ok).toBe(true)
    const dry = wholeBriefDryRun(overBudgetBrief, rewrittenBrief)
    if (!dry.ok) throw new Error(dry.error)
    expect(briefWithoutProvenance(mockUpsertBrief.mock.calls[0][2])).toEqual(dry.content)
  })

  it('a stamped patch with an unlisted note: stale_prep, nothing written or folded', async () => {
    mockListUnfoldedNotes.mockResolvedValue([note('aaa'), note('bbb')])
    const result = await applyBriefPaste(db, 'proj1', {
      patch: { features: ['Loyalty card'] },
      prep_stamp: { brief_version: 3, note_ids: ['aaa'] },
    })
    expect(result).toEqual({
      ok: false,
      status: 409,
      body: {
        error: 'stale_prep',
        unlisted_notes: [{ id: 'bbb', created_at: '2026-10-25T18:00:00.000Z' }],
        live_version: 3,
        prep_version: 3,
      },
    })
    expect(mockUpsertBrief).not.toHaveBeenCalled()
    expect(mockFoldNotes).not.toHaveBeenCalled()
  })

  it('stale by version: the brief moved since the prep', async () => {
    const result = await applyBriefPaste(db, 'proj1', {
      patch: { features: ['Loyalty card'] },
      prep_stamp: { brief_version: 2, note_ids: [] },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(409)
    expect(result.body).toMatchObject({ error: 'stale_prep', live_version: 3, prep_version: 2, unlisted_notes: [] })
    expect(mockUpsertBrief).not.toHaveBeenCalled()
  })

  it('force overrides stale, and folds the listed notes but not the unlisted one', async () => {
    mockListUnfoldedNotes.mockResolvedValue([note('aaa'), note('bbb')])
    const result = await applyBriefPaste(db, 'proj1', {
      patch: { features: ['Loyalty card'] },
      prep_stamp: { brief_version: 3, note_ids: ['aaa'] },
      force: true,
    })
    expect(result.ok).toBe(true)
    expect(mockUpsertBrief).toHaveBeenCalledTimes(1)
    expect(mockFoldNotes).toHaveBeenCalledWith(expect.anything(), 'brief-1', ['aaa'], expect.any(String))
    if (result.ok) expect(result.body.folded).toEqual(['aaa'])
  })

  it('a drop that matches nothing: 400 patch_drop_unmatched, nothing written', async () => {
    const result = await applyBriefPaste(db, 'proj1', {
      patch: { drop: { features: ['Menu', 'Loyalty card'] } },
      prep_stamp: { brief_version: 3, note_ids: [] },
    })
    expect(result).toEqual({
      ok: false,
      status: 400,
      body: {
        error: 'patch_drop_unmatched',
        unmatched: { decisions: [], features: ['Loyalty card'], open_risks: [], queued: [] },
      },
    })
    expect(mockUpsertBrief).not.toHaveBeenCalled()
    expect(mockFoldNotes).not.toHaveBeenCalled()
  })

  it('stale wins over unmatched', async () => {
    const result = await applyBriefPaste(db, 'proj1', {
      patch: { drop: { features: ['Loyalty card'] } },
      prep_stamp: { brief_version: 2, note_ids: [] },
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.status).toBe(409)
    expect(result.body.error).toBe('stale_prep')
  })

  it('a stamped patch cannot replace a locked decision: the lock is restored and named in locks_kept', async () => {
    const result = await applyBriefPaste(db, 'proj1', {
      patch: { decisions: [{ topic: 'Payment', decision: 'Square' }], features: ['Loyalty card'] },
      prep_stamp: { brief_version: 3, note_ids: [] },
    })
    expect(result.ok).toBe(true)
    const saved = mockUpsertBrief.mock.calls[0][2]
    expect(saved.decisions).toEqual([lockedDecision])
    if (result.ok) expect(result.body.locks_kept).toEqual(['Payment'])
  })

  it('a patch that changes nothing writes no version and returns the live one', async () => {
    mockListUnfoldedNotes.mockResolvedValue([note('aaa')])
    const result = await applyBriefPaste(db, 'proj1', {
      patch: {},
      prep_stamp: { brief_version: 3, note_ids: ['aaa'] },
    })
    expect(result.ok).toBe(true)
    expect(mockUpsertBrief).not.toHaveBeenCalled()
    expect(mockFoldNotes).toHaveBeenCalledWith(expect.anything(), 'brief-1', ['aaa'], expect.any(String))
    if (!result.ok) return
    expect(result.body).toMatchObject({ id: 'brief-1', version: 3, folded: ['aaa'], folded_reports: [] })
  })

  it('the answer carries size_chars, the size of the brief as saved', async () => {
    const result = await applyBriefPaste(db, 'proj1', {
      patch: { features: ['Loyalty card'] },
      prep_stamp: { brief_version: 3, note_ids: [] },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.body.size_chars).toBe(briefSizeChars(mockUpsertBrief.mock.calls[0][2]))
  })

  it("a patch that changes nothing answers the live brief's size", async () => {
    const result = await applyBriefPaste(db, 'proj1', {
      patch: {},
      prep_stamp: { brief_version: 3, note_ids: [] },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.body.size_chars).toBe(briefSizeChars(liveContent))
  })

  it('refuses content and patch together, and a patch that is not an object', async () => {
    const both = await applyBriefPaste(db, 'proj1', { content: liveContent, patch: {} })
    expect(both).toEqual({ ok: false, status: 400, body: { error: 'Send either content or patch, not both' } })
    const bad = await applyBriefPaste(db, 'proj1', { patch: 'text' })
    expect(bad).toEqual({ ok: false, status: 400, body: { error: 'patch must be an object' } })
    expect(mockUpsertBrief).not.toHaveBeenCalled()
  })

  it('a whole brief is saved as a paste', async () => {
    const result = await applyBriefPaste(db, 'proj1', { content: { problem: 'New problem' } })
    expect(result.ok).toBe(true)
    expect(mockUpsertBrief).toHaveBeenCalledWith(db, 'proj1', expect.objectContaining({ problem: 'New problem' }), 'paste')
  })
})
