import { describe, it, expect, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { checkMemoryUpdates, readCuratorMemory, writeCuratorMemory } from '../memory'
import { MEMORY_FILE_CAP, type MemoryName } from '../types'

// A tiny in-memory Firestore: documents keyed by path ('projects/p1/curator_memory/voice'),
// with doc().get(), doc().set() and nested collection().doc() paths. Enough for
// the memory store, not a general fake.
type Data = Record<string, unknown>

function fakeDb(docs: Record<string, Data> = {}) {
  const collection = (path: string): unknown => ({
    doc: (id: string) => {
      const docPath = `${path}/${id}`
      return {
        get: async () => ({ id, exists: docs[docPath] !== undefined, data: () => docs[docPath] }),
        set: async (data: Data) => {
          docs[docPath] = data
        },
        collection: (sub: string) => collection(`${docPath}/${sub}`),
      }
    },
  })
  // Transactions apply at once, as in the shared fake: tests are single-threaded.
  type Ref = { get: () => Promise<unknown>; set: (data: Data) => Promise<void> }
  const runTransaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      get: (ref: Ref) => ref.get(),
      set: (ref: Ref, data: Data) => {
        void ref.set(data)
      },
    })
  )
  return { db: { collection, runTransaction } as unknown as Firestore, docs, runTransaction }
}

function memory(overrides: Partial<Record<MemoryName, string>> = {}): Record<MemoryName, string> {
  return { about: '', voice: '', promises: '', ...overrides }
}

describe('readCuratorMemory', () => {
  it('reads missing memory docs as empty text', async () => {
    const { db } = fakeDb({ 'projects/p1': { title: 'x' } })
    expect(await readCuratorMemory(db, 'p1')).toEqual({ about: '', voice: '', promises: '' })
  })

  it('reads the text of the docs that exist', async () => {
    const { db } = fakeDb({
      'projects/p1/curator_memory/voice': { text: 'Short, in French.', version: 1 },
    })
    expect(await readCuratorMemory(db, 'p1')).toEqual({
      about: '',
      voice: 'Short, in French.',
      promises: '',
    })
  })
})

describe('writeCuratorMemory', () => {
  it('versions each write and archives the old text', async () => {
    const { db, docs } = fakeDb()
    const first = await writeCuratorMemory(
      db,
      'p1',
      'voice',
      'First text',
      'seed',
      '2026-12-03T10:00:00.000Z'
    )
    const second = await writeCuratorMemory(
      db,
      'p1',
      'voice',
      'Second text',
      'curator',
      '2026-12-04T10:00:00.000Z'
    )

    expect(first).toBe(1)
    expect(second).toBe(2)
    expect(docs['projects/p1/curator_memory/voice']).toEqual({
      text: 'Second text',
      updated_at: '2026-12-04T10:00:00.000Z',
      updated_by: 'curator',
      version: 2,
    })
    // The first text is kept under its own version number.
    expect(docs['projects/p1/curator_memory/voice/versions/1']).toMatchObject({
      text: 'First text',
      updated_by: 'seed',
      version: 1,
    })
    // A first write has nothing to archive.
    expect(docs['projects/p1/curator_memory/voice/versions/0']).toBeUndefined()
  })

  it('writes inside one transaction', async () => {
    const { db, runTransaction } = fakeDb({
      'projects/p1/curator_memory/voice': { text: 'Old', version: 1 },
    })
    await writeCuratorMemory(db, 'p1', 'voice', 'New', 'curator', '2026-12-04T10:00:00.000Z')
    expect(runTransaction).toHaveBeenCalledTimes(1)
  })
})

describe('checkMemoryUpdates', () => {
  it('accepts a valid update', () => {
    const result = checkMemoryUpdates(memory(), [{ file: 'about', text: 'x' }])
    expect(result).toEqual({ accepted: [{ file: 'about', text: 'x' }], refused: [] })
  })

  it('refuses an unknown file name', () => {
    const result = checkMemoryUpdates(memory(), [{ file: 'secrets', text: 'x' }])
    expect(result.accepted).toEqual([])
    expect(result.refused).toEqual([{ file: 'secrets', reason: 'unknown_file' }])
  })

  it('refuses a non-string text as unknown_file', () => {
    const result = checkMemoryUpdates(memory(), [{ file: 'about', text: 5 }])
    expect(result.accepted).toEqual([])
    expect(result.refused).toEqual([{ file: 'about', reason: 'unknown_file' }])
  })

  it('refuses a text over the file cap', () => {
    const result = checkMemoryUpdates(memory(), [
      { file: 'voice', text: 'a'.repeat(MEMORY_FILE_CAP + 1) },
    ])
    expect(result.accepted).toEqual([])
    expect(result.refused).toEqual([{ file: 'voice', reason: 'over_file_cap' }])
  })

  it('refuses an update that would push the three files over the total cap', () => {
    const current = memory({ about: 'a'.repeat(3900), voice: 'b'.repeat(3900) })
    const result = checkMemoryUpdates(current, [{ file: 'promises', text: 'c'.repeat(3000) }])
    expect(result.accepted).toEqual([])
    expect(result.refused).toEqual([{ file: 'promises', reason: 'over_total_cap' }])
  })

  it('counts earlier accepted updates in place when checking the total', () => {
    const current = memory({ about: 'a'.repeat(3900), voice: 'b'.repeat(3900) })
    const result = checkMemoryUpdates(current, [
      { file: 'about', text: 'a'.repeat(100) },
      { file: 'promises', text: 'c'.repeat(3000) },
    ])
    expect(result.refused).toEqual([])
    expect(result.accepted.map((u) => u.file)).toEqual(['about', 'promises'])
  })

  it('lets a later update to the same file replace an earlier one', () => {
    const result = checkMemoryUpdates(memory(), [
      { file: 'about', text: 'first' },
      { file: 'about', text: 'second' },
    ])
    expect(result.refused).toEqual([])
    expect(result.accepted).toEqual([{ file: 'about', text: 'second' }])
  })

  it('returns nothing when the raw value is not an array', () => {
    expect(checkMemoryUpdates(memory(), 'nope')).toEqual({ accepted: [], refused: [] })
    expect(checkMemoryUpdates(memory(), undefined)).toEqual({ accepted: [], refused: [] })
  })
})
