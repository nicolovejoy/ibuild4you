import { describe, it, expect } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { buildPrepForProject } from '../prep-server'
import { buildNextConvoUserContent, prepModeLine } from '../next-convo-prompt'
import { BRIEF_CHAR_BUDGET } from '../brief-size'
import type { BriefContent, BriefNote, BuildReport } from '@/lib/types'

// =============================================================================
// buildPrepForProject: the server-side twin of what the Brief tab's "Copy
// next-convo prep" button does in the browser. The test compares it with
// buildNextConvoUserContent called on the inputs the browser would pass, so the
// two cannot drift apart without a failing test.
// =============================================================================

// A tiny in-memory Firestore: documents keyed by path ('briefs/b1/notes/n1'),
// with the query calls the prep code uses (where ==, orderBy, limit, get, doc,
// collection). Enough for these tests, not a general fake.
type Data = Record<string, unknown>

function fakeDb(docs: Record<string, Data>): Firestore {
  const childrenOf = (collectionPath: string) =>
    Object.entries(docs)
      .filter(([path]) => {
        if (!path.startsWith(collectionPath + '/')) return false
        return !path.slice(collectionPath.length + 1).includes('/')
      })
      .map(([path, data]) => ({ id: path.split('/').pop()!, path, data }))

  const query = (
    collectionPath: string,
    filters: [string, unknown][] = [],
    order: [string, 'asc' | 'desc'] | null = null,
    max: number | null = null
  ): unknown => ({
    where: (field: string, op: string, value: unknown) => {
      if (op !== '==') throw new Error(`fake: unsupported operator ${op}`)
      return query(collectionPath, [...filters, [field, value]], order, max)
    },
    orderBy: (field: string, dir: 'asc' | 'desc' = 'asc') => query(collectionPath, filters, [field, dir], max),
    limit: (n: number) => query(collectionPath, filters, order, n),
    get: async () => {
      // As in Firestore, `== null` does not match a document that lacks the field.
      let rows = childrenOf(collectionPath).filter((r) => filters.every(([f, v]) => f in r.data && r.data[f] === v))
      if (order) {
        const [field, dir] = order
        rows = rows.sort((a, b) => String(a.data[field]).localeCompare(String(b.data[field])))
        // numbers sort by value, not text
        if (typeof rows[0]?.data[field] === 'number') {
          rows = rows.sort((a, b) => (a.data[field] as number) - (b.data[field] as number))
        }
        if (dir === 'desc') rows.reverse()
      }
      if (max !== null) rows = rows.slice(0, max)
      return {
        empty: rows.length === 0,
        docs: rows.map((r) => ({ id: r.id, data: () => r.data })),
      }
    },
  })

  const collection = (path: string): unknown => ({
    ...(query(path) as object),
    doc: (id: string) => ({
      get: async () => {
        const data = docs[`${path}/${id}`]
        return { id, exists: data !== undefined, data: () => data }
      },
      collection: (sub: string) => collection(`${path}/${id}/${sub}`),
    }),
  })

  return { collection } as unknown as Firestore
}

const brief: BriefContent = {
  problem: 'Customers cannot order online',
  target_users: 'Local cafe regulars',
  features: ['Online ordering'],
  constraints: 'Must work on mobile',
  additional_context: '',
  decisions: [{ topic: 'Payments', decision: 'Stripe only', locked: true, decided_in_session: 's1' }],
  open_risks: ['No plan yet for first 10 users'],
}

function note(id: string, created_at: string, folded_at: string | null = null): BriefNote {
  return {
    id,
    session_id: 's1',
    created_at,
    folded_at,
    text: `Text of ${id}`,
    decisions: [],
    risks_added: [],
    risks_resolved: [],
    lock_reversals: [],
  }
}

