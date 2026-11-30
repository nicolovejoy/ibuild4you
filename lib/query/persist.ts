import type { Query, QueryClient } from '@tanstack/react-query'
import {
  persistQueryClientRestore,
  persistQueryClientSubscribe,
} from '@tanstack/react-query-persist-client'
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister'

// Keeps the dashboard's three queries (approval, currentUser, projects) in
// localStorage, one store per user, so a reload paints the last list at once
// and then refreshes it.

export const PERSIST_PREFIX = 'ibuild4you-rq:'
export const PERSIST_MAX_AGE = 7 * 24 * 60 * 60 * 1000
// Change this string when the shape of a persisted query changes: every
// stored copy is then dropped instead of hydrated into the new code.
export const PERSIST_BUSTER = '1'

// Only these queries are written to the device. Approval is stored only when
// it is true: a stored "false" would show a refusal before the server is asked.
export function shouldPersistQuery(query: Query): boolean {
  if (query.state.status !== 'success') return false
  const name = query.queryKey[0]
  if (name === 'currentUser' || name === 'projects') return true
  if (name === 'approval') return query.state.data === true
  return false
}

// The stop function of the most recent start, so that clearing the device
// (sign-out) can stop the writing first. Cleared when that stop runs.
let activeStop: (() => void) | null = null

// Restores the stored copy for this user into the client, then starts writing
// changes back. Returns the function that stops the writing. Hydrate keeps
// whatever the client already holds if it is newer than the stored copy.
// A storage problem (private mode, quota, unreadable text) is logged and
// answered with a no-op: the dashboard works without the stored copy.
export async function startQueryPersistence(client: QueryClient, uid: string): Promise<() => void> {
  try {
    // The persister arms a one-second timer on a change and writes when it fires.
    // Once stopped (sign-out), a write already waiting must not put the user's
    // list back on the device, so the storage ignores writes after stop.
    let stopped = false
    const storage = window.localStorage
    // The sync persister is deprecated but kept on purpose: it restores in
    // microtasks, so the stored list paints on the first render. The async
    // persister would restore a tick later.
    const persister = createSyncStoragePersister({
      storage: {
        getItem: (key) => storage.getItem(key),
        setItem: (key, value) => {
          if (!stopped) storage.setItem(key, value)
        },
        removeItem: (key) => storage.removeItem(key),
      },
      key: PERSIST_PREFIX + uid,
    })
    await persistQueryClientRestore({
      queryClient: client,
      persister,
      maxAge: PERSIST_MAX_AGE,
      buster: PERSIST_BUSTER,
    })
    const unsubscribe = persistQueryClientSubscribe({
      queryClient: client,
      persister,
      buster: PERSIST_BUSTER,
      // No mutations: by default a paused one (a chat message sent offline) is
      // stored with its variables.
      dehydrateOptions: {
        shouldDehydrateQuery: shouldPersistQuery,
        shouldDehydrateMutation: () => false,
      },
    })
    const stop = () => {
      stopped = true
      unsubscribe()
      if (activeStop === stop) activeStop = null
    }
    activeStop = stop
    return stop
  } catch (error) {
    console.warn('Could not keep the dashboard list on this device', error)
    return () => {}
  }
}

// Removes every user's stored copy, for sign-out. Stops the active writing
// first: the not-approved page signs out without clearing the query cache, and
// a cache change before Firebase reports no user would write the list back.
export function clearPersistedQueries(): void {
  activeStop?.()
  try {
    const keys: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)
      if (key?.startsWith(PERSIST_PREFIX)) keys.push(key)
    }
    // Collect first: removing while indexing would skip keys.
    keys.forEach((key) => window.localStorage.removeItem(key))
  } catch (error) {
    console.warn('Could not clear the dashboard list from this device', error)
  }
}
