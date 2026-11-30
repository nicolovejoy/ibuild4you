import { describe, it, expect } from 'vitest'
import { closeDecidedReports } from '../close-reports'

type Row = Record<string, unknown>

// A small in-memory stand-in for the feedback collection: runTransaction hands
// the callback a transaction with get and update.
function fakeDb(rows: Record<string, Row>) {
  const db = {
    collection: (name: string) => {
      if (name !== 'feedback') throw new Error(`unexpected collection ${name}`)
      return { doc: (id: string) => ({ id }) }
    },
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const tx = {
        get: async (ref: { id: string }) => ({
          exists: ref.id in rows,
          data: () => rows[ref.id],
        }),
        update: (ref: { id: string }, patch: Row) => {
          rows[ref.id] = { ...rows[ref.id], ...patch }
        },
      }
      return fn(tx)
    },
  }
  return db as unknown as FirebaseFirestore.Firestore
}

// 2026-12-01 03:00 UTC is still 2026-11-30 in Pacific time.
const ctx = { briefId: 'b1', noteId: 'n1', now: new Date('2026-12-01T03:00:00Z') }
const decided = (id: string) => [{ feedback_id: id, decision: 'Not worth doing.' }]
const LINE = 'Closed from the conversation of 2026-11-30: Not worth doing.'

describe('closeDecidedReports', () => {
  it('closes an open row and records who closed it', async () => {
    const rows: Record<string, Row> = {
      f1: { status: 'open', internal_notes: null, updated_at: 'old' },
    }
    const result = await closeDecidedReports(fakeDb(rows), decided('f1'), ctx)
    expect(result).toEqual({ closed: 1, skipped: 0 })
    expect(rows.f1.status).toBe('closed')
    expect(rows.f1.updated_at).toBe('2026-12-01T03:00:00.000Z')
    expect(rows.f1.internal_notes).toBe(LINE)
    expect(rows.f1.closed_by).toEqual({ kind: 'note', brief_id: 'b1', note_id: 'n1' })
  })

  it('appends to existing internal notes after a newline', async () => {
    const rows: Record<string, Row> = { f1: { status: 'open', internal_notes: 'seen' } }
    await closeDecidedReports(fakeDb(rows), decided('f1'), ctx)
    expect(rows.f1.internal_notes).toBe(`seen\n${LINE}`)
  })

  it('writes the line alone when internal notes are empty or null', async () => {
    const rows: Record<string, Row> = {
      a: { status: 'open', internal_notes: '' },
      b: { status: 'open', internal_notes: null },
      c: { status: 'open' },
    }
    await closeDecidedReports(
      fakeDb(rows),
      [...decided('a'), ...decided('b'), ...decided('c')],
      ctx
    )
    expect(rows.a.internal_notes).toBe(LINE)
    expect(rows.b.internal_notes).toBe(LINE)
    expect(rows.c.internal_notes).toBe(LINE)
  })

  it('closes a row still stored with the legacy status new', async () => {
    const rows: Record<string, Row> = { f1: { status: 'new', internal_notes: null } }
    const result = await closeDecidedReports(fakeDb(rows), decided('f1'), ctx)
    expect(result).toEqual({ closed: 1, skipped: 0 })
    expect(rows.f1.status).toBe('closed')
  })

  it('leaves closed, archived, spam and missing rows alone and counts them skipped', async () => {
    const rows: Record<string, Row> = {
      closed: { status: 'closed', internal_notes: 'x' },
      archived: { status: 'open', archived_at: '2026-11-01T00:00:00Z', internal_notes: 'x' },
      spam: { status: 'spam', internal_notes: 'x' },
    }
    const before = JSON.parse(JSON.stringify(rows))
    const result = await closeDecidedReports(
      fakeDb(rows),
      [...decided('closed'), ...decided('archived'), ...decided('spam'), ...decided('missing')],
      ctx
    )
    expect(result).toEqual({ closed: 0, skipped: 4 })
    expect(rows).toEqual(before)
  })

  it('uses a null note id as given', async () => {
    const rows: Record<string, Row> = { f1: { status: 'open' } }
    await closeDecidedReports(fakeDb(rows), decided('f1'), { ...ctx, noteId: null })
    expect(rows.f1.closed_by).toEqual({ kind: 'note', brief_id: 'b1', note_id: null })
  })
})
