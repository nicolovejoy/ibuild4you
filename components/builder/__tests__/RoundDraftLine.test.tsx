// @vitest-environment jsdom
// The Brief tab's line about a drafted round: the waiting line with Review and
// Dismiss, and the "Draft the round now" button with one sentence per outcome.
// The real hooks run; only the network is scripted.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { RoundDraftLine } from '../RoundDraftLine'
import { copy } from '@/lib/copy'

const t = copy.rounds.desk

type Answer = { status: number; body: unknown }
let draftRead: Answer
let draftPost: Answer | Promise<Answer>
let dismissPost: Answer

const apiFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
  const method = init?.method ?? 'GET'
  const answer = async (a: Answer | Promise<Answer>) => {
    const { status, body } = await a
    return new Response(JSON.stringify(body), { status })
  }
  if (url === '/api/rounds' && method === 'POST') return answer(draftPost)
  if (url === '/api/rounds/d1/dismiss' && method === 'POST') return answer(dismissPost)
  if (url === '/api/rounds/d1') return answer(draftRead)
  return new Response('{}', { status: 404 })
})
vi.mock('@/lib/firebase/api-fetch', () => ({
  apiFetch: (...a: [string, { method?: string; body?: string }?]) => apiFetch(...a),
}))

const view = (state: string, created_at = '2026-12-04T03:30:00.000Z') => ({
  status: 200,
  body: {
    draft: { id: 'd1', project_id: 'p1', state, created_at },
    project: { slug: 'shapes', title: 'Shapes', requester_first_name: 'Danny' },
  },
})

function renderLine(pendingId: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <RoundDraftLine projectId="p1" pendingId={pendingId} />
    </QueryClientProvider>
  )
  return { invalidate }
}

const press = () => fireEvent.click(screen.getByRole('button', { name: t.draftNow }))

beforeEach(() => {
  apiFetch.mockClear()
  draftRead = view('pending')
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
    draftRead = view('applied')
    renderLine('d1')
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/api/rounds/d1'))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText(/waits for your approval/)).toBeNull()
    expect(screen.queryByRole('button', { name: t.dismiss })).toBeNull()
  })

  it('reads no draft and shows no waiting line when nothing is pending', async () => {
    renderLine(null)
    await new Promise((r) => setTimeout(r, 20))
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
})
