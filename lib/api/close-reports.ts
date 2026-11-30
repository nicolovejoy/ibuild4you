// Closes Loop reports the maker decided on in a conversation. Called by the
// note writer after it saves a note. Code, not the model, holds the ids; this
// only acts on rows that are still open when it looks.

import { isHiddenFeedback, normalizeFeedbackStatus } from '@/lib/feedback/status'
import type { BriefNoteReportDecided } from '@/lib/types'

const pacificDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' })

export async function closeDecidedReports(
  db: FirebaseFirestore.Firestore,
  decided: BriefNoteReportDecided[],
  ctx: { briefId: string; noteId: string | null; now: Date }
): Promise<{ closed: number; skipped: number }> {
  const line = (decision: string) =>
    `Closed from the conversation of ${pacificDay.format(ctx.now)}: ${decision}`
  let closed = 0
  let skipped = 0

  for (const { feedback_id, decision } of decided) {
    const ref = db.collection('feedback').doc(feedback_id)
    // One transaction per report: the builder may close or archive the row
    // between the note writer's read and now, and then it stays as they set it.
    const didClose = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref)
      if (!snap.exists) return false
      const row = snap.data() ?? {}
      if (isHiddenFeedback(row) || normalizeFeedbackStatus(row.status) !== 'open') return false
      const existing = typeof row.internal_notes === 'string' ? row.internal_notes : ''
      tx.update(ref, {
        status: 'closed',
        updated_at: ctx.now.toISOString(),
        internal_notes: existing ? `${existing}\n${line(decision)}` : line(decision),
        closed_by: { kind: 'note', brief_id: ctx.briefId, note_id: ctx.noteId },
      })
      return true
    })
    if (didClose) closed++
    else skipped++
  }
  return { closed, skipped }
}
