// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import React from 'react'
import { FeedbackInbox } from '../FeedbackInbox'
import { copy } from '@/lib/copy'

const apiFetch = vi.fn()
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))
vi.mock('@/lib/query/hooks', () => ({ useApps: () => ({ data: [] }) }))
let searchParams = new URLSearchParams()
vi.mock('next/navigation', () => ({ useSearchParams: () => searchParams }))

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  project_id: 'app',
  type: 'bug',
  body: `body ${id}`,
  status: 'open',
  submitter_email: null,
  created_at: '2026-11-01T00:00:00.000Z',
  ...extra,
})

let lists: unknown[][]
let failIds: Set<string>

const json = (data: unknown, ok = true) => ({ ok, json: async () => data })

beforeEach(() => {
  searchParams = new URLSearchParams()
  failIds = new Set()
  lists = [[row('a'), row('b')]]
  apiFetch.mockReset()
  apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url.includes('/replies')) return json([])
    if (url.endsWith('/to-github'))
      return { ok: false, status: 400, json: async () => ({ error: 'App has no github_repo set', code: 'no_repo' }) }
    const m = url.match(/^\/api\/admin\/feedback\/([^/?]+)$/)
    if (m && init?.method) return failIds.has(m[1]) ? json({ error: 'no' }, false) : json({})
    const next = lists.length > 1 ? lists.shift()! : lists[0]
    return json(next)
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const listCalls = () =>
  apiFetch.mock.calls.filter(
    (c) =>
      (typeof c[0] === 'string' && c[0].startsWith('/api/admin/feedback?')) ||
      c[0] === '/api/admin/feedback'
  )
const mutations = (method: string) =>
  apiFetch.mock.calls.filter((c) => c[1]?.method === method)

async function selectBoth() {
  const boxes = await screen.findAllByRole('checkbox', { name: copy.adminFeedback.selectRow })
  fireEvent.click(boxes[0])
  fireEvent.click(boxes[1])
}

describe('FeedbackInbox bulk actions', () => {
  it('checking two rows shows the count and Archive selected', async () => {
    render(<FeedbackInbox />)
    await selectBoth()
    expect(screen.getByText('2 selected')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Archive selected' })).toBeTruthy()
  })

  it('Delete selected is hidden unless canDelete', async () => {
    const { unmount } = render(<FeedbackInbox />)
    await selectBoth()
    expect(screen.queryByRole('button', { name: 'Delete selected' })).toBeNull()
    unmount()
    render(<FeedbackInbox canDelete />)
    await selectBoth()
    expect(screen.getByRole('button', { name: 'Delete selected' })).toBeTruthy()
  })

  it('Select all shown selects every row', async () => {
    render(<FeedbackInbox />)
    await screen.findAllByRole('checkbox', { name: 'Select' })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all shown' }))
    expect(screen.getByText('2 selected')).toBeTruthy()
  })

  it('Archive selected PATCHes each id then refetches', async () => {
    render(<FeedbackInbox />)
    await selectBoth()
    const before = listCalls().length
    fireEvent.click(screen.getByRole('button', { name: 'Archive selected' }))
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before))
    const patches = mutations('PATCH')
    expect(patches.map((c) => c[0]).sort()).toEqual(['/api/admin/feedback/a', '/api/admin/feedback/b'])
    expect(patches.every((c) => c[1].body === JSON.stringify({ archived: true }))).toBe(true)
  })

  it('Close selected shows only when a selected item is open, Reopen only when one is closed (#305)', async () => {
    lists = [[row('a'), row('b', { status: 'closed' })]]
    render(<FeedbackInbox />)
    const boxes = await screen.findAllByRole('checkbox', { name: copy.adminFeedback.selectRow })
    fireEvent.click(boxes[0])
    expect(screen.getByRole('button', { name: 'Close selected' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reopen selected' })).toBeNull()
    fireEvent.click(boxes[0])
    fireEvent.click(boxes[1])
    expect(screen.queryByRole('button', { name: 'Close selected' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reopen selected' })).toBeTruthy()
    fireEvent.click(boxes[0])
    expect(screen.getByRole('button', { name: 'Close selected' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reopen selected' })).toBeTruthy()
  })

  it('Close selected PATCHes status closed for each id then refetches (#305)', async () => {
    render(<FeedbackInbox />)
    await selectBoth()
    const before = listCalls().length
    fireEvent.click(screen.getByRole('button', { name: 'Close selected' }))
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before))
    const patches = mutations('PATCH')
    expect(patches.map((c) => c[0]).sort()).toEqual(['/api/admin/feedback/a', '/api/admin/feedback/b'])
    expect(patches.every((c) => c[1].body === JSON.stringify({ status: 'closed' }))).toBe(true)
  })

  it('Reopen selected PATCHes status open for each id (#305)', async () => {
    lists = [[row('a', { status: 'closed' }), row('b', { status: 'closed' })]]
    render(<FeedbackInbox />)
    await selectBoth()
    fireEvent.click(screen.getByRole('button', { name: 'Reopen selected' }))
    await waitFor(() => expect(mutations('PATCH')).toHaveLength(2))
    expect(mutations('PATCH').every((c) => c[1].body === JSON.stringify({ status: 'open' }))).toBe(true)
  })

  it('Delete asks first and sends nothing when cancelled', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<FeedbackInbox canDelete />)
    await selectBoth()
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    expect(confirm).toHaveBeenCalledWith(copy.adminFeedback.confirmDelete(2))
    expect(mutations('DELETE')).toHaveLength(0)
  })

  it('Delete sends one DELETE per id when confirmed', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<FeedbackInbox canDelete />)
    await selectBoth()
    const before = listCalls().length
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before))
    expect(mutations('DELETE').map((c) => c[0]).sort()).toEqual([
      '/api/admin/feedback/a',
      '/api/admin/feedback/b',
    ])
  })

  it('Show archived refetches with include_archived, badges rows, offers Unarchive', async () => {
    lists = [[row('a')], [row('a'), row('z', { archived_at: '2026-11-02T00:00:00.000Z' })]]
    render(<FeedbackInbox />)
    await screen.findByText('body a')
    expect(screen.queryByText('Archived')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Show archived' }))
    await screen.findByText('body z')
    expect(listCalls().some((c) => String(c[0]).includes('include_archived=1'))).toBe(true)
    expect(screen.getByText('Archived')).toBeTruthy()
    const boxes = screen.getAllByRole('checkbox', { name: 'Select' })
    fireEvent.click(boxes[1])
    fireEvent.click(screen.getByRole('button', { name: 'Unarchive selected' }))
    await waitFor(() => expect(mutations('PATCH')).toHaveLength(1))
    expect(mutations('PATCH')[0][1].body).toBe(JSON.stringify({ archived: false }))
  })

  it('a partial failure shows bulkFailed and still refetches', async () => {
    failIds = new Set(['b'])
    render(<FeedbackInbox />)
    await selectBoth()
    const before = listCalls().length
    fireEvent.click(screen.getByRole('button', { name: 'Archive selected' }))
    await screen.findByText('1 of 2 could not be changed.')
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before))
  })

  it('a deep link (?id=) starts with Show archived on so an archived row is listed', async () => {
    searchParams = new URLSearchParams('id=z')
    // jsdom has no scrollIntoView; the focused row calls it.
    Element.prototype.scrollIntoView = vi.fn()
    lists = [[row('z', { archived_at: '2026-11-02T00:00:00.000Z' })]]
    render(<FeedbackInbox />)
    await screen.findByText('body z')
    expect(listCalls().some((c) => String(c[0]).includes('include_archived=1'))).toBe(true)
    expect(screen.getByText('Archived')).toBeTruthy()
    expect((screen.getByRole('checkbox', { name: 'Show archived' }) as HTMLInputElement).checked).toBe(true)
  })
})