function report(id: string, posted_at: string, folded_at: string | null = null): BuildReport {
  return {
    id,
    repo: 'org/repo',
    brief_version_checked: 3,
    posted_at,
    folded_at,
    body_hash: 'secret-hash',
    day: '2026-11-20',
    live: [{ what: `Live in ${id}`, checked: 'in production' }],
    merged: [],
    proposed: [],
    questions: [],
  } as unknown as BuildReport
}

// The notes and reports are stored without their id (the id is the doc id).
function stored<T extends { id: string }>(x: T): Data {
  const { id, ...rest } = x
  void id
  return rest
}

const project = { title: "Sam's Cafe", language: 'fr' }

function baseDocs(): Record<string, Data> {
  return {
    'projects/p1': project,
    'briefs/b1': { project_id: 'p1', version: 3, content: brief },
    // An older doc for the same project must lose to version 3.
    'briefs/bOld': { project_id: 'p1', version: 1, content: { ...brief, problem: 'old' } },
    'briefs/b1/notes/n1': stored(note('n1', '2026-11-01T10:00:00.000Z')),
    'briefs/b1/notes/n2': stored(note('n2', '2026-11-02T10:00:00.000Z')),
    'briefs/b1/notes/nFolded': stored(note('nFolded', '2026-10-30T10:00:00.000Z', '2026-10-31T00:00:00.000Z')),
    'projects/p1/build_reports/r1': stored(report('r1', '2026-11-03T10:00:00.000Z')),
    'projects/p1/build_reports/rFolded': stored(report('rFolded', '2026-11-04T10:00:00.000Z', '2026-11-05T00:00:00.000Z')),
    'sessions/s1': { project_id: 'p1', created_at: '2026-10-01T00:00:00.000Z' },
    'sessions/s2': { project_id: 'p1', created_at: '2026-10-02T00:00:00.000Z', status: 'active' },
    'sessions/s3': { project_id: 'p1', created_at: '2026-10-03T00:00:00.000Z', status: 'archived' },
    'sessions/sOther': { project_id: 'p2', created_at: '2026-10-03T00:00:00.000Z' },
  }
}

