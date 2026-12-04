import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  requireRole,
} from '@/lib/api/firebase-server-helpers'
import { dismissRound } from '@/lib/rounds/pending'

// POST /api/rounds/[id]/dismiss — an owner turns a pending draft down. The role
// is read for the draft's own project, never for one the caller names.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const { id } = await params
  const db = getAdminDb()
  const snap = await db.collection('round_drafts').doc(id).get()
  if (!snap.exists) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const projectId = (snap.data() as { project_id: string }).project_id

  const role = await getProjectRole(db, projectId, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(role, 'owner')
  if (roleCheck) return roleCheck

  try {
    const result = await dismissRound(db, id)
    return NextResponse.json(result.body, { status: result.status })
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'round_draft_dismiss_failed',
        project_id: projectId,
        draft_id: id,
        message: err instanceof Error ? err.message : String(err),
      })
    )
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
