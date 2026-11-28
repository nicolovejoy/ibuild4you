// Loop states (#281). A feedback item is `open` (still needs attention) or
// `closed` (dealt with: fixed, passed on, or not worth doing). Rows written
// before #281 carry one of six older values (new, acknowledged, in_progress,
// done, wontfix, spam). Every place that reads a stored status for output or a
// decision goes through normalizeFeedbackStatus, so no endpoint returns an old
// value, before or after scripts/backfill-feedback-status.ts rewrites them.

import type { FeedbackStatus } from '@/lib/types'

export const FEEDBACK_STATUSES: readonly FeedbackStatus[] = ['open', 'closed']

// Old values that mean the item was dealt with. Spam is also archived by the
// backfill; until then isHiddenFeedback keeps it out of sight.
const LEGACY_CLOSED = new Set(['done', 'wontfix', 'spam'])

export function isFeedbackStatus(value: unknown): value is FeedbackStatus {
  return value === 'open' || value === 'closed'
}

// Any stored value to one of the two states. Missing or unknown values are open:
// an item whose state cannot be read still needs a look.
export function normalizeFeedbackStatus(value: unknown): FeedbackStatus {
  if (value === 'closed') return 'closed'
  if (typeof value === 'string' && LEGACY_CLOSED.has(value)) return 'closed'
  return 'open'
}

// Hidden from the inbox's default list, the read endpoint and Sam's prompt:
// archived rows, and rows still stored as spam that the backfill has not
// archived yet.
export function isHiddenFeedback(row: { status?: unknown; archived_at?: unknown }): boolean {
  return Boolean(row.archived_at) || row.status === 'spam'
}

// The write that brings one stored row to the two states, or null when it is
// already there. Spam is closed and archived; an existing archive time is kept.
export function statusBackfillPatch(
  row: { status?: unknown; archived_at?: unknown },
  nowIso: string
): { status: FeedbackStatus; archived_at?: string } | null {
  const status = normalizeFeedbackStatus(row.status)
  const archive = row.status === 'spam' && !row.archived_at
  if (row.status === status && !archive) return null
  return archive ? { status, archived_at: nowIso } : { status }
}
