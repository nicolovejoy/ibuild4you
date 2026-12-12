// @vitest-environment jsdom
// The Brief tab's Import button also runs the next step: it starts the next
// conversation and emails the makers, or emails the reminder when the open
// conversation is unanswered. One press, and only when the server's answer to
// the import agrees with what the button said.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { copy } from '@/lib/copy'
import { BRIEF_CHAR_BUDGET, BRIEF_WARN_CHARS } from '@/lib/agent/brief-size'

const answers: Record<string, unknown> = {}
// What PATCH /api/projects says the import did.
let importApplied: 'applied' | 'no_session' | 'maker_replied' | null = 'maker_replied'
// Status of POST /api/sessions and of the email route.
let createStatus = 200
let emailStatus = 200
// Fields the brief save answers with, on top of a clean answer.
let putExtra: Record<string, unknown> = {}
const IMPORTED_AT = '2026-11-23T11:00:00.000Z'
const apiFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
  const path = url.split('?')[0]
  const method = init?.method ?? 'GET'
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  if (path === '/api/briefs' && method === 'PUT') {
    return json({ version: 4, content: {}, size_warning: null, locks_kept: [], ...putExtra })
  }
  if (path === '/api/projects' && method === 'PATCH') {
    const body = JSON.parse(init?.body ?? '{}')
    return json(
      'payload_pasted_at' in body
        ? { id: 'p1', updated_at: IMPORTED_AT, import_applied: importApplied, import_welcome_posted: false }
        : { id: 'p1' }
    )
  }
  if (path === '/api/projects/p1/prep/generate') return json({ focus: 'Focus', nudge_message: 'Fresh nudge' })
  if (path === '/api/sessions' && method === 'POST') {
    if (createStatus !== 200) return json({ error: 'Sessions are down' }, createStatus)
    return json({ id: 's2', project_id: 'p1', status: 'active', created_at: IMPORTED_AT })
  }
  if (path === '/api/projects/p1/email' && method === 'POST') {
    if (emailStatus !== 200) return json({ error: 'Mail is down' }, emailStatus)
    return json({ ok: true, results: [], to: ['maya@example.com'], suppressed: false })
  }
  return json(path in answers ? answers[path] : [])
})
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: [string]) => apiFetch(...a) }))
vi.mock('@/lib/hooks/useAuth', () => ({
  useAuth: () => ({ user: { uid: 'u1', email: 'builder@example.com' }, loading: false, signOut: vi.fn() }),
}))
vi.mock('@/lib/hooks/useRealtimeMessages', () => ({ useRealtimeMessages: () => {} }))
vi.mock('@/components/brief-switcher', () => ({ BriefSwitcher: () => null }))
vi.mock('@/lib/hooks/useEscapeBack', () => ({ useEscapeBack: () => {} }))
let search = ''
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: (url: string) => {
      search = url.split('?')[1] ?? ''
    },
    push: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(search),
}))

import { BuilderProjectView } from '../BuilderProjectView'

const T1 = '2026-11-20T10:00:00.000Z'
const T2 = '2026-11-20T10:05:00.000Z'
const userMsg = { id: 'm1', session_id: 's1', role: 'user', content: 'Hi', created_at: T1 }
const agentMsg = { id: 'm2', session_id: 's1', role: 'agent', content: 'Hello', created_at: T2 }

const STAMP = { brief_version: 3, note_ids: [], report_ids: [] }
const payload = (stamped = true) =>
  JSON.stringify({
    _payload_type: 'next-convo',
    ...(stamped ? { _prep_stamp: STAMP } : {}),
    brief_patch: { problem: 'Orders are very slow' },
    welcome_message: 'Fresh welcome',
  })

// Calls to one route and method, in order, with the parsed JSON body.
function callsTo(path: string, method: string) {
  return apiFetch.mock.calls
    .filter(([url, init]) => url.split('?')[0] === path && (init?.method ?? 'GET') === method)
    .map(([, init]) => JSON.parse(init!.body!))
}
// Position of the first call to a route among all calls (-1 when never called).
const orderOf = (path: string, method: string) =>
  apiFetch.mock.calls.findIndex(([url, init]) => url.split('?')[0] === path && (init?.method ?? 'GET') === method)

async function pasteOnBriefTab(text = payload()) {
  search = ''
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BuilderProjectView projectId="p1" />
    </QueryClientProvider>
  )
  const box = await screen.findByLabelText(copy.brief.pastePlaceholder)
  fireEvent.change(box, { target: { value: text } })
}

