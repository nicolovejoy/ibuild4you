// @vitest-environment jsdom
// The Brief tab's line about a drafted round: the waiting line with Review and
// Dismiss, and the "Draft the round now" button with one sentence per outcome.
// The real hooks run; only the network is scripted.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { RoundDraftLine } from '../RoundDraftLine'
import { copy } from '@/lib/copy'

const t = copy.rounds.desk

type Answer = { status: number; body: unknown }
// What GET /api/rounds/<id> answers, by draft id.
let draftReads: Record<string, Answer>
let draftPost: Answer | Promise<Answer>
let dismissPost: Answer

const apiFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
  const method = init?.method ?? 'GET'
  const answer = async (a: Answer | Promise<Answer>) => {
    const { status, body } = await a
    return new Response(JSON.stringify(body), { status })
  }
  if (url === '/api/rounds' && method === 'POST') return answer(draftPost)
  if (url === '/api/rounds/d1/dismiss' && method === 'POST') {
    // A dismiss that went through, or that found the draft already closed (409),
    // leaves the draft dismissed: the refetch that follows reads that.
    if (dismissPost.status === 200 || dismissPost.status === 409) draftReads.d1 = view('dismissed')
    return answer(dismissPost)
  }
  const read = url.match(/^\/api\/rounds\/(\w+)$/)
  if (read && draftReads[read[1]]) return answer(draftReads[read[1]])
  return new Response('{}', { status: 404 })
})
vi.mock('@/lib/firebase/api-fetch', () => ({
  apiFetch: (...a: [string, { method?: string; body?: string }?]) => apiFetch(...a),
}))

const view = (state: string, created_at = '2026-12-04T03:30:00.000Z', id = 'd1') => ({
  status: 200,
  body: {
    draft: { id, project_id: 'p1', state, created_at },
    project: { slug: 'shapes', title: 'Shapes', requester_first_name: 'Danny' },
  },
})

function renderLine(pendingId: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  const tree = (id: string | null) => (
    <QueryClientProvider client={client}>
      <RoundDraftLine projectId="p1" pendingId={id} />
    </QueryClientProvider>
  )
  const { rerender } = render(tree(pendingId))
  // What the project read does when the pointer moves.
  return { client, invalidate, setPendingId: (id: string | null) => rerender(tree(id)) }
}

// The draft read has been answered (either way) and the page has had its render.
async function draftReadSettled(client: QueryClient, id: string) {
  await waitFor(() =>
    expect(['success', 'error']).toContain(client.getQueryState(['round-draft', id])?.status)
  )
  await act(async () => {})
}

const press = () => fireEvent.click(screen.getByRole('button', { name: t.draftNow }))

beforeEach(() => {
  apiFetch.mockClear()
  draftReads = { d1: view('pending') }
  draftPost = { status: 200, body: { draft_id: 'd2', state: 'pending', reused: false } }
  dismissPost = { status: 200, body: { draft_id: 'd1', state: 'dismissed' } }
})
afterEach(cleanup)

