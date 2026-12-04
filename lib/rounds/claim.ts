// The approve claim on a round draft, shared by approve.ts (which takes it)
// and draft.ts (which must not draft over a running approve). Its own file so
// neither of the two imports the other.
import type { RoundDraft } from './types'

// How long a claim holds. A second call inside it answers `in_progress`; a
// claim older than this belongs to an approve that died midway.
export const APPROVE_CLAIM_MS = 120 * 1000

// True when an `applying` draft's claim is past its time: the approve that
// took it is dead.
export function claimExpired(draft: Pick<RoundDraft, 'applying_at'>, now: Date): boolean {
  const claimedAt = draft.applying_at ? new Date(draft.applying_at).getTime() : 0
  return now.getTime() - claimedAt >= APPROVE_CLAIM_MS
}

// The draft update that closes a dead claim. It may have saved the brief
// already, so it is never run again: running it twice could patch the brief
// twice. The caller clears the project's pointer in the same write and logs
// `round_approve_failed` with code `interrupted` outside its transaction.
export function interruptedClose() {
  return {
    state: 'apply_failed' as const,
    apply_error: {
      code: 'interrupted',
      message: 'An earlier approve stopped before it finished. Check the brief by hand.',
    },
  }
}
