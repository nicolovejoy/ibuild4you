// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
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
vi.mock('@/lib/hooks/useAuth', () => {
  const signedIn = {
    user: { uid: 'u1', email: 'owner@example.com' },
    loading: false,
    isAuthenticated: true,
    signOut: vi.fn(),
  }
  return { useAuth: () => signedIn }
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

const pendingDraft = {
  draft: {
    id: 'd1',
    project_id: 'p1',
    state: 'pending',
    preview_lines: ['The draft text'],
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
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('RoundPage', () => {
  it('names every dropped risk and queued item above the buttons, past the email cap', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `Queued ${i + 1}`)
    answer(200, {
      ...pendingDraft,
      draft: {
        ...pendingDraft.draft,
        asked_for: {
          risks_dropped: ['Builder picks: a, b'],
          queued_dropped: twelve,
          risks_settled: ['Settled one'],
        },
      },
    })
    renderPage()
    const box = await screen.findByTestId('round-drops')
    expect(box.textContent).toContain(t.dropsHeading)
    expect(box.textContent).toContain('Open risks no note settles')
    expect(box.textContent).toContain('Queued items not found in shipped')
    expect(
      screen.getByText(
        'An item that was only reworded is listed too: check the new and shipped lists.'
      )
    ).toBeTruthy()
    expect(box.textContent).toContain('Builder picks: a, b')
    expect(box.textContent).toContain('Queued 12')
    expect(box.textContent).not.toContain('Settled one')
    // Approve and Dismiss right under the box, and again under the text.
    expect(screen.getAllByRole('button', { name: t.approveButton })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: t.dismissButton })).toHaveLength(2)
  })
  it('a draft stored before risks_dropped lists its risks_settled under the dropped-risks label', async () => {
    answer(200, {
      ...pendingDraft,
      draft: {
        ...pendingDraft.draft,
        asked_for: { queued_dropped: [], risks_settled: ['Old risk one', 'Old risk two'] },
      },
    })
    renderPage()
    const box = await screen.findByTestId('round-drops')
    expect(box.textContent).toContain(`${t.dropsRisks}Old risk oneOld risk two`)
    expect(box.textContent).not.toContain(t.dropsQueued)
    expect(box.textContent).toContain(t.dropsHint)
  })
  it('shows no such box when nothing is dropped, or for a draft stored without the lists', async () => {
    answer(200, pendingDraft)
    renderPage()
    await screen.findByText(t.approveButton)
    expect(screen.queryByTestId('round-drops')).toBeNull()
    expect(screen.getAllByRole('button', { name: t.approveButton })).toHaveLength(1)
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

    expect(await screen.findByText('The draft text')).toBeTruthy()
    expect(screen.getByRole('button', { name: t.approveButton })).toBeTruthy()
    expect(screen.getByRole('button', { name: t.dismissButton })).toBeTruthy()
    expect(screen.queryByTestId('approve-on-arrival')).toBeNull()
  })

  it('a 403 says forbidden and shows no draft and no approve, even with approve=1', async () => {
    nav.search = 'approve=1'
    answer(403, { error: 'Forbidden' })
    renderPage()

    expect(await screen.findByText(t.forbidden)).toBeTruthy()
    expect(screen.queryByText('The draft text')).toBeNull()
    expect(screen.queryByTestId('approve-on-arrival')).toBeNull()
    expect(screen.queryByRole('button', { name: t.approveButton })).toBeNull()
  })
})
