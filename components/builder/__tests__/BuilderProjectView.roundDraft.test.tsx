// @vitest-environment jsdom
// The Brief tab and a drafted round: the line and the button for owners only,
// and ?draft=<id> putting the draft's payload in the paste box once.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { copy } from '@/lib/copy'
import { queryKeys } from '@/lib/query/keys'

const answers: Record<string, { status: number; body: unknown }> = {}
// Held back until a test lets it go, to type into the box before the draft arrives.
let draftGate: Promise<void> | null = null
const apiFetch = vi.fn(async (url: string) => {
  const path = url.split('?')[0]
  if (path.startsWith('/api/rounds/') && draftGate) await draftGate
  const answer = answers[path] ?? { status: 200, body: [] }
  return new Response(JSON.stringify(answer.body), { status: answer.status })
})
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: [string]) => apiFetch(...a) }))
vi.mock('@/lib/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { uid: 'u1', email: 'owner@example.com' },
    loading: false,
    signOut: vi.fn(),
  }),
}))
vi.mock('@/lib/hooks/useRealtimeMessages', () => ({ useRealtimeMessages: () => {} }))
vi.mock('@/components/brief-switcher', () => ({ BriefSwitcher: () => null }))
vi.mock('@/lib/hooks/useEscapeBack', () => ({ useEscapeBack: () => {} }))
let search = ''
const replace = vi.fn((url: string) => {
  search = url.split('?')[1] ?? ''
})
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(search),
}))

import { BuilderProjectView } from '../BuilderProjectView'

const DRAFT_PAYLOAD = JSON.stringify({
  _payload_type: 'next-convo',
  brief_patch: { problem: 'Drafted' },
})
const draftAnswer = (payload: string, state = 'pending', projectId = 'p1') => ({
  status: 200,
  body: {
    draft: {
      id: 'd1',
      project_id: projectId,
      state,
      created_at: '2026-12-03T20:00:00.000Z',
      payload,
    },
    project: { slug: 'cafe', title: 'Cafe', requester_first_name: 'Maya' },
  },
})

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <BuilderProjectView projectId="p1" />
    </QueryClientProvider>
  )
  return client
}
// A query has been answered (either way) and the page has had its render: the
// positive signal to wait for before asserting that something did not happen.
async function settled(client: QueryClient, key: readonly unknown[]) {
  await waitFor(() => expect(['success', 'error']).toContain(client.getQueryState(key)?.status))
  await act(async () => {})
}
const pasteBox = () =>
  screen.findByLabelText(copy.brief.pastePlaceholder) as Promise<HTMLTextAreaElement>
const draftReads = () =>
  apiFetch.mock.calls.filter(([url]) => url.startsWith('/api/rounds/d1')).length

function setViewerRole(role: string, extra: Record<string, unknown> = {}) {
  answers['/api/projects'] = {
    status: 200,
    body: { id: 'p1', slug: 'cafe', title: 'Cafe', language: 'en', viewer_role: role, ...extra },
  }
}

beforeEach(() => {
  search = ''
  draftGate = null
  replace.mockClear()
  apiFetch.mockClear()
  for (const key of Object.keys(answers)) delete answers[key]
  setViewerRole('owner')
  answers['/api/briefs'] = {
    status: 200,
    body: { version: 3, content: { problem: 'Orders are slow' } },
  }
  answers['/api/briefs/notes'] = {
    status: 200,
    body: { brief_id: 'b1', brief_version: 3, notes: [] },
  }
  answers['/api/projects/p1/members'] = { status: 200, body: { members: [] } }
  answers['/api/build-status'] = { status: 200, body: { reports: [], latest_posted_at: null } }
  answers['/api/rounds/d1'] = draftAnswer(DRAFT_PAYLOAD)
})
afterEach(cleanup)

describe('Brief tab, the drafted round line (owners only)', () => {
  it('shows the button to an owner, and the waiting line when a draft is pending', async () => {
    setViewerRole('owner', { round_draft_pending_id: 'd1' })
    renderView()
    expect(await screen.findByRole('button', { name: copy.rounds.desk.draftNow })).toBeTruthy()
    expect(await screen.findByText(copy.rounds.desk.waiting('Dec 3'))).toBeTruthy()
  })

  it('shows neither to a builder who is not an owner, and reads no draft', async () => {
    setViewerRole('builder', { round_draft_pending_id: 'd1' })
    const client = renderView()
    await settled(client, queryKeys.resolveProject('p1'))
    expect(screen.queryByRole('button', { name: copy.rounds.desk.draftNow })).toBeNull()
    expect(screen.queryByText(/waits for your approval/)).toBeNull()
    expect(draftReads()).toBe(0)
  })
})

describe('Brief tab, ?draft=<id>', () => {
  it('puts the draft payload in the paste box and drops draft from the address, keeping the tab', async () => {
    search = 'tab=brief&draft=d1'
    renderView()
    await waitFor(async () => expect((await pasteBox()).value).toBe(DRAFT_PAYLOAD))
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenCalledWith('/projects/cafe?tab=brief', { scroll: false })
    expect(search).toBe('tab=brief')
  })

  it('does not replace text already typed while the draft was being read', async () => {
    let release: () => void = () => {}
    draftGate = new Promise<void>((resolve) => {
      release = resolve
    })
    search = 'draft=d1'
    const client = renderView()
    const box = await pasteBox()
    // The draft is being read (held back) when the owner types.
    await waitFor(() => expect(draftReads()).toBe(1))
    fireEvent.change(box, { target: { value: 'my own text' } })
    release()
    await settled(client, queryKeys.roundDraft('d1'))
    expect((await pasteBox()).value).toBe('my own text')
    expect(replace).not.toHaveBeenCalled()
  })

  it('loads a draft id once: an emptied box stays empty', async () => {
    search = 'draft=d1'
    renderView()
    await waitFor(async () => expect((await pasteBox()).value).toBe(DRAFT_PAYLOAD))
    // The address is rewritten without draft; the box is then cleared by hand.
    search = 'draft=d1'
    fireEvent.change(await pasteBox(), { target: { value: '' } })
    // The draft is cached, so a second load would happen within this render.
    await act(async () => {})
    expect((await pasteBox()).value).toBe('')
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it("does nothing for a 403, a 404, an empty payload, a closed draft or another brief's draft", async () => {
    for (const answer of [
      { status: 403, body: { error: 'Forbidden' } },
      { status: 404, body: { error: 'Not found' } },
      draftAnswer(''),
      draftAnswer(DRAFT_PAYLOAD, 'applied'),
      draftAnswer(DRAFT_PAYLOAD, 'pending', 'p2'),
    ]) {
      answers['/api/rounds/d1'] = answer
      search = 'draft=d1'
      replace.mockClear()
      const client = renderView()
      await settled(client, queryKeys.roundDraft('d1'))
      expect((await pasteBox()).value).toBe('')
      expect(replace).not.toHaveBeenCalled()
      cleanup()
      apiFetch.mockClear()
    }
  })

  it('does not read the draft for a viewer who is not an owner', async () => {
    setViewerRole('builder')
    search = 'draft=d1'
    const client = renderView()
    await settled(client, queryKeys.resolveProject('p1'))
    expect(draftReads()).toBe(0)
    expect((await pasteBox()).value).toBe('')
    expect(replace).not.toHaveBeenCalled()
  })
})
