// The two ways a pending round draft ends without being approved: the owner
// dismisses it, or a paste by hand supersedes it. Each takes the draft out of
// `pending` and clears the project's pointer in the same transaction, and
// clears it only while it still names this draft, so a newer draft's pointer
// is never wiped.
// Spec: docs/superpowers/specs/2026-12-03-round-draft-approve-design.md, section 6.
import type { Firestore } from 'firebase-admin/firestore'
import type { RoundDraft } from './types'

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
    if (projectSnap.exists && projectSnap.data()?.round_draft_pending_id === draftId) {
      tx.update(projectRef, { round_draft_pending_id: null })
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
