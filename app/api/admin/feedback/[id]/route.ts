import { NextResponse } from 'next/server'
import { getAuthenticatedUser, getAdminDb, hasSystemRole } from '@/lib/api/firebase-server-helpers'
import { requireFeedbackAccess } from '@/lib/api/feedback-access'
import { isFeedbackStatus, normalizeFeedbackStatus } from '@/lib/feedback/status'

// PATCH /api/admin/feedback/[id] — admins and collaborators+ on the row's app: update status / internal_notes /
// github_issue_url / archived. Never emails the submitter (#281): Loop promises the sender nothing.
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error
  const { id } = await params
  if (!id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 })
  }

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const db = getAdminDb()
  const ref = db.collection('feedback').doc(id)
  const snap = await ref.get()
  if (!snap.exists) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const existing = snap.data()!
  const denied = await requireFeedbackAccess(auth, existing.project_id as string)
  if (denied) return denied

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }

  if ('status' in body) {
    const s = body.status
    if (!isFeedbackStatus(s)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
    }
    patch.status = s
  }
  if ('internal_notes' in body) {
    const n = body.internal_notes
    if (n !== null && typeof n !== 'string') {
      return NextResponse.json({ error: 'internal_notes must be string or null' }, { status: 400 })
    }
    patch.internal_notes = n
  }
  if ('github_issue_url' in body) {
    const u = body.github_issue_url
    if (u !== null && typeof u !== 'string') {
      return NextResponse.json({ error: 'github_issue_url must be string or null' }, { status: 400 })
    }
    // The inbox renders this as a link, so only a real GitHub URL is accepted.
    if (u !== null && !/^https:\/\/github\.com\//.test(u)) {
      return NextResponse.json(
        { error: 'github_issue_url must be a https://github.com/ URL' },
        { status: 400 }
      )
    }
    patch.github_issue_url = u
  }

  if ('archived' in body) {
    if (typeof body.archived !== 'boolean') {
      return NextResponse.json({ error: 'archived must be boolean' }, { status: 400 })
    }
    patch.archived_at = body.archived ? new Date().toISOString() : null
  }

  // A row still stored as spam (the #281 backfill has not reached it) is hidden
  // by its stored value. Any save must write the two-state value, or the row
  // would reappear half-changed, and a save that does not mention archived
  // archives it, as the backfill would, unless the save reopens it. An explicit
  // archived value wins.
  if (existing.status === 'spam') {
    if (!('status' in patch)) patch.status = 'closed'
    if (!('archived' in body) && !existing.archived_at && patch.status !== 'open') {
      patch.archived_at = new Date().toISOString()
    }
  }

  await ref.update(patch)

  return NextResponse.json({
    id,
    ...existing,
    ...patch,
    status: normalizeFeedbackStatus(patch.status ?? existing.status),
  })
}

// DELETE /api/admin/feedback/[id] — system admins only (not app owners or
// collaborators): permanently removes the row and its replies.
// A linked GitHub issue is deliberately left alone; this never touches GitHub.
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error
  if (!hasSystemRole(auth, 'admin')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const { id } = await params
  if (!id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 })
  }

  const ref = getAdminDb().collection('feedback').doc(id)
  const snap = await ref.get()
  if (!snap.exists) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Firestore does not cascade: delete the replies subcollection first.
  const replies = await ref.collection('replies').get()
  await Promise.all(replies.docs.map((d) => d.ref.delete()))
  await ref.delete()

  return NextResponse.json({ id, deleted: true })
}
