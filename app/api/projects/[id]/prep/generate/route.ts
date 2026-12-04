import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  requireRole,
} from '@/lib/api/firebase-server-helpers'
import { refreshPrepNudge } from '@/lib/agent/prep-refresh'

// POST /api/projects/[id]/prep/generate — builder+. Eager "prep" call that drafts
// the maker nudge body + a one-line builder focus summary for the dispatch card.
// Idempotent: if the config fingerprint matches the last generation, returns the
// stored result without paying for another Sonnet call (cost guard). On model
// failure it silently falls back to the static template — never a hard error.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const { id: projectId } = await params
  if (!projectId) {
    return NextResponse.json({ error: 'project id is required' }, { status: 400 })
  }

  const body = await request.json().catch(() => ({}))
  const force = body?.force === true

  const db = getAdminDb()
  const role = await getProjectRole(db, projectId, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(role, 'builder')
  if (roleCheck) return roleCheck

  const result = await refreshPrepNudge(db, projectId, { force })
  return NextResponse.json(result.body, { status: result.status })
}
