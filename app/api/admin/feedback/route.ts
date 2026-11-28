import { NextResponse } from 'next/server'
import { getAuthenticatedUser, getAdminDb, hasSystemRole } from '@/lib/api/firebase-server-helpers'
import { findAppBySlug } from '@/lib/api/apps'
import { requireFeedbackAccess } from '@/lib/api/feedback-access'
import { isFeedbackStatus, isHiddenFeedback, normalizeFeedbackStatus } from '@/lib/feedback/status'
import type { FeedbackType } from '@/lib/types'

const ALLOWED_TYPES: FeedbackType[] = ['bug', 'idea', 'other']

// GET /api/admin/feedback — list feedback submissions, newest first.
// Filters (all optional, all AND-ed): ?projectId=...&status=open|closed&type=...
// Only project_id goes to Firestore (the existing project_id + created_at
// index); status, type, archived and legacy spam are filtered in memory, since
// the result set is small (admin UI, not user-facing).
export async function GET(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error
  const { searchParams } = new URL(request.url)
  const projectId = searchParams.get('projectId')?.trim() || null
  const status = searchParams.get('status')?.trim() || null
  const type = searchParams.get('type')?.trim() || null
  // Archived rows are hidden unless the caller opts in (#232).
  const includeArchived = searchParams.get('include_archived') === '1'

  // Admins see everything. Anyone else must name an app and hold collaborator+
  // on it in Garm.
  if (!hasSystemRole(auth, 'admin')) {
    if (!projectId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const denied = await requireFeedbackAccess(auth, projectId)
    if (denied) return denied
  }

  if (status && !isFeedbackStatus(status)) {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
  }
  if (type && !ALLOWED_TYPES.includes(type as FeedbackType)) {
    return NextResponse.json({ error: 'Invalid type' }, { status: 400 })
  }

  const db = getAdminDb()
  // A filter by app also matches rows stored under the app's legacy slugs
  // (pre-migration rows keep their old project_id). A projectId that matches no
  // app falls back to exact match so old free-text links keep working (admins
  // only: non-admins were already denied above).
  let ids: string[] = []
  if (projectId) {
    const app = await findAppBySlug(db, projectId)
    ids = app ? [app.slug, ...(app.legacy_slugs ?? [])] : [projectId]
  }

  const runQuery = (id: string | null) => {
    let query: FirebaseFirestore.Query = db.collection('feedback')
    if (id) query = query.where('project_id', '==', id)
    return query.orderBy('created_at', 'desc').get()
  }

  // One == query per id (the existing project_id+created_at index serves each;
  // no new composite index), merged newest first in memory. ids is a handful.
  const snaps = await Promise.all((ids.length ? ids : [null]).map(runQuery))
  let rows: Array<Record<string, unknown>> = snaps.flatMap((snap) =>
    snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }))
  )
  if (snaps.length > 1) {
    rows.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
  }
  if (type) {
    rows = rows.filter((r) => r.type === type)
  }
  // Archived rows (#232), and rows still stored as spam before the #281
  // backfill archives them, are hidden unless the caller opts in. In memory,
  // like the type filter: no extra index.
  if (!includeArchived) {
    rows = rows.filter((r) => !isHiddenFeedback(r))
  }

  // Rows stored before #281 carry an older value: map every row, then filter
  // on the mapped value, so ?status= gives the same answer before and after the
  // backfill. In memory: the default view already reads every row.
  rows = rows.map((r) => ({ ...r, status: normalizeFeedbackStatus(r.status) }))
  if (status) {
    rows = rows.filter((r) => r.status === status)
  }

  return NextResponse.json(rows)
}
