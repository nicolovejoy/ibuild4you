import { describe, it, expect } from 'vitest'
import { enrichProjects } from '@/lib/api/enrich-projects'

// Dashboard load speed: the brief read does not depend on the sessions, so it
// starts at the same time instead of waiting two round trips behind them. It
// reads only the fields the card needs, not the whole brief.

function gatedDb() {
  const started: string[] = []
  const briefSelect: string[][] = []
  let releaseSessions: () => void = () => {}
  const sessionsGate = new Promise<void>((r) => (releaseSessions = r))

  const query = (name: string) => {
    const q = {
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      select: (...fields: string[]) => {
        if (name === 'briefs') briefSelect.push(fields)
        return q
      },
      async get() {
        started.push(name)
        if (name === 'sessions') await sessionsGate
        const rows =
          name === 'sessions'
            ? [{ id: 's1', status: 'active', created_at: '2026-11-01T00:00:00.000Z' }]
            : name === 'briefs'
              ? [{ id: 'b1', version: 3, updated_at: 'u', content: { decisions: [1, 2], features: [1], open_risks: [{ text: 'q', owner: 'maker' }] } }]
              : []
        const docs = rows.map((r) => ({ id: r.id, data: () => r }))
        return { docs, empty: docs.length === 0, size: docs.length }
      },
    }
    return q
  }
  const db = { collection: (name: string) => query(name) } as unknown as FirebaseFirestore.Firestore
  return { db, started, briefSelect, releaseSessions }
}

describe('enrichProjects load speed', () => {
  it('starts the brief read before the sessions read answers', async () => {
    const { db, started, releaseSessions } = gatedDb()
    const done = enrichProjects(db, [{ id: 'p1', requester_email: 'm@example.com' }])
    await new Promise((r) => setTimeout(r, 0))
    expect(started).toContain('briefs')
    releaseSessions()
    const [p] = await done
    expect(p.brief_version).toBe(3)
    expect(p.brief_decision_count).toBe(2)
    expect(p.brief_feature_count).toBe(1)
    expect(p.brief_maker_question_count).toBe(1)
  })

  it('reads only the brief fields the dashboard card uses', async () => {
    const { db, briefSelect, releaseSessions } = gatedDb()
    releaseSessions()
    await enrichProjects(db, [{ id: 'p1' }])
    expect(briefSelect).toEqual([
      ['version', 'updated_at', 'content.decisions', 'content.features', 'content.open_risks'],
    ])
  })
})
