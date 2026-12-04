import type { RoundDraft } from './types'

export const DRAFT_EXPIRY_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000

// Whether a pending draft still fits the brief it was made for. Expiry is
// checked first, so an old draft is `expired` even when it is also stale.
// A new build report does not make a draft stale; only the brief, its unfolded
// notes and the paste time do.
export function draftFreshness(
  draft: Pick<RoundDraft, 'stamp' | 'basis' | 'created_at'>,
  live: { briefVersion: number; unfoldedNoteIds: string[]; payloadPastedAt: string | null },
  now: Date
): 'fresh' | 'stale' | 'expired' {
  const age = now.getTime() - new Date(draft.created_at).getTime()
  if (age >= DRAFT_EXPIRY_DAYS * DAY_MS) return 'expired'

  if (live.briefVersion > draft.stamp.brief_version) return 'stale'

  // A stamped note that has since been folded is gone from `live` and is fine;
  // a note the draft never saw is not.
  const stamped = new Set(draft.stamp.note_ids)
  if (live.unfoldedNoteIds.some((id) => !stamped.has(id))) return 'stale'

  if (live.payloadPastedAt !== draft.basis.payload_pasted_at) return 'stale'

  return 'fresh'
}
