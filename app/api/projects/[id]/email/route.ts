import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  requireRole,
} from '@/lib/api/firebase-server-helpers'
import { normalizeEmail } from '@/lib/email/normalize'
import { emailMakers, type EmailKind } from '@/lib/email/email-makers'

const KINDS = ['invite', 'nudge', 'reminder'] as const

// POST /api/projects/[id]/email — builder+ emails the maker(s) directly via
// Resend (invite / new-conversation nudge / reminder). To: maker, BCC +
// Reply-To: the builder, so a maker who replies reaches a human. Bodies/
// subjects come from lib/email/outbound-copy in the brief's language, so the
// email matches what the builder sees in the UI and a French maker reads
// French. Invite fans out to every active maker on the brief (#115), one email
// per person (each carries its own fresh password-setup link); nudge is ONE
// email addressed to all active makers; reminder stays a single send to the
// requester (the cron path owns multi-recipient reminders if we ever want them).
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const { id: projectId } = await params
  if (!projectId) {
    return NextResponse.json({ error: 'project id is required' }, { status: 400 })
  }

  const body = await request.json().catch(() => ({}))
  const kind = body.kind as EmailKind
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : undefined
  // Optional single-recipient filter — the ShareModal's "Send to X" invite
  // targets one person; without it, invite/nudge go to every active maker.
  const onlyTo = typeof body.to === 'string' && body.to.trim() ? normalizeEmail(body.to) : null
  if (!KINDS.includes(kind)) {
    return NextResponse.json({ error: 'invalid kind' }, { status: 400 })
  }

  const db = getAdminDb()
  const callerRole = await getProjectRole(db, projectId, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(callerRole, 'builder')
  if (roleCheck) return roleCheck

  const result = await emailMakers(db, projectId, kind, { note, onlyTo, sender: auth.email })
  return NextResponse.json(result.body, result.ok ? undefined : { status: result.status })
}
