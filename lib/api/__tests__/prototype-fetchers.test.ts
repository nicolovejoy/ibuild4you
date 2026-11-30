import { describe, it, expect } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { fetchPrototypeFeedback } from '../prototype-feedback'
import { fetchPrototypeContext } from '../prototype-context'
import { feedbackIdsForBrief } from '../apps'

// Fake db: apps.where('brief_id','==',x).limit(1).get(), and for the row
// collections where('project_id','==',x).orderBy().limit(n).get().
type Row = Record<string, unknown>
function makeDb(apps: Record<string, Row>, rows: Record<string, Record<string, Row>>) {
  return {
    collection: (name: string) => {
      if (name === 'apps') {
        return {
          where: (field: string, _op: string, v: string) => ({
            limit: () => ({
              get: async () => {
                const docs = Object.entries(apps)
                  .filter(([, a]) => a[field] === v)
                  .map(([id, a]) => ({ id, data: () => a }))
                return { empty: docs.length === 0, docs }
              },
            }),
          }),
        }
      }
      const coll = rows[name] ?? {}
      return {
        where: (_f: string, _op: string, v: string) => ({
          orderBy: () => ({
            limit: (n: number) => ({
              get: async () => {
                const docs = Object.entries(coll)
                  .filter(([, r]) => r.project_id === v)
                  .sort(([, a], [, b]) => String(b.created_at).localeCompare(String(a.created_at)))
                  .slice(0, n)
                  .map(([id, r]) => ({ id, data: () => r }))
                return { empty: docs.length === 0, docs }
              },
            }),
          }),
        }),
      }
    },
  } as unknown as Firestore
}

const NOW = new Date('2026-10-29T12:00:00Z').getTime()
const app = { slug: 'byside', legacy_slugs: ['old-brief-slug'], brief_id: 'brief-doc-1' }

describe('feedbackIdsForBrief', () => {
  it('returns canonical + legacy slugs for the linked app', async () => {
    const db = makeDb({ byside: app }, {})
    expect(await feedbackIdsForBrief(db, 'brief-doc-1', 'old-brief-slug')).toEqual([
      'byside',
      'old-brief-slug',
    ])
  })
  it('falls back to the brief slug when no app links the brief', async () => {
    const db = makeDb({ byside: app }, {})
    expect(await feedbackIdsForBrief(db, 'other-doc', 'some-brief')).toEqual(['some-brief'])
  })
})

