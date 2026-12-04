import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFakeFirestore } from '@/lib/integration/__tests__/fake-firestore'
import { supersedePendingDraft, dismissRound } from '../pending'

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
