// What a drafted round takes out of the brief unanswered, and the cap the
// approval email puts on those lists. Free of server-only imports: the
// /rounds/[id] page uses it.
import type { AskedFor } from './types'

// Items per dropped list in the approval email. The Review page shows them all.
export const DROP_LIST_CAP = 10

// The first `cap` items, then `more(n)` as one last item when n = items.length - cap > 0.
export function capList(items: string[], cap: number, more: (n: number) => string): string[] {
  if (items.length <= cap) return items
  return [...items.slice(0, cap), more(items.length - cap)]
}

// The two lists a draft takes out of the brief unanswered. A missing list or a
// null asked_for reads as empty.
// A draft stored before risks_dropped existed has every departed risk in
// risks_settled; it is not reread here.
export function roundDrops(askedFor: Partial<AskedFor> | null | undefined): {
  risks: string[]
  queued: string[]
} {
  return {
    risks: askedFor?.risks_dropped ?? [],
    queued: askedFor?.queued_dropped ?? [],
  }
}
