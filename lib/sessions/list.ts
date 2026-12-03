import type { Firestore } from 'firebase-admin/firestore'
import { excludeArchived } from './active'

// The conversations of a project that the Brief tab lists, newest first, with
// admin-archived ones (#105) left out so they do not render as empty entries or
// count toward session totals. GET /api/sessions and the server-side prep both
// read the list from here, so the "Sessions so far" count is one rule.
export async function listVisibleSessions(db: Firestore, projectId: string) {
  const snapshot = await db
    .collection('sessions')
    .where('project_id', '==', projectId)
    .orderBy('created_at', 'desc')
    .get()
  return excludeArchived(
    snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as { id: string; status?: string })
  )
}
