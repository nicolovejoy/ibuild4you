import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/firebase/api-fetch'
import { PERSIST_MAX_AGE } from '@/lib/query/persist'
import { useAuth } from './useAuth'

// Whether the signed-in user is approved. Cached in React Query (keyed by
// uid), so moving between pages does not ask the server again and hold the
// page behind it. A failed check reads as not approved, with no retry, as
// before.
export function useApproval() {
  const { user, loading: authLoading } = useAuth()

  const query = useQuery({
    queryKey: ['approval', user?.uid ?? null],
    queryFn: async () => {
      try {
        const res = await apiFetch('/api/approved-emails')
        if (!res.ok) return false
        const data = await res.json()
        return data.approved === true
      } catch {
        return false
      }
    },
    enabled: !authLoading && !!user,
    staleTime: 5 * 60 * 1000,
    gcTime: PERSIST_MAX_AGE, // stored on the device; see lib/query/persist.ts
    retry: false,
  })

  // Signed out: nothing to check, and the pages redirect on !user.
  if (!authLoading && !user) return { approved: null, loading: false }
  return { approved: query.data ?? null, loading: authLoading || query.isPending }
}
