// @vitest-environment jsdom
// The Brief tab while an import runs: the brief save refetches the brief before
// the project PATCH answers. In that gap the box still holds the payload, now one
// version behind, and the desk used to flash "Brief moved from v3 to v4 …" and
// "Changes: not evaluated …" until the box cleared (seen on 2026-12-04).
// Also pins that the warnings after the import stay through a refetch.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { copy } from '@/lib/copy'

// GET answers by path. PUT /api/briefs and PATCH /api/projects are scripted per test.
const answers: Record<string, unknown> = {}
let putBrief: () => Response
let patchProject: () => Response | Promise<Response>
const apiFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
  const path = url.split('?')[0]
  const method = init?.method ?? 'GET'
  if (path === '/api/briefs' && method === 'PUT') return putBrief()
  if (path === '/api/projects' && method === 'PATCH') return patchProject()
  const answer = path in answers ? answers[path] : []
  return new Response(JSON.stringify(answer), { status: 200 })
})
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: [string]) => apiFetch(...a) }))
vi.mock('@/lib/hooks/useAuth', () => ({
  useAuth: () => ({ user: { uid: 'u1', email: 'builder@example.com' }, loading: false, signOut: vi.fn() }),
}))
vi.mock('@/lib/hooks/useRealtimeMessages', () => ({ useRealtimeMessages: () => {} }))
vi.mock('@/components/brief-switcher', () => ({ BriefSwitcher: () => null }))
vi.mock('@/lib/hooks/useEscapeBack', () => ({ useEscapeBack: () => {} }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import { BuilderProjectView } from '../BuilderProjectView'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const SIZE_WARNING = 'The server says this brief is near the size limit.'

// A stamped patch prepped from v3, the live version before the import.
const payload = JSON.stringify({
  _payload_type: 'next-convo',
  _prep_stamp: { brief_version: 3, note_ids: [], report_ids: [] },
  brief_patch: { problem: 'Orders are very slow' },
})

let client: QueryClient

async function paste(text: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <BuilderProjectView projectId="p1" />
    </QueryClientProvider>
  )
  const box = await screen.findByLabelText(copy.brief.pastePlaceholder)
  fireEvent.change(box, { target: { value: text } })
  return box
}

// The import alone: the plain button, or the "without" link once the page offers a next step.
const importButton = () => screen.getByRole('button', { name: /^Import JSON$|^Import anyway$|^Import without/ })

// Resolves the held PATCH /api/projects.
let releasePatch: (r: Response) => void

beforeEach(() => {
  for (const key of Object.keys(answers)) delete answers[key]
  apiFetch.mockClear()
  answers['/api/projects'] = { id: 'p1', slug: 'cafe', title: 'Cafe', language: 'en', requester_email: 'sam@example.com', session_mode: 'discover' }
  answers['/api/briefs'] = { version: 3, content: { problem: 'Orders are slow' } }
  answers['/api/briefs/notes'] = { brief_id: 'b1', brief_version: 3, notes: [] }
  answers['/api/projects/p1/members'] = { members: [] }
  answers['/api/sessions'] = []
  answers['/api/build-status'] = { reports: [], latest_posted_at: null }
  // The save makes v4, and from then on the brief GET answers v4.
  putBrief = () => {
    answers['/api/briefs'] = { version: 4, content: { problem: 'Orders are very slow' } }
    return json({ version: 4, content: {}, size_warning: SIZE_WARNING, locks_kept: [] })
  }
  // Held until the test releases it: the slow step of a real import.
  patchProject = () =>
    new Promise<Response>((resolve) => {
      releasePatch = resolve
    })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Brief tab: while an import runs', () => {
  it('does not flash the stale-paste lines between the brief save and the end of the import', async () => {
    await paste(payload)
    // Before the press the payload matches the live brief.
    expect((await screen.findByTestId('paste-version')).textContent).toBe('Prepped from v3 · matches the brief')

    fireEvent.click(importButton())
    // The brief save is in and its refetch landed (the desk reads v4), but the
    // PATCH has not answered: the import is still running and the box still holds the text.
    await waitFor(() => expect(screen.getByTestId('brief-version').textContent).toMatch(/^Brief v4/))
    await waitFor(() =>
      expect(apiFetch.mock.calls.some(([u, i]) => u.split('?')[0] === '/api/projects' && i?.method === 'PATCH')).toBe(true)
    )
    expect(screen.queryByTestId('paste-version')).toBeNull()
    expect(screen.queryByText(/^Brief moved from v3 to v4/)).toBeNull()
    expect(screen.queryByText(copy.brief.patchNotEvaluated)).toBeNull()

    await act(async () => {
      releasePatch(json({ id: 'p1' }))
    })
    expect(await screen.findByText(SIZE_WARNING)).toBeTruthy()
    expect(screen.getByText(copy.brief.importStayHint)).toBeTruthy()
  })

  it('keeps the warnings and the stay note on screen through a refetch, until the builder acts', async () => {
    await paste(payload)
    await screen.findByTestId('paste-version')
    fireEvent.click(importButton())
    await waitFor(() =>
      expect(apiFetch.mock.calls.some(([u, i]) => u.split('?')[0] === '/api/projects' && i?.method === 'PATCH')).toBe(true)
    )
    await act(async () => {
      releasePatch(json({ id: 'p1' }))
    })
    expect(await screen.findByText(SIZE_WARNING)).toBeTruthy()

    // Every query reads again, as on a window focus or a later invalidation.
    await act(async () => {
      await client.invalidateQueries()
    })
    expect(screen.getByText(SIZE_WARNING)).toBeTruthy()
    expect(screen.getByText(copy.brief.importStayHint)).toBeTruthy()
    expect(screen.getByRole('button', { name: copy.brief.importContinueButton })).toBeTruthy()
  })

  // The brief saved, the project PATCH failed. The box keeps the text for the
  // retry, and the brief is now one version on because of this paste.
  it('does not call the paste stale after its own brief saved and the rest failed', async () => {
    // With config, so the PATCH is more than the pasted stamp and its failure counts.
    const withConfig = JSON.stringify({ ...JSON.parse(payload), welcome_message: 'Hello again' })
    const box = await paste(withConfig)
    await screen.findByTestId('paste-version')
    fireEvent.click(importButton())
    await waitFor(() =>
      expect(apiFetch.mock.calls.some(([u, i]) => u.split('?')[0] === '/api/projects' && i?.method === 'PATCH')).toBe(true)
    )
    await act(async () => {
      releasePatch(json({ error: 'boom' }, 500))
    })
    expect(await screen.findByText(copy.brief.configSaveFailedBriefSaved)).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('brief-version').textContent).toMatch(/^Brief v4/))
    expect(screen.queryByTestId('paste-version')).toBeNull()
    expect(screen.queryByText(/^Brief moved from v3 to v4/)).toBeNull()
    expect(screen.queryByText(copy.brief.patchNotEvaluated)).toBeNull()

    // Any edit makes it a new paste: the lines judge it against v4 again.
    fireEvent.change(box, { target: { value: withConfig + ' ' } })
    expect((await screen.findByTestId('paste-version')).textContent).toMatch(/^Brief moved from v3 to v4/)
  })
})
