import { NextResponse } from 'next/server'
import { getAuthenticatedUser, getAdminDb, getProjectRole, requireRole } from '@/lib/api/firebase-server-helpers'
import { applyBriefPaste } from '@/lib/brief/apply-paste'
import { getLatestBriefDoc } from '@/lib/api/latest-brief'

// GET /api/briefs?project_id=xxx — get the latest brief for a project
export async function GET(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const { searchParams } = new URL(request.url)
  const projectId = searchParams.get('project_id')

  if (!projectId) {
    return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
  }

  const db = getAdminDb()

  const role = await getProjectRole(db, projectId, auth.uid, auth.email, auth.systemRoles, auth)
  if (!role) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const doc = await getLatestBriefDoc(db, projectId)
  if (!doc) {
    return NextResponse.json(null)
  }

  return NextResponse.json({ id: doc.id, ...doc.data() })
}

// PUT /api/briefs — upsert a brief from pasted JSON (builder+)
export async function PUT(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const body = await request.json()
  const { project_id, content, patch, source, prep_stamp, force } = body

  if (!project_id) {
    return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
  }

  const db = getAdminDb()

  const role = await getProjectRole(db, project_id, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(role, 'builder')
  if (roleCheck) return roleCheck

  const result = await applyBriefPaste(db, project_id, { content, patch, source, prep_stamp, force })
  return NextResponse.json(result.body, result.ok ? undefined : { status: result.status })
}
