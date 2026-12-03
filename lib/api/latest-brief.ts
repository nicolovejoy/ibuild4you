import type { Firestore } from 'firebase-admin/firestore'

// The latest stored brief document of a project (highest version), or null
// when it has none. The one place this "which brief is live" read lives for
// GET /api/briefs, GET /api/briefs/notes and the server-side prep.
export async function getLatestBriefDoc(db: Firestore, projectId: string) {
  const snap = await db
    .collection('briefs')
    .where('project_id', '==', projectId)
    .orderBy('version', 'desc')
    .limit(1)
    .get()
  return snap.empty ? null : snap.docs[0]
}
