import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFakeFirestore } from '@/lib/integration/__tests__/fake-firestore'
import { supersedePendingDraft, dismissRound, closeUnfitPending } from '../pending'
import { interruptedClose } from '../claim'
import { failedInputKey } from '../budget'

let fake: ReturnType<typeof createFakeFirestore>
let logs: string[]
let errors: string[]

const events = (lines: string[]) => lines.map((l) => JSON.parse(l) as Record<string, unknown>)

function seed(state: string, pointer: string | null = 'd1') {
  fake.seed('projects', 'p1', { title: 'Shapes', round_draft_pending_id: pointer })
  fake.seed('round_drafts', 'd1', { project_id: 'p1', state })
}

beforeEach(() => {
  fake = createFakeFirestore()
  logs = []
  errors = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logs.push(line)
  })
  vi.spyOn(console, 'error').mockImplementation((line: string) => {
    errors.push(line)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('supersedePendingDraft', () => {
  it('a pending draft becomes superseded and the pointer is cleared', async () => {
    seed('pending')
    expect(await supersedePendingDraft(fake.db, 'p1')).toBe('d1')
    expect(fake.get('round_drafts', 'd1')!.state).toBe('superseded')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBeNull()
  })

  it('an applying draft is left alone', async () => {
    seed('applying')
    expect(await supersedePendingDraft(fake.db, 'p1')).toBeNull()
    expect(fake.get('round_drafts', 'd1')!.state).toBe('applying')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBe('d1')
  })

  it('no pointer returns null', async () => {
    seed('pending', null)
    expect(await supersedePendingDraft(fake.db, 'p1')).toBeNull()
    expect(fake.get('round_drafts', 'd1')!.state).toBe('pending')
  })

  it('an unknown project returns null', async () => {
    expect(await supersedePendingDraft(fake.db, 'nope')).toBeNull()
  })

  it('a Firestore error returns null and logs', async () => {
    seed('pending')
    const broken = {
      collection: fake.db.collection.bind(fake.db),
      runTransaction: () => Promise.reject(new Error('firestore down')),
    } as unknown as typeof fake.db
    expect(await supersedePendingDraft(broken, 'p1')).toBeNull()
    expect(events(errors)).toEqual([
      expect.objectContaining({
        event: 'round_draft_supersede_failed',
        project_id: 'p1',
        error: 'firestore down',
      }),
    ])
  })
})

describe('dismissRound', () => {
  it('dismiss moves pending to dismissed', async () => {
    seed('pending')
    const res = await dismissRound(fake.db, 'd1')
    expect(res).toEqual({ status: 200, body: { draft_id: 'd1', state: 'dismissed' } })
    expect(fake.get('round_drafts', 'd1')!.state).toBe('dismissed')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBeNull()
    expect(events(logs)).toEqual([
      { event: 'round_draft_dismissed', project_id: 'p1', draft_id: 'd1' },
    ])
  })

  it('dismiss stores the key of what the draft read, so the daily check does not redraft it', async () => {
    fake.seed('projects', 'p1', { title: 'Shapes', round_draft_pending_id: 'd1' })
    fake.seed('round_drafts', 'd1', {
      project_id: 'p1',
      state: 'pending',
      stamp: { brief_version: 5, note_ids: ['n1'], report_ids: ['r1'] },
      basis: {
        payload_pasted_at: '2026-12-01T10:00:00.000Z',
        maker_answered_at: '2026-12-02T10:00:00.000Z',
      },
    })
    await dismissRound(fake.db, 'd1')
    expect(fake.get('projects', 'p1')!.round_draft_dismissed_key).toBe(
      failedInputKey({
        briefVersion: 5,
        noteIds: ['n1'],
        reportIds: ['r1'],
        makerAnsweredAt: '2026-12-02T10:00:00.000Z',
        payloadPastedAt: '2026-12-01T10:00:00.000Z',
      })
    )
  })

  it('dismiss on a draft that is not pending stores no key', async () => {
    seed('applied')
    await dismissRound(fake.db, 'd1')
    expect(fake.get('projects', 'p1')!.round_draft_dismissed_key).toBeUndefined()
  })

  it('dismiss keeps a pointer that names a newer draft', async () => {
    seed('pending', 'd2')
    await dismissRound(fake.db, 'd1')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBe('d2')
  })

  it('dismiss on an applied draft is 409 not_pending', async () => {
    seed('applied', null)
    const res = await dismissRound(fake.db, 'd1')
    expect(res).toEqual({ status: 409, body: { error: 'not_pending', state: 'applied' } })
    expect(fake.get('round_drafts', 'd1')!.state).toBe('applied')
    expect(logs).toEqual([])
  })

  it('dismiss on an unknown draft is 404', async () => {
    const res = await dismissRound(fake.db, 'nope')
    expect(res.status).toBe(404)
  })
})

describe('closeUnfitPending', () => {
  const NOW = new Date('2026-12-03T14:00:00.000Z')
  const PASTED = '2026-12-01T10:00:00.000Z'
  const live = { briefVersion: 5, unfoldedNoteIds: ['n1'], payloadPastedAt: PASTED }
  const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()

  // A pending draft made from brief v5 with note n1, a day before NOW.
  function seedDraft(fields: Record<string, unknown> = {}) {
    fake.seed('projects', 'p1', { title: 'Shapes', round_draft_pending_id: 'd1' })
    fake.seed('round_drafts', 'd1', {
      project_id: 'p1',
      state: 'pending',
      stamp: { brief_version: 5, note_ids: ['n1'], report_ids: [] },
      basis: { payload_pasted_at: PASTED, maker_answered_at: null },
      created_at: ago(24 * 60 * 60 * 1000),
      ...fields,
    })
  }

  it('no pointer gives none', async () => {
    fake.seed('projects', 'p1', { title: 'Shapes', round_draft_pending_id: null })
    expect(await closeUnfitPending(fake.db, 'p1', live, NOW)).toBe('none')
  })

  it('a missing project gives none', async () => {
    expect(await closeUnfitPending(fake.db, 'nope', live, NOW)).toBe('none')
  })

  it('a pointer to a missing draft gives none and clears the pointer', async () => {
    fake.seed('projects', 'p1', { title: 'Shapes', round_draft_pending_id: 'gone' })
    expect(await closeUnfitPending(fake.db, 'p1', live, NOW)).toBe('none')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBeNull()
  })

  it('a pending draft that fits gives fresh and writes nothing', async () => {
    seedDraft()
    const projectBefore = structuredClone(fake.get('projects', 'p1'))
    const draftBefore = structuredClone(fake.get('round_drafts', 'd1'))
    expect(await closeUnfitPending(fake.db, 'p1', live, NOW)).toBe('fresh')
    expect(fake.get('projects', 'p1')).toEqual(projectBefore)
    expect(fake.get('round_drafts', 'd1')).toEqual(draftBefore)
  })

  it('a newer live brief gives stale: the draft is stale and the pointer cleared', async () => {
    seedDraft()
    expect(await closeUnfitPending(fake.db, 'p1', { ...live, briefVersion: 6 }, NOW)).toBe('stale')
    expect(fake.get('round_drafts', 'd1')!.state).toBe('stale')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBeNull()
  })

  it('a draft 8 days old gives expired: the draft is expired and the pointer cleared', async () => {
    seedDraft({ created_at: ago(8 * 24 * 60 * 60 * 1000) })
    expect(await closeUnfitPending(fake.db, 'p1', live, NOW)).toBe('expired')
    expect(fake.get('round_drafts', 'd1')!.state).toBe('expired')
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBeNull()
  })

  it('an applying draft inside its claim gives applying and writes nothing', async () => {
    seedDraft({ state: 'applying', applying_at: ago(30 * 1000) })
    const projectBefore = structuredClone(fake.get('projects', 'p1'))
    const draftBefore = structuredClone(fake.get('round_drafts', 'd1'))
    expect(await closeUnfitPending(fake.db, 'p1', live, NOW)).toBe('applying')
    expect(fake.get('projects', 'p1')).toEqual(projectBefore)
    expect(fake.get('round_drafts', 'd1')).toEqual(draftBefore)
    expect(logs).toEqual([])
  })

  it('an applying draft past its claim gives interrupted, closes it and logs', async () => {
    seedDraft({ state: 'applying', applying_at: ago(121 * 1000) })
    expect(await closeUnfitPending(fake.db, 'p1', live, NOW)).toBe('interrupted')
    expect(fake.get('round_drafts', 'd1')).toMatchObject(interruptedClose())
    expect(fake.get('projects', 'p1')!.round_draft_pending_id).toBeNull()
    expect(events(logs)).toEqual([
      { event: 'round_approve_failed', project_id: 'p1', draft_id: 'd1', code: 'interrupted' },
    ])
  })
})