describe('fetchPrototypeFeedback', () => {
  const fb = (body: string, at: string, pid: string) => ({
    project_id: pid,
    body,
    category: 'bug',
    route: '/x',
    created_at: at,
  })
  it('merges rows under the canonical and legacy ids', async () => {
    const db = makeDb(
      { byside: app },
      {
        feedback: {
          a: fb('canonical note', '2026-10-28T10:00:00Z', 'byside'),
          b: fb('legacy note', '2026-10-27T10:00:00Z', 'old-brief-slug'),
        },
      }
    )
    const items = JSON.stringify(await fetchPrototypeFeedback(db, 'brief-doc-1', 'old-brief-slug', NOW))
    expect(items).toContain('canonical note')
    expect(items).toContain('legacy note')
  })
  it('skips archived rows', async () => {
    const db = makeDb(
      { byside: app },
      {
        feedback: {
          a: fb('live note', '2026-10-28T10:00:00Z', 'byside'),
          b: { ...fb('archived note', '2026-10-29T10:00:00Z', 'byside'), archived_at: '2026-11-01T00:00:00Z' },
        },
      }
    )
    const items = JSON.stringify(await fetchPrototypeFeedback(db, 'brief-doc-1', 'old-brief-slug', NOW))
    expect(items).toContain('live note')
    expect(items).not.toContain('archived note')
  })
  it('skips rows still stored as spam', async () => {
    const db = makeDb(
      { byside: app },
      {
        feedback: {
          a: fb('live note', '2026-10-28T10:00:00Z', 'byside'),
          b: { ...fb('spam note', '2026-10-29T10:00:00Z', 'byside'), status: 'spam' },
        },
      }
    )
    const items = JSON.stringify(await fetchPrototypeFeedback(db, 'brief-doc-1', 'old-brief-slug', NOW))
    expect(items).toContain('live note')
    expect(items).not.toContain('spam note')
  })
  it('counts a closed row and does not list it', async () => {
    const db = makeDb(
      { byside: app },
      {
        feedback: {
          a: { ...fb('closed note', '2026-10-28T10:00:00Z', 'byside'), status: 'closed' },
          b: fb('open note', '2026-10-27T10:00:00Z', 'byside'),
        },
      }
    )
    const out = await fetchPrototypeFeedback(db, 'brief-doc-1', 'old-brief-slug', NOW)
    expect(out.items.map((i) => i.body)).toEqual(['open note'])
    expect(out.closedCount).toBe(1)
  })
  it('lists an open row older than 8 closed ones (the old limit of 8 newest rows hid it)', async () => {
    const feedback: Record<string, Row> = { old: fb('old open note', '2026-09-01T10:00:00Z', 'byside') }
    for (let i = 0; i < 10; i++) {
      feedback[`c${i}`] = { ...fb(`closed ${i}`, `2026-10-${10 + i}T10:00:00Z`, 'byside'), status: 'closed' }
    }
    const out = await fetchPrototypeFeedback(makeDb({ byside: app }, { feedback }), 'brief-doc-1', 'old-brief-slug', NOW)
    expect(out.items.map((i) => i.body)).toEqual(['old open note'])
    expect(out.closedCount).toBe(10)
  })
  it('carries the Firestore doc id on each item', async () => {
    const db = makeDb(
      { byside: app },
      {
        feedback: {
          'doc-a': fb('first note', '2026-10-28T10:00:00Z', 'byside'),
          'doc-b': fb('second note', '2026-10-27T10:00:00Z', 'old-brief-slug'),
        },
      }
    )
    const out = await fetchPrototypeFeedback(db, 'brief-doc-1', 'old-brief-slug', NOW)
    expect(out.items.map((i) => [i.body, i.id])).toEqual([
      ['first note', 'doc-a'],
      ['second note', 'doc-b'],
    ])
  })
  it('carries the sender from the stored row', async () => {
    const db = makeDb(
      { byside: app },
      {
        feedback: {
          a: { ...fb('note', '2026-10-28T10:00:00Z', 'byside'), submitter_email: 'd@example.com', submitter_email_verified: true },
        },
      }
    )
    const out = await fetchPrototypeFeedback(db, 'brief-doc-1', 'old-brief-slug', NOW)
    expect(out.items[0].sender).toEqual({ address: 'd@example.com', verified: true })
  })
  it('with no slug, or no rows, answers an empty summary', async () => {
    const empty = { items: [], closedCount: 0, notShownCount: 0 }
    expect(await fetchPrototypeFeedback(makeDb({}, {}), 'doc-9', null, NOW)).toEqual(empty)
    expect(await fetchPrototypeFeedback(makeDb({}, {}), 'doc-9', 'plain-brief', NOW)).toEqual(empty)
  })
  it('with no app, reads only the brief slug', async () => {
    const db = makeDb(
      {},
      {
        feedback: {
          a: fb('brief note', '2026-10-28T10:00:00Z', 'plain-brief'),
          b: fb('stranger', '2026-10-27T10:00:00Z', 'byside'),
        },
      }
    )
    const items = JSON.stringify(await fetchPrototypeFeedback(db, 'doc-9', 'plain-brief', NOW))
    expect(items).toContain('brief note')
    expect(items).not.toContain('stranger')
  })
})

describe('fetchPrototypeContext', () => {
  const cap = (outline: string, at: string, pid: string) => ({
    project_id: pid,
    route: '/p',
    title: 'T',
    outline,
    status: 'active',
    created_at: at,
  })
  it('merges captures under the canonical and legacy ids', async () => {
    const db = makeDb(
      { byside: app },
      {
        prototype_context: {
          a: cap('canonical outline', '2026-10-28T10:00:00Z', 'byside'),
          b: cap('legacy outline', '2026-10-27T10:00:00Z', 'old-brief-slug'),
        },
      }
    )
    const items = JSON.stringify(await fetchPrototypeContext(db, 'brief-doc-1', 'old-brief-slug', NOW))
    expect(items).toContain('canonical outline')
    expect(items).toContain('legacy outline')
  })
  it('with no app, reads only the brief slug', async () => {
    const db = makeDb(
      {},
      {
        prototype_context: {
          a: cap('brief outline', '2026-10-28T10:00:00Z', 'plain-brief'),
          b: cap('stranger outline', '2026-10-27T10:00:00Z', 'byside'),
        },
      }
    )
    const items = JSON.stringify(await fetchPrototypeContext(db, 'doc-9', 'plain-brief', NOW))
    expect(items).toContain('brief outline')
    expect(items).not.toContain('stranger outline')
  })
})
