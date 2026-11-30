// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { QueryClient, onlineManager } from '@tanstack/react-query'
import {
  PERSIST_PREFIX,
  PERSIST_MAX_AGE,
  startQueryPersistence,
  clearPersistedQueries,
} from '../persist'

// The dashboard's three queries (approval, currentUser, projects) are kept in
// localStorage per user, so a reload paints the last list at once.

const START = new Date('2026-11-29T12:00:00Z')
// The persister waits 1000 ms before it writes. Move past it.
const pastThrottle = () => vi.advanceTimersByTime(1100)
const stored = (uid: string) => localStorage.getItem(PERSIST_PREFIX + uid)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
  localStorage.clear()
})
afterEach(() => {
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
  vi.useRealTimers()
})

// Fills a client the way the dashboard does and waits for the write.
async function persistForU1(client: QueryClient) {
  const stop = await startQueryPersistence(client, 'u1')
  client.setQueryData(['projects'], [{ id: 'p1' }])
  client.setQueryData(['currentUser'], { uid: 'u1' })
  client.setQueryData(['approval', 'u1'], true)
  client.setQueryData(['messages', 's1'], [{ id: 'm' }])
  pastThrottle()
  return stop
}

describe('startQueryPersistence', () => {
  it('persists projects, currentUser and approval=true for that uid', async () => {
    await persistForU1(new QueryClient())
    const json = stored('u1')
    expect(json).toContain('p1')
    expect(json).toContain('currentUser')
    expect(json).toContain('approval')
    expect(json).not.toContain('messages')
  })

  it('does not persist approval=false', async () => {
    const client = new QueryClient()
    await startQueryPersistence(client, 'u1')
    client.setQueryData(['approval', 'u1'], false)
    pastThrottle()
    expect(stored('u1')).not.toContain('approval')
  })

  it('restores the list into a fresh client for the same uid', async () => {
    await persistForU1(new QueryClient())
    const b = new QueryClient()
    await startQueryPersistence(b, 'u1')
    expect(b.getQueryData(['projects'])).toEqual([{ id: 'p1' }])
  })

  it('restores nothing for another uid', async () => {
    await persistForU1(new QueryClient())
    const b = new QueryClient()
    await startQueryPersistence(b, 'u2')
    expect(b.getQueryData(['projects'])).toBeUndefined()
  })

  it('does not overwrite newer data', async () => {
    await persistForU1(new QueryClient())
    const b = new QueryClient()
    b.setQueryData(['projects'], [{ id: 'fresh' }], { updatedAt: Date.now() + 5000 })
    await startQueryPersistence(b, 'u1')
    expect(b.getQueryData(['projects'])).toEqual([{ id: 'fresh' }])
  })

  it('drops a store older than 7 days', async () => {
    await persistForU1(new QueryClient())
    vi.setSystemTime(new Date(START.getTime() + PERSIST_MAX_AGE + 24 * 60 * 60 * 1000))
    const b = new QueryClient()
    await startQueryPersistence(b, 'u1')
    expect(b.getQueryData(['projects'])).toBeUndefined()
  })

  it('stops writing after the returned unsubscribe is called', async () => {
    const client = new QueryClient()
    const stop = await startQueryPersistence(client, 'u1')
    stop()
    client.setQueryData(['projects'], [{ id: 'p1' }])
    pastThrottle()
    expect(stored('u1')).toBeNull()
  })

  it('warns and returns a no-op when the stored text cannot be read', async () => {
    localStorage.setItem(PERSIST_PREFIX + 'u1', '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const stop = await startQueryPersistence(new QueryClient(), 'u1')
    expect(warn).toHaveBeenCalled()
    expect(() => stop()).not.toThrow()
  })

  it('does not store a mutation paused while offline', async () => {
    const client = new QueryClient()
    await startQueryPersistence(client, 'u1')
    onlineManager.setOnline(false)
    // A chat message waiting to be sent: its variables must not reach the device.
    void client
      .getMutationCache()
      .build(client, { mutationFn: async () => 'sent' })
      .execute({ text: 'secret words' })
    client.setQueryData(['projects'], [{ id: 'p1' }])
    pastThrottle()
    expect(stored('u1')).toContain('p1')
    expect(stored('u1')).not.toContain('secret words')
  })

  it('writes nothing after stop, even for a write already waiting (sign-out)', async () => {
    const client = new QueryClient()
    const stop = await startQueryPersistence(client, 'u1')
    client.setQueryData(['projects'], [{ id: 'p1' }])
    stop()
    clearPersistedQueries()
    pastThrottle()
    expect(stored('u1')).toBeNull()
  })
})

describe('clearPersistedQueries', () => {
  it('stops the active persistence first, so a later cache change is not written back', async () => {
    const client = new QueryClient()
    await startQueryPersistence(client, 'u1')
    clearPersistedQueries()
    client.setQueryData(['projects'], [{ id: 'p1' }])
    pastThrottle()
    expect(stored('u1')).toBeNull()
  })

  it("removes every user's key and nothing else", () => {
    localStorage.setItem(PERSIST_PREFIX + 'u1', 'a')
    localStorage.setItem(PERSIST_PREFIX + 'u2', 'b')
    localStorage.setItem('other-key', 'c')
    clearPersistedQueries()
    expect(localStorage.getItem(PERSIST_PREFIX + 'u1')).toBeNull()
    expect(localStorage.getItem(PERSIST_PREFIX + 'u2')).toBeNull()
    expect(localStorage.getItem('other-key')).toBe('c')
  })
})
