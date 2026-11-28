// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { useApproval } from '../useApproval'

// Dashboard load speed: the approval answer is cached in React Query, so a
// second page (or a second component) does not ask the server again.

vi.mock('@/lib/firebase/api-fetch', () => ({
  apiFetch: (url: string, options?: RequestInit) => globalThis.fetch(url, options),
}))
vi.mock('../useAuth', () => ({
  useAuth: () => ({ user: { uid: 'u1' }, loading: false }),
}))

const fetchMock = vi.fn()
beforeEach(() => {
  fetchMock.mockReset()
  globalThis.fetch = fetchMock as unknown as typeof fetch
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('useApproval', () => {
  it('asks the server once for two users of the hook', async () => {
    fetchMock.mockImplementation(async () => json({ approved: true }))
    const client = new QueryClient()
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const a = renderHook(() => useApproval(), { wrapper })
    await waitFor(() => expect(a.result.current.approved).toBe(true))
    const b = renderHook(() => useApproval(), { wrapper })
    expect(b.result.current).toEqual({ approved: true, loading: false })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reads a failed check as not approved, without retrying', async () => {
    fetchMock.mockImplementation(async () => json({ error: 'x' }, 500))
    const client = new QueryClient()
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useApproval(), { wrapper })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.approved).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
