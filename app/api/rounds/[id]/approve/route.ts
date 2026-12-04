import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  requireRole,
} from '@/lib/api/firebase-server-helpers'
import { approveRound } from '@/lib/rounds/approve'

// An approve runs the whole round (brief paste, config, conversation, email),
// which can take a while. Kept below the 120 second claim window in approve.ts:
// a call the platform cuts off has lost its claim before another may take it.
export const maxDuration = 100

// POST /api/rounds/[id]/approve — an owner approves a pending draft. The role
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
    const result = await approveRound(db, id, { now: new Date(), approverEmail: auth.email })
    return NextResponse.json(result.body, { status: result.status })
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'round_approve_failed',
        project_id: projectId,
        draft_id: id,
        code: 'route_threw',
        message: err instanceof Error ? err.message : String(err),
      })
    )
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
