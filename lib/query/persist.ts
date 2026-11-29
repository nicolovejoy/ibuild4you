import type { Query, QueryClient } from '@tanstack/react-query'
import { persistQueryClientRestore, persistQueryClientSubscribe } from '@tanstack/react-query-persist-client'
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

// Restores the stored copy for this user into the client, then starts writing
// changes back. Returns the function that stops the writing. Hydrate keeps
// whatever the client already holds if it is newer than the stored copy.
// A storage problem (private mode, quota, unreadable text) is logged and
// answered with a no-op: the dashboard works without the stored copy.
export async function startQueryPersistence(client: QueryClient, uid: string): Promise<() => void> {
  try {
    const persister = createSyncStoragePersister({
      storage: window.localStorage,
      key: PERSIST_PREFIX + uid,
    })
    await persistQueryClientRestore({
      queryClient: client,
      persister,
      maxAge: PERSIST_MAX_AGE,
      buster: PERSIST_BUSTER,
    })
    return persistQueryClientSubscribe({
      queryClient: client,
      persister,
      buster: PERSIST_BUSTER,
      dehydrateOptions: { shouldDehydrateQuery: shouldPersistQuery },
    })
  } catch (error) {
    console.warn('Could not keep the dashboard list on this device', error)
    return () => {}
  }
}

// Removes every user's stored copy, for sign-out.
export function clearPersistedQueries(): void {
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
