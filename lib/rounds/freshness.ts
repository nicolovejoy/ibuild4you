import type { RoundDraft } from './types'
import { claimExpired, interruptedClose } from './claim'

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

export type PendingFit = 'none' | 'fresh' | 'applying' | 'stale' | 'expired' | 'interrupted'

// The close rule for the draft a project's pointer names, shared by draftRound
// and closeUnfitPending. `close` is the update that ends the draft, or null
// when the draft is left alone (fresh, applying) or does not exist (none).
// Every outcome but fresh and applying means the caller clears the pointer.
// An `applying` draft is never checked for freshness: its approve's own paste
// moves the brief, so it would wrongly read stale. Past its claim's time the
// approve is dead and the draft is closed as interrupted, never as stale.
// Here `state` is read only for `applying`, as draftRound has always done.
export function pendingFit(
  draft: RoundDraft | null,
  live: { briefVersion: number; unfoldedNoteIds: string[]; payloadPastedAt: string | null },
  now: Date
): { outcome: PendingFit; close: Record<string, unknown> | null } {
  if (!draft) return { outcome: 'none', close: null }
  if (draft.state === 'applying') {
    if (!claimExpired(draft, now)) return { outcome: 'applying', close: null }
    return { outcome: 'interrupted', close: interruptedClose() }
  }
  const freshness = draftFreshness(draft, live, now)
  if (freshness === 'fresh') return { outcome: 'fresh', close: null }
  return { outcome: freshness, close: { state: freshness } }
}
