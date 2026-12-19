// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { copy } from '@/lib/copy'
import RoundPage from '../page'

// The round page: whether it approves on arrival, and what it shows a caller
// who is refused. The draft read is scripted through apiFetch; ApproveOnArrival
// is a marker, as its own tests cover what it does.

const t = copy.rounds.page

const apiFetch = vi.fn<(path: string) => Promise<Response>>()
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: [string]) => apiFetch(...a) }))

// One auth value for every render, as the real hook keeps it in state.
const auth = vi.hoisted(() => ({ signedIn: true }))
vi.mock('@/lib/hooks/useAuth', () => {
  const signedIn = {
    user: { uid: 'u1', email: 'owner@example.com' },
    loading: false,
    isAuthenticated: true,
    signOut: vi.fn(),
  }
  const signedOut = { user: null, loading: false, isAuthenticated: false, signOut: vi.fn() }
  return { useAuth: () => (auth.signedIn ? signedIn : signedOut) }
})
vi.mock('@/lib/hooks/useApproval', () => ({
  useApproval: () => ({ approved: true, loading: false }),
}))

// The router's view of the query string, which after a soft navigation can
// differ from window.location until Next writes history.
const nav = vi.hoisted(() => ({ search: '' }))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ id: 'd1' }),
  useSearchParams: () => new URLSearchParams(nav.search),
}))
vi.mock('@/components/rounds/ApproveOnArrival', () => ({
  ApproveOnArrival: () => <div data-testid="approve-on-arrival" />,
}))

const LONG_RISK =
  'The Chord Shells fingering diagram might not match what Danny plays on his own guitar at home'
const pendingDraft = {
  draft: {
    id: 'd1',
    project_id: 'p1',
    state: 'pending',
    stamp: { brief_version: 78, note_ids: ['n1'], report_ids: ['r1'] },
    payload: JSON.stringify({
      welcome_message: 'Hi Danny.\n\nShould ear training include 7ths?',
      builder_directives: ['Ask about 7ths'],
    }),
    preview_lines: ['Changes: 1 decision revised · 2 risks added, 1 dropped'],
    asked_for: {
      revised_decisions: ['Tempo: was "a", now "b"'],
      new_risks: ['New one', 'New two'],
      risks_dropped: [LONG_RISK],
      queued_dropped: [],
      risks_settled: [],
    },
    curator_notes: {
      summary_for_builder: 'He wants 7ths in ear training.',
      concerns: ['The Notes game conflicts with 12/15.', 'Second concern.'],
    },
    memory_updates: [],
    memory_refused: [],
    next_step: { kind: 'start', conversation_number: 38 },
    cost_usd: 0.31,
    warnings: [],
    email: null,
  },
  project: { slug: 'shapes', title: 'Shapes', requester_first_name: 'Danny' },
}

const answer = (status: number, body: unknown) =>
  apiFetch.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })))

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <RoundPage />
    </QueryClientProvider>
  )
}

