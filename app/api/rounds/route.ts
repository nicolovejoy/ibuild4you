import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  requireRole,
} from '@/lib/api/firebase-server-helpers'
import { newCuratorClient } from '@/lib/rounds/curator'
import { draftRound } from '@/lib/rounds/draft'

// One draft is a single Opus call, which can run for minutes.
export const maxDuration = 300

// POST /api/rounds { project_id } — the owner presses "Draft the round now".
// A press is bounded by the daily call cap only; draftRound answers 409 while
// another draft is being made and 429 past the cap.
export async function POST(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const body = await request.json().catch(() => ({}))
  const projectId = typeof body?.project_id === 'string' ? body.project_id.trim() : ''
  if (!projectId) {
    return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
  }

  const db = getAdminDb()
  const role = await getProjectRole(db, projectId, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(role, 'owner')
  if (roleCheck) return roleCheck

  try {
    const result = await draftRound(db, projectId, {
      trigger: 'manual',
      now: new Date(),
      client: newCuratorClient(),
    })
    return NextResponse.json(result.body, { status: result.status })
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'round_draft_route_failed',
        project_id: projectId,
        error: err instanceof Error ? err.message : String(err),
      })
    )
    return NextResponse.json({ error: 'Internal error' }, { status: 500 })
  }
}