describe('FeedbackInbox states', () => {
  it('the status filter offers all, Open and Closed only', async () => {
    render(<FeedbackInbox />)
    const filter = await screen.findByRole('combobox', { name: copy.adminFeedback.statusFilter })
    const options = Array.from((filter as HTMLSelectElement).options)
    expect(options.map((o) => o.value)).toEqual(['', 'open', 'closed'])
    expect(options.map((o) => o.textContent)).toEqual(['all', 'Open', 'Closed'])
  })

  it('choosing Closed refetches with status=closed', async () => {
    render(<FeedbackInbox />)
    const filter = await screen.findByRole('combobox', { name: copy.adminFeedback.statusFilter })
    fireEvent.change(filter, { target: { value: 'closed' } })
    await waitFor(() => expect(listCalls().some((c) => String(c[0]).includes('status=closed'))).toBe(true))
  })

  it('the badge shows the saved state', async () => {
    lists = [[row('a'), row('b', { status: 'closed' })]]
    render(<FeedbackInbox />)
    await screen.findByText('body a')
    expect(screen.getAllByTitle('Current saved status').map((e) => e.textContent)).toEqual(['Open', 'Closed'])
  })

  it('closing an item PATCHes status closed', async () => {
    lists = [[row('a')]]
    render(<FeedbackInbox />)
    const select = await screen.findByRole('combobox', { name: copy.adminFeedback.statusSelect })
    expect(Array.from((select as HTMLSelectElement).options).map((o) => o.value)).toEqual(['open', 'closed'])
    fireEvent.change(select, { target: { value: 'closed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mutations('PATCH')).toHaveLength(1))
    expect(mutations('PATCH')[0][0]).toBe('/api/admin/feedback/a')
    expect(mutations('PATCH')[0][1].body).toBe(JSON.stringify({ status: 'closed', internal_notes: null }))
  })
})

describe('FeedbackInbox make=issue', () => {
  it('id and make=issue: one to-github POST and the outcome above the list', async () => {
    searchParams = new URLSearchParams('id=a&make=issue')
    render(<FeedbackInbox />)
    expect(await screen.findByText(copy.adminFeedback.makeIssueNoRepo)).toBeTruthy()
    const posts = apiFetch.mock.calls.filter(
      (c) => c[0] === '/api/admin/feedback/a/to-github' && c[1]?.method === 'POST'
    )
    expect(posts).toHaveLength(1)
  })

  it('id alone: no to-github POST', async () => {
    searchParams = new URLSearchParams('id=b')
    render(<FeedbackInbox />)
    await screen.findAllByRole('checkbox', { name: copy.adminFeedback.selectRow })
    expect(apiFetch.mock.calls.some((c) => String(c[0]).endsWith('/to-github'))).toBe(false)
  })
})

describe('FeedbackInbox convert error', () => {
  it('a Convert error is not shown once the row has an issue link', async () => {
    lists = [[row('a')], [row('a', { github_issue_url: 'https://github.com/o/r/issues/3' })]]
    render(<FeedbackInbox />)
    fireEvent.click(await screen.findByRole('button', { name: 'Convert to GitHub issue' }))
    expect(await screen.findByText('App has no github_repo set')).toBeTruthy()
    // A refetch now brings the row back with an issue (made elsewhere).
    const filter = screen.getByRole('combobox', { name: copy.adminFeedback.statusFilter })
    fireEvent.change(filter, { target: { value: 'open' } })
    expect(await screen.findByText('Open GitHub issue')).toBeTruthy()
    expect(screen.queryByText('App has no github_repo set')).toBeNull()
  })
})
