// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import React from 'react'
import { ApproveOnArrival } from '../ApproveOnArrival'
import { copy } from '@/lib/copy'

const apiFetch = vi.fn()
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))

const t = copy.rounds.page

const res = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

const result = {
  brief_version: 4,
  import_applied: 'maker_replied',
  step: 'start',
  failed_step: null,
  failed_message: null,
  session_number: 2,
  emailed_to: ['m@example.com'],
  suppressed: false,
  memory_written: ['voice'],
}
const applied = (id: string) => res(200, { draft_id: id, state: 'applied', result })

// The module keeps one promise per draft id for the whole page, so every test
// uses its own id.
beforeEach(() => {
  apiFetch.mockReset()
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('ApproveOnArrival', () => {
  it('posts once on arrival and strips approve=1 from the address', async () => {
    window.history.replaceState(null, '', '/rounds/d-arrive?approve=1&x=1')
    apiFetch.mockResolvedValue(applied('d-arrive'))
    render(<ApproveOnArrival draftId="d-arrive" projectId="p1" slug="shapes" />)
    expect(window.location.pathname + window.location.search).toBe('/rounds/d-arrive?x=1')
    expect(await screen.findByText(t.savedBrief(4))).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch).toHaveBeenCalledWith('/api/rounds/d-arrive/approve', { method: 'POST' })
  })

  it('two mounts make one POST', async () => {
    apiFetch.mockResolvedValue(applied('d-two'))
    const first = render(
      <React.StrictMode>
        <ApproveOnArrival draftId="d-two" projectId="p1" slug="shapes" />
      </React.StrictMode>
    )
    await screen.findByText(t.savedBrief(4))
    first.unmount()
    render(<ApproveOnArrival draftId="d-two" projectId="p1" slug="shapes" />)
    expect(await screen.findByText(t.savedBrief(4))).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('shows the result when applied', async () => {
    apiFetch.mockResolvedValue(applied('d-result'))
    render(<ApproveOnArrival draftId="d-result" projectId="p1" slug="shapes" />)
    expect(screen.getByText(t.working)).toBeTruthy()
    expect(await screen.findByText(t.started(2))).toBeTruthy()
    expect(screen.getByText(t.emailed('m@example.com'))).toBeTruthy()
    expect(screen.getByText(t.memory('voice'))).toBeTruthy()
  })

  it('waits and posts again while busy', async () => {
    apiFetch
      .mockResolvedValueOnce(res(409, { error: 'in_progress' }))
      .mockResolvedValueOnce(applied('d-busy'))
    render(<ApproveOnArrival draftId="d-busy" projectId="p1" slug="shapes" busyDelayMs={1} />)
    expect(await screen.findByText(t.savedBrief(4))).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('on stale, asks for a new draft once and links to it', async () => {
    apiFetch
      .mockResolvedValueOnce(res(409, { error: 'stale' }))
      .mockResolvedValueOnce(res(200, { draft_id: 'd2', state: 'pending' }))
    render(
      <React.StrictMode>
        <ApproveOnArrival draftId="d-stale" projectId="p1" slug="shapes" />
      </React.StrictMode>
    )
    expect(await screen.findByText(t.stale)).toBeTruthy()
    const link = await screen.findByRole('link', { name: t.rebuiltLink })
    expect(link.getAttribute('href')).toBe('/rounds/d2')
    expect(screen.getByText(t.rebuilt)).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(2)
    expect(apiFetch).toHaveBeenLastCalledWith('/api/rounds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: 'p1' }),
    })
  })

  it('a failed rebuild says why', async () => {
    apiFetch
      .mockResolvedValueOnce(res(409, { error: 'stale' }))
      .mockResolvedValueOnce(res(200, { draft_id: 'd3', state: 'failed', message: 'x' }))
    render(<ApproveOnArrival draftId="d-stale-fail" projectId="p1" slug="shapes" />)
    expect(await screen.findByText(t.rebuildFailed('x'))).toBeTruthy()
    expect(screen.queryByRole('link', { name: t.rebuiltLink })).toBeNull()
  })

  it('forbidden shows the owner line and no retry', async () => {
    apiFetch.mockResolvedValue(res(403, { error: 'Forbidden' }))
    render(<ApproveOnArrival draftId="d-forbidden" projectId="p1" slug="shapes" />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(t.forbidden)
    expect(screen.queryByRole('button', { name: t.retry })).toBeNull()
  })

  it('a network error offers Try again', async () => {
    apiFetch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(applied('d-net'))
    render(<ApproveOnArrival draftId="d-net" projectId="p1" slug="shapes" />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(t.network)
    fireEvent.click(screen.getByRole('button', { name: t.retry }))
    expect(await screen.findByText(t.savedBrief(4))).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('an interrupted approval says to check before doing anything, with no retry', async () => {
    apiFetch.mockResolvedValue(
      res(409, { error: 'apply_failed', code: 'interrupted', message: 'closed by another call' })
    )
    render(<ApproveOnArrival draftId="d-interrupted" projectId="p1" slug="shapes" />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(t.interrupted)
    expect(screen.queryByRole('button', { name: t.retry })).toBeNull()
  })

  it('a failed read saved nothing and offers Try again', async () => {
    apiFetch.mockResolvedValue(
      res(409, { error: 'apply_failed', code: 'read_failed', message: 'deadline exceeded' })
    )
    render(<ApproveOnArrival draftId="d-read" projectId="p1" slug="shapes" />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(t.applyFailed('deadline exceeded'))
    expect(screen.getByRole('button', { name: t.retry })).toBeTruthy()
  })

  it('a closed draft says why', async () => {
    apiFetch.mockResolvedValue(res(409, { error: 'not_pending', state: 'superseded' }))
    render(<ApproveOnArrival draftId="d-closed" projectId="p1" slug="shapes" />)
    expect(await screen.findByText(t.closed.superseded)).toBeTruthy()
  })

  it('a repeat approve on an interrupted draft says it was interrupted', async () => {
    apiFetch.mockResolvedValue(
      res(409, {
        error: 'not_pending',
        state: 'apply_failed',
        apply_error: { code: 'interrupted', message: 'closed by another call' },
      })
    )
    render(<ApproveOnArrival draftId="d-again" projectId="p1" slug="shapes" />)
    expect(await screen.findByText(t.interrupted)).toBeTruthy()
    expect(screen.queryByText(t.closed.apply_failed)).toBeNull()
  })

  it('a rebuild the server refuses says so in plain words', async () => {
    apiFetch
      .mockResolvedValueOnce(res(409, { error: 'stale' }))
      .mockResolvedValueOnce(res(403, { error: 'Forbidden' }))
    render(<ApproveOnArrival draftId="d-stale-403" projectId="p1" slug="shapes" />)
    expect(await screen.findByText(t.rebuildFailed(t.forbidden))).toBeTruthy()
    expect(screen.queryByText(/Forbidden/)).toBeNull()
  })

  it('Try again is disabled while its request runs', async () => {
    let answer: (value: unknown) => void = () => {}
    apiFetch
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    render(<ApproveOnArrival draftId="d-retry-guard" projectId="p1" slug="shapes" />)
    await screen.findByRole('alert')
    const button = screen.getByRole('button', { name: t.retry }) as HTMLButtonElement
    fireEvent.click(button)
    fireEvent.click(button)
    expect(apiFetch).toHaveBeenCalledTimes(2)
    // While the retry runs, no Try again can be pressed.
    const again = screen.queryByRole('button', { name: t.retry }) as HTMLButtonElement | null
    expect(again === null || again.disabled).toBe(true)
    answer(applied('d-retry-guard'))
    expect(await screen.findByText(t.savedBrief(4))).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })
})
