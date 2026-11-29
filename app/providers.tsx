'use client'

import { useState, useEffect } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { queryClient } from '@/lib/query/query-client'
import { LocaleProvider } from '@/components/locale-provider'
import { auth } from '@/lib/firebase/client'
import { startQueryPersistence } from '@/lib/query/persist'

// Keeps the dashboard list on the device for whoever is signed in. When the
// user changes, the previous user's writing stops before the next one starts;
// on sign-out it only stops (the sign-out paths clear the stored copy).
function useQueryPersistence(client: QueryClient) {
  useEffect(() => {
    let currentUid: string | null = null
    let stop: (() => void) | null = null
    const unsubscribe = auth.onAuthStateChanged((user) => {
      const uid = user?.uid ?? null
      if (uid === currentUid) return
      currentUid = uid
      stop?.()
      stop = null
      if (!uid) return
      startQueryPersistence(client, uid).then((stopThis) => {
        // The start is async: if the user changed (or the provider unmounted)
        // before it finished, this one is already stale. Stop it at once.
        if (currentUid === uid) stop = stopThis
        else stopThis()
      })
    })
    return () => {
      unsubscribe()
      currentUid = null
      stop?.()
      stop = null
    }
  }, [client])
}

export function Providers({ children }: { children: React.ReactNode }) {
  // Called before the mounted check below: hooks cannot be skipped. It only
  // acts inside an effect, so nothing runs during server rendering.
  useQueryPersistence(queryClient)
  const [isClient, setIsClient] = useState(false)
  useEffect(() => {
    setIsClient(true)
  }, [])

  if (!isClient) return null

  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider>{children}</LocaleProvider>
      {process.env.NODE_ENV === 'development' && <ReactQueryDevtools initialIsOpen={false} />}
    </QueryClientProvider>
  )
}