describe('buildPrepForProject', () => {
  it('gives the same user content and stamp as the browser inputs', async () => {
    const prep = await buildPrepForProject(fakeDb(baseDocs()), 'p1')

    // What the Brief tab would pass: the live brief and its version, the
    // unfolded notes (oldest first), the unfolded reports without body_hash,
    // the newest report time (folded or not), the sessions the list shows.
    const notes = [note('n1', '2026-11-01T10:00:00.000Z'), note('n2', '2026-11-02T10:00:00.000Z')]
    const { body_hash, ...r1 } = report('r1', '2026-11-03T10:00:00.000Z')
    void body_hash
    const stamp = { brief_version: 3, note_ids: ['n1', 'n2'], report_ids: ['r1'] }
    const expected = buildNextConvoUserContent({
      currentBrief: brief,
      notes,
      stamp,
      reports: [r1 as BuildReport],
      latestReportAt: '2026-11-04T10:00:00.000Z',
      projectTitle: "Sam's Cafe",
      sessionCount: 2,
      language: 'fr',
    })

    expect(prep.userContent).toBe(expected)
    expect(prep.stamp).toEqual(stamp)
    expect(prep.hasBriefContent).toBe(true)
    expect(prep.sessionCount).toBe(2)
    expect(prep.projectTitle).toBe("Sam's Cafe")
  })

  it('leaves folded notes and folded reports out of the content and the stamp', async () => {
    const prep = await buildPrepForProject(fakeDb(baseDocs()), 'p1')
    expect(prep.stamp.note_ids).toEqual(['n1', 'n2'])
    expect(prep.stamp.report_ids).toEqual(['r1'])
    expect(prep.userContent).not.toContain('nFolded')
    expect(prep.userContent).not.toContain('rFolded')
    expect(prep.userContent).not.toContain('secret-hash')
  })

  it('does not count archived sessions or another project\'s sessions', async () => {
    const prep = await buildPrepForProject(fakeDb(baseDocs()), 'p1')
    expect(prep.sessionCount).toBe(2)
    expect(prep.userContent).toContain('Sessions so far: 2')
  })

  it('reports the size mode for a brief under budget', async () => {
    const prep = await buildPrepForProject(fakeDb(baseDocs()), 'p1')
    expect(prep.sizeMode).toBe('under')
    expect(prep.modeLine).toBe(prepModeLine(brief))
    expect(prep.briefSizeChars).toBeGreaterThan(0)
    expect(prep.briefSizeChars).toBeLessThan(BRIEF_CHAR_BUDGET)
  })

  it('reports over budget for a brief past the character budget', async () => {
    const big = { ...brief, additional_context: 'x'.repeat(BRIEF_CHAR_BUDGET + 10) }
    const docs = baseDocs()
    docs['briefs/b1'] = { project_id: 'p1', version: 3, content: big }
    const prep = await buildPrepForProject(fakeDb(docs), 'p1')
    expect(prep.sizeMode).toBe('over_budget')
    expect(prep.modeLine).toBe(prepModeLine(big))
  })

  it('says there is no brief content when the project has no brief', async () => {
    const docs: Record<string, Data> = {
      'projects/p1': project,
      'sessions/s1': { project_id: 'p1', created_at: '2026-10-01T00:00:00.000Z' },
    }
    const prep = await buildPrepForProject(fakeDb(docs), 'p1')
    expect(prep.hasBriefContent).toBe(false)
    expect(prep.sizeMode).toBe('no_brief')
    expect(prep.stamp).toEqual({ brief_version: 0, note_ids: [], report_ids: [] })
    expect(prep.userContent).toContain('No brief yet')
  })

  it('says there is no brief content when the brief doc is empty (the note writer makes one)', async () => {
    const docs = baseDocs()
    delete docs['briefs/bOld']
    docs['briefs/b1'] = {
      project_id: 'p1',
      version: 1,
      content: { problem: '', target_users: '', features: [], constraints: '', additional_context: '' },
    }
    const prep = await buildPrepForProject(fakeDb(docs), 'p1')
    expect(prep.hasBriefContent).toBe(false)
    expect(prep.sizeMode).toBe('no_brief')
    expect(prep.stamp.brief_version).toBe(1)
    // The notes that hang on the empty doc are still in the prep and the stamp.
    expect(prep.stamp.note_ids).toEqual(['n1', 'n2'])
    expect(prep.userContent).toContain('No brief yet')
    expect(prep.userContent).toContain('Text of n1')
  })

  it('still lists unfolded reports when the project has no brief doc', async () => {
    const docs: Record<string, Data> = {
      'projects/p1': project,
      'projects/p1/build_reports/r1': stored(report('r1', '2026-11-03T10:00:00.000Z')),
    }
    const prep = await buildPrepForProject(fakeDb(docs), 'p1')
    expect(prep.stamp).toEqual({ brief_version: 0, note_ids: [], report_ids: ['r1'] })
    expect(prep.userContent).toContain('Live in r1')
  })

  it('puts notes and reports oldest first whatever order they were stored in', async () => {
    const docs = baseDocs()
    docs['briefs/b1/notes/n0'] = stored(note('n0', '2026-10-31T10:00:00.000Z'))
    docs['projects/p1/build_reports/r0'] = stored(report('r0', '2026-11-02T10:00:00.000Z'))
    const prep = await buildPrepForProject(fakeDb(docs), 'p1')
    expect(prep.stamp.note_ids).toEqual(['n0', 'n1', 'n2'])
    expect(prep.stamp.report_ids).toEqual(['r0', 'r1'])
  })

  it('throws when the project does not exist', async () => {
    await expect(buildPrepForProject(fakeDb({}), 'missing')).rejects.toThrow('project_not_found')
  })
})
