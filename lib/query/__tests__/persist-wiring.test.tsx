// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  renderHook,
  render,
  screen,
  waitFor,
  act,
  fireEvent,
  cleanup,
} from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { PERSIST_PREFIX, PERSIST_MAX_AGE } from '../persist'

// The dashboard list is kept on the device (lib/query/persist.ts). This file
// checks the wiring: sign-out paths clear it, the persisted queries outlive
// the default gcTime, and the provider starts and stops it with the user.

const KEY = PERSIST_PREFIX + 'u1'

// What the auth mock hands out: the callback onAuthStateChanged was given.
const authCallbacks: Array<(user: { uid: string } | null) => void> = []
const firebaseSignOut = vi.fn()
const routerPush = vi.fn()

vi.mock('@/lib/firebase/client', () => ({
  auth: {
    onAuthStateChanged: (cb: (user: { uid: string } | null) => void) => {
      authCallbacks.push(cb)
      return () => {
        const i = authCallbacks.indexOf(cb)
        if (i >= 0) authCallbacks.splice(i, 1)
      }
    },
  },
}))
vi.mock('firebase/auth', () => ({
  signOut: (...args: unknown[]) => firebaseSignOut(...args),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: routerPush, refresh: vi.fn() }),
}))
vi.mock('@/lib/firebase/api-fetch', () => ({
  apiFetch: (url: string) => globalThis.fetch(url),
}))
vi.mock('@/components/locale-context', () => ({
  useMakerCopy: () => ({
    common: {
      homeHref: '/',
      signOut: 'Sign out',
      accountName: 'Account name',
      addLabel: 'Add',
      aboutHref: '/about',
      about: 'About',
      setPassword: 'Set password',
      admin: 'Admin',
      labelPlaceholder: '',
      saveAccountName: 'Save',
      cancel: 'Cancel',
    },
  }),
}))
vi.mock('@/components/SetPasswordModal', () => ({ SetPasswordModal: () => null }))
vi.mock('@/components/locale-provider', () => ({
  LocaleProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock('@/lib/hooks/useApproval', () => ({
  useApproval: () => ({ approved: true, loading: false }),
}))

const startQueryPersistence = vi.fn()
vi.mock('../persist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../persist')>()
  return {
    ...actual,
    startQueryPersistence: (...args: Parameters<typeof actual.startQueryPersistence>) =>
      startQueryPersistence(...args),
  }
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

function wrapperFor(client: QueryClient) {
  function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  return Wrapper
}

const realFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
})
beforeEach(() => {
  localStorage.clear()
  authCallbacks.length = 0
  firebaseSignOut.mockReset()
  routerPush.mockReset()
  startQueryPersistence.mockReset()
  startQueryPersistence.mockResolvedValue(() => {})
})

describe('sign-out clears the stored queries', () => {
  it('useAuth().signOut removes the key before Firebase signs out', async () => {
    const { useAuth } = await import('@/lib/hooks/useAuth')
    localStorage.setItem(KEY, 'stored')
    let keyWhenFirebaseCalled: string | null = 'unset'
    firebaseSignOut.mockImplementation(async () => {
      keyWhenFirebaseCalled = localStorage.getItem(KEY)
    })
    const { result } = renderHook(() => useAuth())
    await act(async () => {
      await result.current.signOut()
    })
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(firebaseSignOut).toHaveBeenCalledTimes(1)
    expect(keyWhenFirebaseCalled).toBeNull()
  })

  it("the user menu's sign-out removes the key before Firebase signs out", async () => {
    const { UserMenu } = await import('@/components/user-menu')
    const fetchMock = vi.fn(async () =>
      json({ uid: 'u1', email: 'a@b.c', system_roles: [], first_name: null, account_label: null })
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    localStorage.setItem(KEY, 'stored')
    let keyWhenFirebaseCalled: string | null = 'unset'
    firebaseSignOut.mockImplementation(async () => {
      keyWhenFirebaseCalled = localStorage.getItem(KEY)
    })
    render(<UserMenu />, { wrapper: wrapperFor(new QueryClient()) })
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1', email: 'a@b.c' } as never)))
    fireEvent.click(await screen.findByTitle('a@b.c'))
    fireEvent.click(await screen.findByText('Sign out'))
    await waitFor(() => expect(firebaseSignOut).toHaveBeenCalledTimes(1))
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(keyWhenFirebaseCalled).toBeNull()
  })
})

describe('gcTime', () => {
  it('useProjects and useCurrentUser keep data for 7 days', async () => {
    const { useProjects, useCurrentUser } = await import('@/lib/query/hooks')
    globalThis.fetch = vi.fn(async () => json([])) as unknown as typeof fetch
    const client = new QueryClient()
    const wrapper = wrapperFor(client)
    const projects = renderHook(() => useProjects(), { wrapper })
    const user = renderHook(() => useCurrentUser(), { wrapper })
    await waitFor(() => expect(projects.result.current.isSuccess).toBe(true))
    await waitFor(() => expect(user.result.current.isSuccess).toBe(true))
    expect(client.getQueryCache().find({ queryKey: ['projects'] })!.gcTime).toBe(PERSIST_MAX_AGE)
    expect(client.getQueryCache().find({ queryKey: ['currentUser'] })!.gcTime).toBe(PERSIST_MAX_AGE)
  })

  it('the approval check keeps data for 7 days', async () => {
    const { useApproval } =
      await vi.importActual<typeof import('@/lib/hooks/useApproval')>('@/lib/hooks/useApproval')
    globalThis.fetch = vi.fn(async () => json({ approved: true })) as unknown as typeof fetch
    const client = new QueryClient()
    const { result } = renderHook(() => useApproval(), { wrapper: wrapperFor(client) })
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1' })))
    await waitFor(() => expect(result.current.approved).toBe(true))
    expect(client.getQueryCache().find({ queryKey: ['approval', 'u1'] })!.gcTime).toBe(
      PERSIST_MAX_AGE
    )
  })
})

describe('useQueryPersistence (in Providers)', () => {
  async function mountProviders() {
    const { Providers } = await import('@/app/providers')
    return render(
      <Providers>
        <div>child</div>
      </Providers>
    )
  }

  it('starts persistence for the signed-in uid', async () => {
    await mountProviders()
    await screen.findByText('child')
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1' })))
    await waitFor(() => expect(startQueryPersistence).toHaveBeenCalledTimes(1))
    expect(startQueryPersistence.mock.calls[0][1]).toBe('u1')
  })

  it('stops the previous one when the uid changes, and on sign-out only stops', async () => {
    const stopU1 = vi.fn()
    const stopU2 = vi.fn()
    startQueryPersistence.mockResolvedValueOnce(stopU1).mockResolvedValueOnce(stopU2)
    await mountProviders()
    await screen.findByText('child')
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1' })))
    await waitFor(() => expect(startQueryPersistence).toHaveBeenCalledTimes(1))
    await act(async () => {})
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u2' })))
    await waitFor(() => expect(startQueryPersistence).toHaveBeenCalledTimes(2))
    expect(stopU1).toHaveBeenCalledTimes(1)
    await act(async () => {})
    act(() => authCallbacks.forEach((cb) => cb(null)))
    expect(stopU2).toHaveBeenCalledTimes(1)
    expect(startQueryPersistence).toHaveBeenCalledTimes(2)
  })

  it('drops a start that resolves after the uid changed', async () => {
    const stopLate = vi.fn()
    let resolveFirst: (stop: () => void) => void = () => {}
    startQueryPersistence
      .mockReturnValueOnce(new Promise<() => void>((r) => (resolveFirst = r)))
      .mockResolvedValueOnce(() => {})
    await mountProviders()
    await screen.findByText('child')
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1' })))
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u2' })))
    await waitFor(() => expect(startQueryPersistence).toHaveBeenCalledTimes(2))
    await act(async () => {
      resolveFirst(stopLate)
    })
    expect(stopLate).toHaveBeenCalledTimes(1)
  })

  it('stops on unmount', async () => {
    const stop = vi.fn()
    startQueryPersistence.mockResolvedValueOnce(stop)
    const view = await mountProviders()
    await screen.findByText('child')
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1' })))
    await waitFor(() => expect(startQueryPersistence).toHaveBeenCalledTimes(1))
    await act(async () => {})
    view.unmount()
    expect(stop).toHaveBeenCalledTimes(1)
  })
  it('clears the in-memory cache when the user changes, before the next start', async () => {
    const { queryClient } = await import('@/lib/query/query-client')
    queryClient.setQueryData(['projects'], [{ id: 'u1-project' }])
    let cacheWhenU2Started: unknown = 'unset'
    startQueryPersistence.mockImplementation(async (_client: unknown, uid: string) => {
      if (uid === 'u2') cacheWhenU2Started = queryClient.getQueryData(['projects'])
      return () => {}
    })
    await mountProviders()
    await screen.findByText('child')
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1' })))
    await act(async () => {})
    act(() => authCallbacks.forEach((cb) => cb(null)))
    expect(queryClient.getQueryData(['projects'])).toBeUndefined()
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u2' })))
    await waitFor(() => expect(startQueryPersistence).toHaveBeenCalledTimes(2))
    expect(cacheWhenU2Started).toBeUndefined()
    queryClient.clear()
  })

  it('does not clear the cache on the first sign-in of a page load', async () => {
    const { queryClient } = await import('@/lib/query/query-client')
    queryClient.setQueryData(['projects'], [{ id: 'kept' }])
    await mountProviders()
    await screen.findByText('child')
    act(() => authCallbacks.forEach((cb) => cb({ uid: 'u1' })))
    await waitFor(() => expect(startQueryPersistence).toHaveBeenCalledTimes(1))
    expect(queryClient.getQueryData(['projects'])).toEqual([{ id: 'kept' }])
    queryClient.clear()
  })
})
