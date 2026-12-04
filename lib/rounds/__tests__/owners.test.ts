import { describe, it, expect } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { ownerEmails } from '../owners'
import { NOTIFICATION_EMAILS } from '@/lib/constants'

type Row = Record<string, unknown>

// A fake project_members collection: where() filters by equality, get() returns the rows.
function fakeDb(rows: Row[]): Firestore {
  const query = (filters: [string, unknown][]) => ({
    where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
    get: async () => ({
      docs: rows
        .filter((r) => filters.every(([f, v]) => r[f] === v))
        .map((r) => ({ data: () => r })),
    }),
  })
  return { collection: () => query([]) } as unknown as Firestore
}

describe('ownerEmails', () => {
  it('returns active owners, normalized and deduplicated', async () => {
    const db = fakeDb([
      { project_id: 'p1', role: 'owner', email: 'A@x.com' },
      { project_id: 'p1', role: 'owner', email: 'a@x.com' },
      { project_id: 'p1', role: 'owner', email: 'gone@x.com', removed_at: '2026-11-01T00:00:00.000Z' },
      { project_id: 'p1', role: 'builder', email: 'b@x.com' },
      { project_id: 'p2', role: 'owner', email: 'other@x.com' },
    ])
    expect(await ownerEmails(db, 'p1')).toEqual(['a@x.com'])
  })

  it('falls back to NOTIFICATION_EMAILS when there are no owner rows', async () => {
    const db = fakeDb([{ project_id: 'p1', role: 'builder', email: 'b@x.com' }])
    expect(await ownerEmails(db, 'p1')).toEqual(NOTIFICATION_EMAILS)
  })

  it('returns a copy of the fallback, not the shared array', async () => {
    const db = fakeDb([])
    const emails = await ownerEmails(db, 'p1')
    expect(emails).toEqual(NOTIFICATION_EMAILS)
    expect(emails).not.toBe(NOTIFICATION_EMAILS)
  })

  it('falls back when every owner row is removed', async () => {
    const db = fakeDb([{ project_id: 'p1', role: 'owner', email: 'a@x.com', removed_at: 'x' }])
    expect(await ownerEmails(db, 'p1')).toEqual(NOTIFICATION_EMAILS)
  })
})
