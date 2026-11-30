// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import React from 'react'
import { MakeIssueOnArrival } from '../MakeIssueOnArrival'
import { copy } from '@/lib/copy'

const apiFetch = vi.fn()
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))

const res = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

// The module keeps one promise per feedback id for the whole page, so every
// test uses its own id.
const ISSUE = 'https://github.com/o/r/issues/3'

beforeEach(() => {
  apiFetch.mockReset()
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('MakeIssueOnArrival', () => {
  it('posts once under StrictMode and goes to the issue', async () => {
    const body = { id: 'fb-strict', github_issue_url: ISSUE }
    apiFetch.mockResolvedValue(res(200, body))
    const navigate = vi.fn()
    const onUpdated = vi.fn()
    render(
      <React.StrictMode>
        <MakeIssueOnArrival feedbackId="fb-strict" onUpdated={onUpdated} navigate={navigate} />
      </React.StrictMode>
    )
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(ISSUE))
    expect(apiFetch).toHaveBeenCalledTimes(1)
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/feedback/fb-strict/to-github', {
      method: 'POST',
    })
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(onUpdated).toHaveBeenCalledWith(body)
    expect(screen.getByText(copy.adminFeedback.makeIssueDone)).toBeTruthy()
    expect(
      screen.getByRole('link', { name: copy.adminFeedback.makeIssueDoneLink }).getAttribute('href')
    ).toBe(ISSUE)
  })

  it('removes make=issue from the address and keeps id', async () => {
    window.history.replaceState(null, '', '/admin/apps/x?id=fb-addr&make=issue')
    apiFetch.mockResolvedValue(res(200, { id: 'fb-addr', github_issue_url: ISSUE }))
    const navigate = vi.fn()
    render(<MakeIssueOnArrival feedbackId="fb-addr" onUpdated={vi.fn()} navigate={navigate} />)
    expect(window.location.search).toBe('?id=fb-addr')
    await waitFor(() => expect(navigate).toHaveBeenCalled())
  })

  it('a second mount in the same page does not post again', async () => {
    apiFetch.mockResolvedValue(res(200, { id: 'fb-remount', github_issue_url: ISSUE }))
    const navigate = vi.fn()
    const first = render(
      <MakeIssueOnArrival feedbackId="fb-remount" onUpdated={vi.fn()} navigate={navigate} />
    )
    await waitFor(() => expect(navigate).toHaveBeenCalled())
    first.unmount()
    render(<MakeIssueOnArrival feedbackId="fb-remount" onUpdated={vi.fn()} navigate={navigate} />)
    expect(await screen.findByText(copy.adminFeedback.makeIssueDone)).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(1)
    // Intended: the stored outcome sends the second mount on again (the first
    // navigation has normally already left the page). Still one POST.
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2))
    expect(apiFetch).toHaveBeenCalledTimes(1)
  })

  it('after a successful Try again, a remount shows the retry outcome, not the stored failure', async () => {
    apiFetch
      .mockResolvedValueOnce(res(502, { error: 'GitHub: Bad credentials', code: 'github_failed' }))
      .mockResolvedValueOnce(res(200, { id: 'fb-retry-remount', github_issue_url: ISSUE }))
    const navigate = vi.fn()
    const first = render(
      <MakeIssueOnArrival feedbackId="fb-retry-remount" onUpdated={vi.fn()} navigate={navigate} />
    )
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: copy.adminFeedback.makeIssueRetry }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(ISSUE))
    first.unmount()
    render(
      <MakeIssueOnArrival feedbackId="fb-retry-remount" onUpdated={vi.fn()} navigate={navigate} />
    )
    expect(await screen.findByText(copy.adminFeedback.makeIssueDone)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('not found: says the item is gone, offers no Try again', async () => {
    apiFetch.mockResolvedValue(res(404, { error: 'Not found', code: 'not_found' }))
    const navigate = vi.fn()
    render(<MakeIssueOnArrival feedbackId="fb-gone" onUpdated={vi.fn()} navigate={navigate} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(copy.adminFeedback.makeIssueNotFound)
    expect(screen.queryByRole('button', { name: copy.adminFeedback.makeIssueRetry })).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('busy retries run out: ends on the busy alert with Try again', async () => {
    // 10 retries after the first call, so 11 POSTs in all.
    apiFetch.mockResolvedValue(res(409, { error: 'busy', code: 'in_progress' }))
    const navigate = vi.fn()
    render(
      <MakeIssueOnArrival
        feedbackId="fb-busy-out"
        onUpdated={vi.fn()}
        navigate={navigate}
        busyDelayMs={0}
      />
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(copy.adminFeedback.makeIssueBusy)
    expect(screen.getByRole('button', { name: copy.adminFeedback.makeIssueRetry })).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(11)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('no repo: says so, offers no Try again, does not navigate', async () => {
    apiFetch.mockResolvedValue(res(400, { error: 'App has no github_repo set', code: 'no_repo' }))
    const navigate = vi.fn()
    render(<MakeIssueOnArrival feedbackId="fb-norepo" onUpdated={vi.fn()} navigate={navigate} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(copy.adminFeedback.makeIssueNoRepo)
    expect(screen.queryByRole('button', { name: copy.adminFeedback.makeIssueRetry })).toBeNull()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('forbidden: says so', async () => {
    apiFetch.mockResolvedValue(res(403, { error: 'Forbidden' }))
    render(<MakeIssueOnArrival feedbackId="fb-forbidden" onUpdated={vi.fn()} navigate={vi.fn()} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(copy.adminFeedback.makeIssueForbidden)
  })

  it('GitHub failure: says why, and Try again posts once more', async () => {
    apiFetch
      .mockResolvedValueOnce(res(502, { error: 'GitHub: Bad credentials', code: 'github_failed' }))
      .mockResolvedValueOnce(res(200, { id: 'fb-gh', github_issue_url: ISSUE }))
    const navigate = vi.fn()
    render(<MakeIssueOnArrival feedbackId="fb-gh" onUpdated={vi.fn()} navigate={navigate} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(
      copy.adminFeedback.makeIssueFailed('GitHub: Bad credentials')
    )
    fireEvent.click(screen.getByRole('button', { name: copy.adminFeedback.makeIssueRetry }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(ISSUE))
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('GitHub timeout: does not say no issue was made', async () => {
    apiFetch.mockResolvedValueOnce(
      res(502, { error: copy.adminFeedback.makeIssueTimeout, code: 'github_failed' })
    )
    render(<MakeIssueOnArrival feedbackId="fb-timeout" onUpdated={vi.fn()} navigate={vi.fn()} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(copy.adminFeedback.makeIssueTimeout)
    expect(alert.textContent).not.toContain('No issue was made')
    expect(screen.getByRole('button', { name: copy.adminFeedback.makeIssueRetry })).toBeTruthy()
  })

  it('busy: retries, then goes to the issue the other window made', async () => {
    apiFetch
      .mockResolvedValueOnce(res(409, { error: 'in progress', code: 'in_progress' }))
      .mockResolvedValueOnce(res(200, { id: 'fb-busy', github_issue_url: ISSUE }))
    const navigate = vi.fn()
    render(
      <MakeIssueOnArrival
        feedbackId="fb-busy"
        onUpdated={vi.fn()}
        navigate={navigate}
        busyDelayMs={0}
      />
    )
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(ISSUE))
    expect(apiFetch).toHaveBeenCalledTimes(2)
  })

  it('network failure: says so, with Try again', async () => {
    apiFetch.mockRejectedValue(new Error('offline'))
    render(<MakeIssueOnArrival feedbackId="fb-net" onUpdated={vi.fn()} navigate={vi.fn()} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(
      copy.adminFeedback.makeIssueFailed(copy.adminFeedback.makeIssueNetwork)
    )
    expect(screen.getByRole('button', { name: copy.adminFeedback.makeIssueRetry })).toBeTruthy()
  })
})