describe('RoundDraftLine, the waiting line', () => {
  it('shows the waiting line with Review and Dismiss for a pending draft', async () => {
    renderLine('d1')
    // 03:30 UTC on Dec 4 is still Dec 3 in Los Angeles.
    expect(await screen.findByText(t.waiting('Dec 3'))).toBeTruthy()
    expect(screen.getByText(t.waiting('Dec 3')).textContent).toBe(
      'A drafted round waits for your approval, made Dec 3.'
    )
    expect(screen.getByRole('link', { name: t.review })).toBeTruthy()
    expect(screen.getByRole('button', { name: t.dismiss })).toBeTruthy()
  })

  it('shows no waiting line when the draft is not pending', async () => {
    draftReads.d1 = view('applied')
    const { client } = renderLine('d1')
    await draftReadSettled(client, 'd1')
    expect(screen.queryByText(/waits for your approval/)).toBeNull()
    expect(screen.queryByRole('button', { name: t.dismiss })).toBeNull()
  })

  it('reads no draft and shows no waiting line when nothing is pending', async () => {
    renderLine(null)
    expect(apiFetch).not.toHaveBeenCalled()
    expect(screen.queryByText(/waits for your approval/)).toBeNull()
    expect(screen.getByRole('button', { name: t.draftNow })).toBeTruthy()
  })

  it('Review links to /rounds/<id> with no approve param', async () => {
    renderLine('d1')
    const link = await screen.findByRole('link', { name: t.review })
    expect(link.getAttribute('href')).toBe('/rounds/d1')
  })

  it('Dismiss calls the mutation with the id, then the line goes and the project is read again', async () => {
    const { invalidate } = renderLine('d1')
    fireEvent.click(await screen.findByRole('button', { name: t.dismiss }))
    await waitFor(() => expect(screen.queryByText(/waits for your approval/)).toBeNull())
    expect(apiFetch).toHaveBeenCalledWith('/api/rounds/d1/dismiss', { method: 'POST' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['resolveProject'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects'] })
  })
})

describe('RoundDraftLine, Dismiss', () => {
  it('shows the line for a later pending draft after another was dismissed', async () => {
    draftReads.d2 = view('pending', '2026-12-04T20:00:00.000Z', 'd2')
    const { setPendingId } = renderLine('d1')
    fireEvent.click(await screen.findByRole('button', { name: t.dismiss }))
    await waitFor(() => expect(screen.queryByText(/waits for your approval/)).toBeNull())

    // The project now points at the next draft.
    setPendingId('d2')
    expect(await screen.findByText(t.waiting('Dec 4'))).toBeTruthy()
    expect(screen.getByRole('link', { name: t.review }).getAttribute('href')).toBe('/rounds/d2')
  })

  it('says the dismiss did not go through when it fails, and keeps the line', async () => {
    dismissPost = { status: 500, body: { error: 'boom' } }
    renderLine('d1')
    fireEvent.click(await screen.findByRole('button', { name: t.dismiss }))
    expect(await screen.findByText(t.dismissFailed)).toBeTruthy()
    expect(screen.getByText(/waits for your approval/)).toBeTruthy()
  })

  it('a failed dismiss of one draft shows no failure under the next one', async () => {
    dismissPost = { status: 500, body: { error: 'boom' } }
    draftReads.d2 = view('pending', '2026-12-04T20:00:00.000Z', 'd2')
    const { setPendingId } = renderLine('d1')
    fireEvent.click(await screen.findByRole('button', { name: t.dismiss }))
    expect(await screen.findByText(t.dismissFailed)).toBeTruthy()

    // The project now points at another pending draft.
    setPendingId('d2')
    expect(await screen.findByText(t.waiting('Dec 4'))).toBeTruthy()
    expect(screen.queryByText(t.dismissFailed)).toBeNull()
  })

  it('shows no failure for a 409: the draft is read again and the line goes', async () => {
    dismissPost = { status: 409, body: { error: 'not pending' } }
    renderLine('d1')
    fireEvent.click(await screen.findByRole('button', { name: t.dismiss }))
    await waitFor(() => expect(screen.queryByText(/waits for your approval/)).toBeNull())
    expect(screen.queryByText(t.dismissFailed)).toBeNull()
  })
})

describe('RoundDraftLine, Draft the round now', () => {
  it('posts the project id, and the button is disabled and says Drafting while the call runs', async () => {
    let finish: (a: Answer) => void = () => {}
    draftPost = new Promise<Answer>((resolve) => {
      finish = resolve
    })
    renderLine()
    press()
    const button = await screen.findByRole('button', { name: t.drafting })
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(apiFetch).toHaveBeenCalledWith('/api/rounds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: 'p1' }),
    })
    finish({ status: 200, body: { draft_id: 'd2', state: 'pending', reused: false } })
    expect(await screen.findByText(t.ready)).toBeTruthy()
    expect((screen.getByRole('button', { name: t.draftNow }) as HTMLButtonElement).disabled).toBe(
      false
    )
  })

  it('says a draft is ready, with Review, for a new pending draft', async () => {
    renderLine()
    press()
    expect(await screen.findByText(t.ready)).toBeTruthy()
    expect(screen.getByRole('link', { name: t.review }).getAttribute('href')).toBe('/rounds/d2')
  })

  it('says a draft is already waiting, with Review, when the draft was reused', async () => {
    draftPost = { status: 200, body: { draft_id: 'd3', state: 'pending', reused: true } }
    renderLine()
    press()
    expect(await screen.findByText(t.alreadyWaiting)).toBeTruthy()
    expect(screen.getByRole('link', { name: t.review }).getAttribute('href')).toBe('/rounds/d3')
  })

  it('says no draft was made, with the reason, when drafting failed', async () => {
    draftPost = { status: 200, body: { state: 'failed', message: 'the brief has no content yet' } }
    renderLine()
    press()
    expect(await screen.findByText(t.failed('the brief has no content yet'))).toBeTruthy()
    expect(screen.getByText(t.failed('the brief has no content yet')).textContent).toBe(
      'No draft was made: the brief has no content yet'
    )
  })

  it('says a draft is already being made on a 409', async () => {
    draftPost = { status: 409, body: { error: 'in progress' } }
    renderLine()
    press()
    expect(await screen.findByText(t.busy)).toBeTruthy()
  })

  it('says the daily limit is reached on a 429', async () => {
    draftPost = { status: 429, body: { error: 'cap' } }
    renderLine()
    press()
    expect(await screen.findByText(t.dailyCap)).toBeTruthy()
  })

  it('says it did not go through on any other answer', async () => {
    draftPost = { status: 500, body: { error: 'boom' } }
    renderLine()
    press()
    expect(await screen.findByText(t.error)).toBeTruthy()
  })

  it('says it did not go through when the request itself fails', async () => {
    apiFetch.mockRejectedValueOnce(new Error('offline'))
    renderLine()
    press()
    expect(await screen.findByText(t.error)).toBeTruthy()
  })

  it('reads the project again after a pending answer, so the waiting line appears at once', async () => {
    const { invalidate } = renderLine()
    press()
    await screen.findByText(t.ready)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['resolveProject'] })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['projects'] })
  })

  it('does not read the project again after an answer that made no draft', async () => {
    draftPost = { status: 200, body: { state: 'failed', message: 'no brief' } }
    const { invalidate } = renderLine()
    press()
    await screen.findByText(t.failed('no brief'))
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('shows one Review link for a draft the waiting line already shows', async () => {
    draftPost = { status: 200, body: { draft_id: 'd1', state: 'pending', reused: true } }
    renderLine('d1')
    await screen.findByText(t.waiting('Dec 3'))
    press()
    // The result sentence stays; its own Review link goes.
    expect(await screen.findByText(t.alreadyWaiting)).toBeTruthy()
    expect(screen.getAllByRole('link', { name: t.review })).toHaveLength(1)
  })
})
