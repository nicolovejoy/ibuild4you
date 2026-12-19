// What a drafted round takes out of the brief unanswered. Free of server-only
// imports: the /rounds/[id] page uses it.
import type { AskedFor } from './types'

// The two lists a draft takes out of the brief unanswered, and a third that is
// not something approving takes out but something it leaves out: the open
// risks a folded note added that the brief to be saved does not hold
// (`missing`). A missing list or a null asked_for reads as empty; a draft
// without the note_risks_missing key has no such risks.
// A draft stored before risks_dropped existed has no risks_dropped key and
// holds every departed risk in risks_settled, whether or not a note settled
// it. Its risks_settled is read as dropped, so no such risk shows as settled.
// Once the key is there, even as an empty list, risks_settled is not touched.
export function roundDrops(askedFor: Partial<AskedFor> | null | undefined): {
  risks: string[]
  queued: string[]
  missing: string[]
} {
  if (!askedFor) return { risks: [], queued: [], missing: [] }
  const risks =
    'risks_dropped' in askedFor ? (askedFor.risks_dropped ?? []) : (askedFor.risks_settled ?? [])
  return {
    risks,
    queued: askedFor.queued_dropped ?? [],
    missing: askedFor.note_risks_missing ?? [],
  }
}
