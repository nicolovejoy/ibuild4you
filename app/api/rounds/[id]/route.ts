import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  requireRole,
} from '@/lib/api/firebase-server-helpers'

// GET /api/rounds/[id] — one round draft and its project's name, for an owner
// of its brief. The role is read for the draft's own project, never for one
// the caller names.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const { id } = await params
  const db = getAdminDb()
  const snap = await db.collection('round_drafts').doc(id).get()
  if (!snap.exists) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  const data = snap.data() as { project_id: string }

  const role = await getProjectRole(db, data.project_id, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(role, 'owner')
  if (roleCheck) return roleCheck

  // What the approval page needs to name the brief and link to it. Read after
  // the role check, so a caller who is not an owner gets none of it.
  const projectSnap = await db.collection('projects').doc(data.project_id).get()
  const project = projectSnap.data() ?? {}

  return NextResponse.json({
    draft: { id: snap.id, ...data },
    project: {
      slug: (project.slug as string | undefined) ?? null,
      title: (project.title as string | undefined) ?? null,
      requester_first_name: (project.requester_first_name as string | undefined) ?? null,
    },
  })
}
