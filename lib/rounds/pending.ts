// The ways a pending round draft ends without being approved: the owner
// dismisses it, a paste by hand supersedes it, or it no longer fits (stale,
// expired, or an approve that died on it). Each takes the draft out of
// `pending` and clears the project's pointer in the same transaction, and
// clears it only while it still names this draft, so a newer draft's pointer
// is never wiped.
// Spec: docs/superpowers/specs/2026-12-03-round-draft-approve-design.md, section 6.
import type { Firestore } from 'firebase-admin/firestore'
import type { RoundDraft } from './types'
import { pendingFit, type PendingFit } from './freshness'
import { failedInputKey } from './budget'

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...fields }))

// A paste by hand wins: the project's pending draft, if it is still pending,
// becomes `superseded` and the pointer is cleared, in one transaction.
// Returns the draft's id, or null when there was none. Never throws: the paste
// has already been saved, and a failure here must not turn it into an error.
// A draft being applied is left alone; its approve closes it.
export async function supersedePendingDraft(
  db: Firestore,
  projectId: string
): Promise<string | null> {
  try {
    const projectRef = db.collection('projects').doc(projectId)
    return await db.runTransaction(async (tx) => {
      const projectSnap = await tx.get(projectRef)
      const draftId = projectSnap.exists
        ? (projectSnap.data()?.round_draft_pending_id as string | null | undefined)
        : null
      if (!draftId) return null

      const draftRef = db.collection('round_drafts').doc(draftId)
      const draftSnap = await tx.get(draftRef)
      if (!draftSnap.exists || (draftSnap.data() as RoundDraft).state !== 'pending') return null

      tx.update(draftRef, { state: 'superseded' })
      tx.update(projectRef, { round_draft_pending_id: null })
      return draftId
    })
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'round_draft_supersede_failed',
        project_id: projectId,
        error: err instanceof Error ? err.message : String(err),
      })
    )
    return null
  }
}

// The owner turns a pending draft down: pending becomes dismissed and the
// pointer is cleared. Any other state answers 409 not_pending with that state.
// The project also keeps the key of what the draft read
// (`round_draft_dismissed_key`), so the daily check does not draft the same
// round again the next morning; it drafts again once the input changes.
export async function dismissRound(
  db: Firestore,
  draftId: string
): Promise<{ status: 200 | 404 | 409; body: Record<string, unknown> }> {
  const draftRef = db.collection('round_drafts').doc(draftId)
  const answer = await db.runTransaction(async (tx) => {
    const snap = await tx.get(draftRef)
    if (!snap.exists) return { status: 404 as const, body: { error: 'Not found' } }
    const draft = snap.data() as RoundDraft
    if (draft.state !== 'pending') {
      return { status: 409 as const, body: { error: 'not_pending', state: draft.state } }
    }

    const projectRef = db.collection('projects').doc(draft.project_id)
    const projectSnap = await tx.get(projectRef)
    tx.update(draftRef, { state: 'dismissed' })
    if (projectSnap.exists) {
      const projectPatch: Record<string, unknown> = {}
      if (projectSnap.data()?.round_draft_pending_id === draftId) {
        projectPatch.round_draft_pending_id = null
      }
      // The same key cronDecision builds from the live state.
      if (draft.stamp && draft.basis) {
        projectPatch.round_draft_dismissed_key = failedInputKey({
          briefVersion: draft.stamp.brief_version,
          noteIds: draft.stamp.note_ids,
          reportIds: draft.stamp.report_ids,
          makerAnsweredAt: draft.basis.maker_answered_at,
          payloadPastedAt: draft.basis.payload_pasted_at,
        })
      }
      if (Object.keys(projectPatch).length > 0) tx.update(projectRef, projectPatch)
    }
    return {
      status: 200 as const,
      body: { draft_id: draftId, state: 'dismissed' },
      projectId: draft.project_id,
    }
  })

  // Logged here, not in the transaction body: a retried transaction would log twice.
  if ('projectId' in answer) {
    log('round_draft_dismissed', { project_id: answer.projectId, draft_id: draftId })
    return { status: answer.status, body: answer.body }
  }
  return answer
}

// What the project's pending draft is now. A pending draft that is stale or
// expired is closed (that state, pointer cleared) in one transaction, and an
// `applying` draft past its claim is closed as interrupted, as draftRound does.
// 'applying' means an approve still holds its claim. Never throws for a
// missing project or draft: both read as 'none'.
export async function closeUnfitPending(
  db: Firestore,
  projectId: string,
  live: { briefVersion: number; unfoldedNoteIds: string[]; payloadPastedAt: string | null },
  now: Date
): Promise<PendingFit> {
  const projectRef = db.collection('projects').doc(projectId)
  const { outcome, draftId } = await db.runTransaction(async (tx) => {
    const projectSnap = await tx.get(projectRef)
    const pendingId = projectSnap.exists
      ? (projectSnap.data()?.round_draft_pending_id as string | null | undefined)
      : null
    if (!pendingId) return { outcome: 'none' as const, draftId: null }

    const draftRef = db.collection('round_drafts').doc(pendingId)
    const draftSnap = await tx.get(draftRef)
    const draft = draftSnap.exists ? (draftSnap.data() as RoundDraft) : null
    const fit = pendingFit(draft, live, now)
    if (fit.outcome === 'fresh' || fit.outcome === 'applying') {
      return { outcome: fit.outcome, draftId: pendingId }
    }

    // Stale, expired, interrupted, or a pointer to a draft that is gone.
    if (fit.close) tx.update(draftRef, fit.close)
    tx.update(projectRef, { round_draft_pending_id: null })
    return { outcome: fit.outcome, draftId: pendingId }
  })

  // Logged here, not in the transaction body: a retried transaction would log twice.
  if (outcome === 'interrupted') {
    log('round_approve_failed', { project_id: projectId, draft_id: draftId, code: 'interrupted' })
  }
  return outcome
}
