// #72 slice A — fetch the Loop feedback for a brief and shape it for the
// agent system prompt. Thin Firestore layer over the pure summarizer in
// lib/agent/prototype-feedback.ts; shared by /api/chat and /api/chat/kickoff.
//
// Feedback rows are keyed by the linked app's canonical slug (or one of its
// legacy slugs); a brief with no app falls back to its own slug. See
// feedbackIdsForBrief. The (project_id ASC, created_at DESC) composite index
// already exists in firestore.indexes.json.

import { summarizePrototypeFeedback, type PrototypeFeedback } from '@/lib/agent/prototype-feedback'
import { feedbackIdsForBrief } from '@/lib/api/apps'
import { isHiddenFeedback } from '@/lib/feedback/status'

// The newest rows read per slug. Sam is given every open report among them
// that fits the prompt's size limit, and a count of the closed ones.
export const FEEDBACK_FETCH_LIMIT = 200

const NONE: PrototypeFeedback = { items: [], closedCount: 0, notShownCount: 0 }

export async function fetchPrototypeFeedback(
  db: FirebaseFirestore.Firestore,
  briefDocId: string,
  slug: string | undefined | null,
  nowMs: number,
  limit: number = FEEDBACK_FETCH_LIMIT,
): Promise<PrototypeFeedback> {
  if (!slug) return NONE
  const ids = await feedbackIdsForBrief(db, briefDocId, slug)
  const snaps = await Promise.all(
    ids.map((id) =>
      db
        .collection('feedback')
        .where('project_id', '==', id)
        .orderBy('created_at', 'desc')
        .limit(limit)
        .get(),
    ),
  )
  // Merge, dedupe by doc id, newest first.
  const byId = new Map<string, Record<string, unknown>>()
  for (const snap of snaps) {
    for (const d of snap.docs) byId.set(d.id, { ...(d.data() as Record<string, unknown>), id: d.id })
  }
  // Archived rows (#232), and rows still stored as spam before the #281
  // backfill archives them, are dropped in memory after the fetch: they are
  // rare, so reading them is cheaper than a new composite index. Open and
  // closed are told apart in memory too (summarizePrototypeFeedback).
  const rows = [...byId.values()]
    .filter((r) => !isHiddenFeedback(r))
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
  if (rows.length === 0) return NONE
  return summarizePrototypeFeedback(rows, nowMs)
}
