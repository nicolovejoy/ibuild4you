// What a drafted round takes out of the brief unanswered. Free of server-only
// imports: the /rounds/[id] page uses it.
import type { AskedFor } from './types'

// The two lists a draft takes out of the brief unanswered. A missing list or a
// null asked_for reads as empty.
// A draft stored before risks_dropped existed has no risks_dropped key and
// holds every departed risk in risks_settled, whether or not a note settled
// it. Its risks_settled is read as dropped, so no such risk shows as settled.
// Once the key is there, even as an empty list, risks_settled is not touched.
export function roundDrops(askedFor: Partial<AskedFor> | null | undefined): {
  risks: string[]
  queued: string[]
} {
  if (!askedFor) return { risks: [], queued: [] }
  const risks =
    'risks_dropped' in askedFor ? (askedFor.risks_dropped ?? []) : (askedFor.risks_settled ?? [])
  return { risks, queued: askedFor.queued_dropped ?? [] }
}