beforeEach(() => {
  apiFetch.mockReset()
  router.push.mockReset()
  router.replace.mockReset()
  nav.search = ''
  auth.signedIn = true
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('RoundPage', () => {
  it('opens with the short block: summary, counts, removed items, concerns, first question', async () => {
    answer(200, pendingDraft)
    renderPage()
    const top = await screen.findByTestId('round-top')
    expect(top.textContent).toContain('He wants 7ths in ear training.')
    expect(top.textContent).toContain('1 decision revised · 2 risks added, 1 removed')
    expect(top.textContent).toContain(t.removedHeading)
    expect(top.textContent).not.toContain(t.removedHeadingReasons)
    // No curator sentence: the first 12 words, then the stored text in full under it.
    expect(top.querySelector('#removed-1')?.textContent).toContain(
      'The Chord Shells fingering diagram might not match what Danny plays on…'
    )
    expect(top.querySelector('#removed-1')?.textContent).toContain(
      `${t.removedKind.risk}: ${LONG_RISK}`
    )
    expect(top.textContent).toContain('Concerns: 2. First: The Notes game conflicts with 12/15.')
    expect(top.textContent).toContain(
      'Danny will be asked first: Should ear training include 7ths?'
    )
  })
  it('names the left-out note risks under their own heading in the top block', async () => {
    answer(200, {
      ...pendingDraft,
      draft: {
        ...pendingDraft.draft,
        asked_for: {
          risks_dropped: [],
          queued_dropped: [],
          note_risks_missing: ['Rest of the colour question'],
        },
      },
    })
    renderPage()
    const top = await screen.findByTestId('round-top')
    expect(top.textContent).toContain(t.missingHeading)
    expect(top.textContent).toContain(`${t.removedKind.missing}: Rest of the colour question`)
    expect(top.textContent).not.toContain(t.removedHeading)
    expect(document.getElementById('missing')).not.toBeNull()
    expect(document.getElementById('removed-1')).not.toBeNull()
  })
  it('a draft without note_risks_missing shows no such heading', async () => {
    answer(200, {
      ...pendingDraft,
      draft: {
        ...pendingDraft.draft,
        asked_for: { risks_dropped: ['Old risk'], queued_dropped: [] },
      },
    })
    renderPage()
    const top = await screen.findByTestId('round-top')
    expect(top.textContent).not.toContain(t.missingHeading)
  })
  it('shows the curator sentence when there is one, under its own heading', async () => {
    answer(200, {
      ...pendingDraft,
      draft: {
        ...pendingDraft.draft,
        removed_reasons: [{ text: LONG_RISK, reason: 'Reworded as the <b>new</b> diagram risk.' }],
      },
    })
    renderPage()
    const top = await screen.findByTestId('round-top')
    expect(top.textContent).toContain(t.removedHeadingReasons)
    expect(top.querySelector('#removed-1')?.textContent).toContain(
      'Reworded as the <b>new</b> diagram risk.'
    )
    expect(top.querySelector('b')).toBeNull()
  })
  it('puts Approve and Dismiss right under the block, once, and every section starts closed', async () => {
    answer(200, pendingDraft)
    renderPage()
    const top = await screen.findByTestId('round-top')
    const approve = screen.getByRole('button', { name: t.approveButton })
    expect(screen.getAllByRole('button', { name: t.approveButton })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: t.dismissButton })).toHaveLength(1)
    const sections = Array.from(document.querySelectorAll('details'))
    expect(sections.map((d) => d.id)).toEqual([
      'decisions',
      'risks',
      'welcome',
      'settings',
      'concerns',
      'provenance',
    ])
    expect(sections.every((d) => !d.open)).toBe(true)
    expect(top.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      approve.compareDocumentPosition(sections[0]) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(screen.getByRole('link', { name: t.editInBrief }).getAttribute('href')).toBe(
      '/projects/shapes?tab=brief&draft=d1'
    )
  })
  it('the closed sections hold the rest of the round', async () => {
    answer(200, pendingDraft)
    renderPage()
    await screen.findByTestId('round-top')
    expect(document.getElementById('decisions')?.textContent).toContain('Tempo: was "a", now "b"')
    expect(document.getElementById('welcome')?.textContent).toContain(
      'Should ear training include 7ths?'
    )
    expect(document.getElementById('settings')?.textContent).toContain('Ask about 7ths')
    expect(document.getElementById('concerns')?.textContent).toContain('Second concern.')
    expect(document.getElementById('provenance')?.textContent).toContain('Made from brief v78')
    expect(document.getElementById('memory')).toBeNull()
  })
  it('a link to a section opens it', async () => {
    window.history.replaceState(null, '', '/rounds/d1#concerns')
    answer(200, pendingDraft)
    renderPage()
    await screen.findByTestId('round-top')
    await waitFor(() =>
      expect((document.getElementById('concerns') as HTMLDetailsElement).open).toBe(true)
    )
    expect((document.getElementById('decisions') as HTMLDetailsElement).open).toBe(false)
  })
  it('a refetch of the draft does not reopen a section the reader closed', async () => {
    window.history.replaceState(null, '', '/rounds/d1#concerns')
    answer(200, pendingDraft)
    renderPage()
    await screen.findByTestId('round-top')
    const concerns = () => document.getElementById('concerns') as HTMLDetailsElement
    await waitFor(() => expect(concerns().open).toBe(true))
    concerns().open = false
    // Dismiss answers, then refetches the draft. React Query keeps the old
    // object when the data is identical, so the refetch must differ.
    answer(200, { ...pendingDraft, draft: { ...pendingDraft.draft, cost_usd: 0.32 } })
    const callsBefore = apiFetch.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: t.dismissButton }))
    await waitFor(() => expect(apiFetch.mock.calls.length).toBeGreaterThanOrEqual(callsBefore + 2))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(concerns().open).toBe(false)
  })
  it('keeps the fragment through sign-in', () => {
    auth.signedIn = false
    window.history.replaceState(null, '', '/rounds/d1#removed-1')
    renderPage()
    expect(router.replace).toHaveBeenCalledWith('/auth/login?redirectTo=%2Frounds%2Fd1%23removed-1')
  })
  it('a draft stored before this change renders the short block and never its stored email', async () => {
    answer(200, {
      ...pendingDraft,
      draft: {
        ...pendingDraft.draft,
        asked_for: { queued_dropped: [], risks_settled: ['Old risk one'] },
        email: {
          subject: 'Round ready: Shapes, conversation 38 for Danny',
          text: 'Approve imports this round… The OLD LONG EMAIL TEXT',
          sent_at: null,
        },
      },
    })
    renderPage()
    const top = await screen.findByTestId('round-top')
    expect(top.querySelector('#removed-1')?.textContent).toContain('Old risk one')
    expect(screen.queryByText(/OLD LONG EMAIL TEXT/)).toBeNull()
    expect(document.getElementById('risks')).toBeNull()
  })
  it('approves on arrival when the router has approve=1, whatever window says', async () => {
    // Back from sign-in: the router already has the new address, window still
    // has the login page's.
    nav.search = 'approve=1'
    window.history.replaceState(null, '', '/auth/login?redirectTo=%2Frounds%2Fd1%3Fapprove%3D1')
    answer(200, pendingDraft)
    renderPage()

    expect(await screen.findByTestId('approve-on-arrival')).toBeTruthy()
    expect(screen.queryByRole('button', { name: t.approveButton })).toBeNull()
  })

  it('does not approve when only window has approve=1', async () => {
    nav.search = ''
    window.history.replaceState(null, '', '/rounds/d1?approve=1')
    answer(200, pendingDraft)
    renderPage()

    expect(await screen.findByRole('button', { name: t.approveButton })).toBeTruthy()
    expect(screen.queryByTestId('approve-on-arrival')).toBeNull()
  })

  it('shows a pending draft with Approve and Dismiss when the link did not ask to approve', async () => {
    answer(200, pendingDraft)
    renderPage()

    expect(await screen.findByText('He wants 7ths in ear training.')).toBeTruthy()
    expect(screen.getByRole('button', { name: t.approveButton })).toBeTruthy()
    expect(screen.getByRole('button', { name: t.dismissButton })).toBeTruthy()
    expect(screen.queryByTestId('approve-on-arrival')).toBeNull()
  })

  it('a 403 says forbidden and shows no draft and no approve, even with approve=1', async () => {
    nav.search = 'approve=1'
    answer(403, { error: 'Forbidden' })
    renderPage()

    expect(await screen.findByText(t.forbidden)).toBeTruthy()
    expect(screen.queryByText('He wants 7ths in ear training.')).toBeNull()
    expect(screen.queryByTestId('approve-on-arrival')).toBeNull()
    expect(screen.queryByRole('button', { name: t.approveButton })).toBeNull()
  })
})