beforeEach(() => {
  importApplied = 'maker_replied'
  createStatus = 200
  emailStatus = 200
  putExtra = {}
  for (const key of Object.keys(answers)) delete answers[key]
  apiFetch.mockClear()
  answers['/api/projects'] = {
    id: 'p1',
    slug: 'cafe',
    title: 'Cafe',
    language: 'en',
    requester_email: 'maya@example.com',
    session_mode: 'discover',
  }
  answers['/api/briefs'] = { version: 3, content: { problem: 'Orders are slow' } }
  answers['/api/briefs/notes'] = { brief_id: 'b1', brief_version: 3, notes: [] }
  answers['/api/sessions'] = [{ id: 's1', project_id: 'p1', status: 'active', created_at: T1 }]
  // The maker answered the open conversation: the round is done.
  answers['/api/messages'] = [userMsg, agentMsg]
  answers['/api/build-status'] = { reports: [], latest_posted_at: null }
  answers['/api/projects/p1/members'] = { members: [] }
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Import and start the next conversation in one press', () => {
  it('imports, starts the conversation and emails the makers, with no Start window', async () => {
    await pasteOnBriefTab()
    const start = await screen.findByRole('button', { name: 'Import & start conversation 2' })
    // The line is read before the press; it is not shown while the import runs.
    expect(screen.getByTestId('paste-follow-up').textContent).toBe('Then starts conversation 2 and emails maya.')
    fireEvent.click(start)

    const line = await screen.findByTestId('import-dispatched')
    expect(line.textContent).toBe(
      'Payload loaded. Conversation 2 started. Emailed maya@example.com. Their replies come back to you.'
    )
    expect(callsTo('/api/sessions', 'POST')).toEqual([{ project_id: 'p1' }])
    expect(callsTo('/api/projects/p1/email', 'POST')).toEqual([{ kind: 'nudge' }])
    // The nudge is written from the payload just imported: prep first, and the
    // conversation exists before the email goes.
    expect(orderOf('/api/projects/p1/prep/generate', 'POST')).toBeLessThan(orderOf('/api/sessions', 'POST'))
    expect(orderOf('/api/sessions', 'POST')).toBeLessThan(orderOf('/api/projects/p1/email', 'POST'))
    expect(orderOf('/api/briefs', 'PUT')).toBeLessThan(orderOf('/api/sessions', 'POST'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('starts conversation 1 when there is none yet', async () => {
    answers['/api/sessions'] = []
    importApplied = 'no_session'
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 1' }))
    await screen.findByTestId('import-dispatched')
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(1)
    expect(callsTo('/api/projects/p1/email', 'POST')).toEqual([{ kind: 'nudge' }])
  })

  it('"Import without starting" imports only, and the Start window opens as before', async () => {
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: copy.brief.importOnlyInsteadOfStart }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(0)
    expect(callsTo('/api/projects/p1/email', 'POST')).toHaveLength(0)
  })

  it('starts nothing when the server applied the import to the open conversation instead', async () => {
    importApplied = 'applied'
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2' }))
    await waitFor(() => expect(search).toContain('tab=conversations'))
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(0)
    expect(callsTo('/api/projects/p1/email', 'POST')).toHaveLength(0)
  })

  it('waits on a warning the preview did not show, then starts from the button beside it', async () => {
    // The live brief has no locked decision, so the preview named no lock.
    putExtra = { locks_kept: ['Payments'] }
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2' }))
    expect(await screen.findByText('Locked, left as it is: "Payments".')).toBeTruthy()
    expect(screen.getByText(copy.brief.importStayHint)).toBeTruthy()
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'Start conversation 2 & email maya' }))
    await screen.findByTestId('import-dispatched')
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(1)
    expect(callsTo('/api/projects/p1/email', 'POST')).toEqual([{ kind: 'nudge' }])
    // The stop's button hands over with nothing passed.
    expect(screen.queryByTestId('import-passed-warning')).toBeNull()
  })

  it('an unstamped payload runs through in one press and says so on the hand-over', async () => {
    await pasteOnBriefTab(payload(false))
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2 anyway' }))
    await screen.findByTestId('import-dispatched')
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(1)
    expect(callsTo('/api/projects/p1/email', 'POST')).toEqual([{ kind: 'nudge' }])
    expect(screen.getByTestId('import-passed-warning').textContent).toBe(copy.brief.pasteNotFromPrep)
    expect(screen.queryByText(copy.brief.importStayHint)).toBeNull()
  })

  it('a size the preview showed runs through, and the server\'s size text rides to the hand-over', async () => {
    answers['/api/briefs'] = { version: 3, content: { problem: 'Orders are slow', additional_context: 'x'.repeat(BRIEF_WARN_CHARS) } }
    putExtra = { size_warning: 'Size note from the server.', size_chars: BRIEF_WARN_CHARS + 10 }
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2 anyway' }))
    await screen.findByTestId('import-dispatched')
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(1)
    expect(screen.getByTestId('import-passed-warning').textContent).toBe('Size note from the server.')
    expect(screen.queryByText(copy.brief.importStayHint)).toBeNull()
  })

  it('a size above the one the preview showed stops', async () => {
    answers['/api/briefs'] = { version: 3, content: { problem: 'Orders are slow', additional_context: 'x'.repeat(BRIEF_WARN_CHARS) } }
    putExtra = { size_warning: 'Size note from the server.', size_chars: BRIEF_CHAR_BUDGET + 1 }
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2 anyway' }))
    expect(await screen.findByText(copy.brief.importStayHint)).toBeTruthy()
    expect(screen.getByText('Size note from the server.')).toBeTruthy()
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(0)
  })

  it('a loaded project with no stored mode counts as discover: ignored directives run through', async () => {
    answers['/api/projects'] = {
      id: 'p1',
      slug: 'cafe',
      title: 'Cafe',
      language: 'en',
      requester_email: 'maya@example.com',
    }
    const withDirectives = JSON.stringify({
      _payload_type: 'next-convo',
      _prep_stamp: STAMP,
      brief_patch: { problem: 'Orders are very slow' },
      builder_directives: ['Keep it short'],
    })
    await pasteOnBriefTab(withDirectives)
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2 anyway' }))
    await screen.findByTestId('import-dispatched')
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(1)
    expect(screen.getByTestId('import-passed-warning').textContent).toBe(copy.brief.importIgnoredDirectives)
    expect(screen.queryByText(copy.brief.importStayHint)).toBeNull()
  })

  it('opens the Start window and says why when the conversation could not be started', async () => {
    createStatus = 500
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(screen.getByTestId('import-dispatch-failed').textContent).toBe(
      'Conversation 2 was not started: Sessions are down. Start it here.'
    )
    expect(callsTo('/api/projects/p1/email', 'POST')).toHaveLength(0)
  })

  it('says the email did not send when the conversation started without it', async () => {
    emailStatus = 500
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & start conversation 2' }))
    const failed = await screen.findByTestId('import-dispatch-failed')
    expect(failed.textContent).toBe(
      'Conversation 2 started, but the email did not send: Mail is down. Use Nudge to send a reminder.'
    )
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Import into an unanswered conversation and remind in one press', () => {
  beforeEach(() => {
    answers['/api/messages'] = [] // the maker has not answered
    importApplied = 'applied'
  })

  it('imports and emails the reminder, with no new conversation', async () => {
    await pasteOnBriefTab()
    const remind = await screen.findByRole('button', { name: 'Import & remind maya' })
    // The line is read before the press; it is not shown while the import runs.
    expect(screen.getByTestId('paste-follow-up').textContent).toBe(
      'Goes into conversation 1, which maya has not answered. Then emails maya a reminder.'
    )
    fireEvent.click(remind)
    const line = await screen.findByTestId('import-dispatched')
    expect(line.textContent).toContain('Reminder emailed to maya@example.com.')
    expect(callsTo('/api/projects/p1/email', 'POST')).toEqual([{ kind: 'reminder' }])
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(0)
    expect(orderOf('/api/briefs', 'PUT')).toBeLessThan(orderOf('/api/projects/p1/email', 'POST'))
  })

  it('the remind path passes its warnings to the hand-over too', async () => {
    await pasteOnBriefTab(payload(false))
    fireEvent.click(await screen.findByRole('button', { name: 'Import & remind maya anyway' }))
    const line = await screen.findByTestId('import-dispatched')
    expect(line.textContent).toContain('Reminder emailed to maya@example.com.')
    expect(callsTo('/api/projects/p1/email', 'POST')).toEqual([{ kind: 'reminder' }])
    expect(screen.getByTestId('import-passed-warning').textContent).toBe(copy.brief.pasteNotFromPrep)
    expect(screen.queryByText(copy.brief.importStayHint)).toBeNull()
  })

  it('"Import without emailing" sends nothing', async () => {
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: copy.brief.importOnlyInsteadOfRemind }))
    await waitFor(() => expect(search).toContain('tab=conversations'))
    expect(callsTo('/api/projects/p1/email', 'POST')).toHaveLength(0)
  })

  it('sends no reminder when the server says the maker had replied', async () => {
    importApplied = 'maker_replied'
    await pasteOnBriefTab()
    fireEvent.click(await screen.findByRole('button', { name: 'Import & remind maya' }))
    await waitFor(() => expect(search).toContain('tab=conversations'))
    expect(callsTo('/api/projects/p1/email', 'POST')).toHaveLength(0)
    expect(callsTo('/api/sessions', 'POST')).toHaveLength(0)
  })
})
