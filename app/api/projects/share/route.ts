import { toLocale } from '@/lib/locale'
import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  requireRole,
} from '@/lib/api/firebase-server-helpers'
import { generateWelcomeMessage } from '@/lib/agent/welcome-message'
import { resolveBriefRole } from '@/lib/roles/brief-role'
import { copy } from '@/lib/copy'
import { normalizeEmail, isValidEmail } from '@/lib/email/normalize'
import { isSelfRow } from '@/lib/members/self'
import { findMemberRows } from '@/lib/members/find'
import { activeRowHoldingAddress } from '@/lib/members/sign-in-address'
import { welcomeToPost } from '@/lib/sessions/welcome'
import { isArchivedSession } from '@/lib/sessions/active'
import { briefModelSnapshot } from '@/lib/agent/model-choices'
import { ensureInviteResetLink } from '@/lib/auth/ensure-invite-account'
import { scheduleGarmGrantSync, syncGarmGrantForEmail } from '@/lib/garm-grants'

// POST /api/projects/share — share a project with a maker (builder+)
export async function POST(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const body = await request.json()
  const { project_id, email, role: memberRole, brief_role, first_name, last_name } = body

  if (!project_id || !email?.trim()) {
    return NextResponse.json(
      { error: 'project_id and email are required' },
      { status: 400 }
    )
  }
  if (!isValidEmail(email)) {
    return NextResponse.json({ error: 'That doesn\'t look like a valid email address' }, { status: 400 })
  }

  const db = getAdminDb()

  const callerRole = await getProjectRole(db, project_id, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(callerRole, 'builder')
  if (roleCheck) return roleCheck

  const normalizedEmail = normalizeEmail(email)

  // #245: inviting yourself used to rewrite your own membership row (an owner
  // demoted themselves this way). Refuse before any write.
  if (isSelfRow(normalizedEmail, auth.email)) {
    return NextResponse.json(
      { error: "You're already on this brief. You can't invite yourself." },
      { status: 400 }
    )
  }

  // Verify project exists
  const projectDoc = await db.collection('projects').doc(project_id).get()
  if (!projectDoc.exists) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  }

  const projectData = projectDoc.data()!
  const now = new Date().toISOString()

  // #295: an invite to someone who was removed from this brief used to update
  // the removed row and leave removed_at set: the email went out and the link
  // answered "not found". Restore is the way back in. Refuse before any write.
  const invited = await findMemberRows(db, project_id, 'email', normalizedEmail)
  // #306: signed in with your row's second address, the row's main address is
  // still yours. Same refusal as above, now that the row is loaded.
  if (
    invited.active &&
    isSelfRow(normalizedEmail, auth.email, invited.active.data().also_signs_in_as as string | undefined)
  ) {
    return NextResponse.json(
      { error: "You're already on this brief. You can't invite yourself." },
      { status: 400 }
    )
  }
  if (!invited.active && invited.removed) {
    return NextResponse.json(
      { error: 'This person was removed from the brief. Restore them under People instead of inviting them again.' },
      { status: 409 }
    )
  }

  // #306: an address that is an active row's second address is already on this
  // brief as that member. Inviting it would make a second row for one person.
  const heldAsAlias = await findMemberRows(db, project_id, 'also_signs_in_as', normalizedEmail)
  if (
    heldAsAlias.active &&
    normalizeEmail(heldAsAlias.active.data().also_signs_in_as as string | undefined) === normalizedEmail
  ) {
    return NextResponse.json(
      { error: `${normalizedEmail} already signs in as part of another member on this brief.` },
      { status: 409 }
    )
  }

  // Add email to approved_emails so they can sign in
  await db.collection('approved_emails').doc(normalizedEmail).set({
    email: normalizedEmail,
    approved_by: auth.email,
    created_at: now,
  })

  // Create or update project_members record
  const assignedRole = memberRole || 'maker'
  const assignedBriefRole = resolveBriefRole(brief_role, assignedRole)

  if (!invited.active) {
    await db.collection('project_members').add({
      project_id,
      user_id: '', // will be set on claim
      email: normalizedEmail,
      role: assignedRole,
      brief_role: assignedBriefRole,
      added_by: auth.email,
      created_at: now,
      updated_at: now,
    })
  } else {
    // Update role on a re-share
    await invited.active.ref.update({
      role: assignedRole,
      brief_role: assignedBriefRole,
      updated_at: now,
    })
  }

  // Keep requester info on the project for dashboard display. The project doc
  // holds ONE requester (the originator) — inviting a second person must NOT
  // clobber it. Only stamp requester_email/shared_at on the first share, or
  // when re-sharing the same person. Additional invitees live solely as
  // project_members rows (created above); the multi-human roster reads from
  // there, not from project.requester_email.
  const existingRequester = normalizeEmail(projectData.requester_email as string | undefined) || undefined
  const isFirstShare = !existingRequester
  const isSameRequester = existingRequester === normalizedEmail
  const projectUpdate: Record<string, unknown> = { updated_at: now }
  if (isFirstShare) {
    projectUpdate.requester_email = normalizedEmail
    projectUpdate.shared_at = now
  }
  if (isFirstShare || isSameRequester) {
    if (first_name) projectUpdate.requester_first_name = first_name.trim()
    if (last_name) projectUpdate.requester_last_name = last_name.trim()
  }
  await db.collection('projects').doc(project_id).update(projectUpdate)

  // Snapshot agent config onto the active session + add welcome message
  try {
    const sessionSnap = await db
      .collection('sessions')
      .where('project_id', '==', project_id)
      .where('status', '==', 'active')
      .limit(1)
      .get()

    if (!sessionSnap.empty) {
      const sessionDoc = sessionSnap.docs[0]

      // Snapshot agent config from project onto session for tracking
      const configSnapshot: Record<string, unknown> = { updated_at: now }
      const configFields = ['session_mode', 'seed_questions', 'builder_directives', 'welcome_message'] as const
      for (const field of configFields) {
        if (projectData[field] !== undefined) {
          configSnapshot[field] = projectData[field]
        }
      }
      await sessionDoc.ref.update(configSnapshot)

      // Only add welcome if session has no messages yet (prevent duplicate on re-share)
      const existingMessages = await db
        .collection('messages')
        .where('session_id', '==', sessionDoc.id)
        .limit(1)
        .get()

      if (existingMessages.empty) {
        // Nothing said yet: pick up a model chosen since the session was created.
        // A re-share mid-conversation never switches the model (#189).
        await sessionDoc.ref.update({ agent_model: briefModelSnapshot(projectData) })

        // Same rule as session creation (lib/sessions/welcome.ts): the first
        // conversation always opens with a welcome; a return conversation only
        // with one written for this round, word for word. Archived sessions
        // don't make this a return conversation (#105).
        const projectSessions = await db.collection('sessions').where('project_id', '==', project_id).get()
        const earlierSessions = projectSessions.docs.filter((d) => d.id !== sessionDoc.id)
        const isFirstSession = earlierSessions.every((d) => isArchivedSession(d.data()))
        const builderWelcome = welcomeToPost({
          isFirstSession,
          welcome: projectData.welcome_message as string | undefined,
          earlierWelcomes: earlierSessions.map((d) => d.data().welcome_message as string | undefined),
        })
        // No builder welcome on a first conversation: generate one, else the default.
        const welcomeText = builderWelcome ?? (isFirstSession
          ? (await generateWelcomeMessage(
              projectData.title as string,
              projectData.context as string | undefined,
              undefined,
              { project_id },
              toLocale(projectData.language)
            )) || copy.chat.defaultWelcomeMessage(projectData.title as string)
          : null)

        if (welcomeText) {
          await db.collection('messages').add({
            session_id: sessionDoc.id,
            role: 'agent',
            content: welcomeText,
            created_at: now,
            updated_at: now,
          })
        }
      }
    }
  } catch (err) {
    console.error('Failed to set up session:', err)
    // Don't break the share flow
  }

  // Mint a Firebase password-setup link (Garm PR A) — with passcodes retired
  // (PR D) this link + Google are how the invitee signs in.
  const resetLink = await ensureInviteResetLink(normalizedEmail)

  // #174: the invite is builder-initiated, not a hot path — AWAIT the Garm grant
  // so a failure is visible to the person who can act on it, instead of the
  // invitee discovering it days later. The Firestore membership above is already
  // committed and is never unwound by this; a failure is a warning, not an error.
  const garmSync = await syncGarmGrantForEmail(normalizedEmail)

  return NextResponse.json({
    email: normalizedEmail,
    project_id,
    reset_link: resetLink,
    garm_sync: garmSync,
  })
}

// PATCH /api/projects/share — re-key the originator's email (#12; builder+).
// The passcode reveal (GET) and reset (bare PATCH) are gone with passcode
// auth (Garm PR D) — new_email is now the only PATCH operation.
export async function PATCH(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const body = await request.json()
  const { project_id, new_email } = body

  if (!project_id) {
    return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
  }

  const db = getAdminDb()

  const callerRole = await getProjectRole(db, project_id, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(callerRole, 'builder')
  if (roleCheck) return roleCheck

  // Email re-key path (#12): correct the originator's email across the three
  // coupled records — project.requester_email (display), the project_members
  // row (membership), and approved_emails (sign-in gate). The old
  // approved_emails entry is left in place: it may be in use on other briefs,
  // and removing it would risk locking someone else out. The corrected address
  // gets access via the invite flow's fresh password-setup link.
  if (typeof new_email === 'string' && new_email.trim()) {
    if (!isValidEmail(new_email)) {
      return NextResponse.json({ error: 'That doesn\'t look like a valid email address' }, { status: 400 })
    }
    // Self guard (#245): re-keying the maker's row to the caller's own address
    // would leave two active rows for one human. Nothing is written.
    if (isSelfRow(new_email, auth.email)) {
      return NextResponse.json({ error: "You can't set the maker's email to your own." }, { status: 400 })
    }
    return rekeyRequesterEmail(db, project_id, new_email, auth.email)
  }

  return NextResponse.json({ error: 'new_email is required' }, { status: 400 })
}

async function rekeyRequesterEmail(
  db: FirebaseFirestore.Firestore,
  project_id: string,
  rawEmail: string,
  actorEmail: string
) {
  const normalizedEmail = normalizeEmail(rawEmail)
  const projectRef = db.collection('projects').doc(project_id)
  const projectDoc = await projectRef.get()
  if (!projectDoc.exists) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  }
  const oldEmail = normalizeEmail(projectDoc.data()?.requester_email as string | undefined) || undefined
  const now = new Date().toISOString()

  // The originator's membership row, to re-key below. Match by their current
  // email first; fall back to the maker role for legacy rows. Found before any
  // write: the checks that follow need it.
  let memberSnap = oldEmail
    ? await db
        .collection('project_members')
        .where('project_id', '==', project_id)
        .where('email', '==', oldEmail)
        .limit(1)
        .get()
    : ({ empty: true } as FirebaseFirestore.QuerySnapshot)
  if (memberSnap.empty) {
    memberSnap = await db
      .collection('project_members')
      .where('project_id', '==', project_id)
      .where('role', '==', 'maker')
      .limit(1)
      .get()
  }
  const memberDoc = memberSnap.empty ? undefined : memberSnap.docs[0]

  // #306: one address per person. The new address must not already belong to
  // another active row, by its email or its second address, nor be this row's
  // own second address. Nothing is written when it does.
  const rosterSnap = await db.collection('project_members').where('project_id', '==', project_id).get()
  const roster = rosterSnap.docs.map((d) => ({
    id: d.id,
    email: (d.data().email as string) || '',
    also_signs_in_as: (d.data().also_signs_in_as as string | null | undefined) ?? null,
    removed_at: (d.data().removed_at as string | null | undefined) ?? null,
  }))
  const holder = activeRowHoldingAddress(roster, normalizedEmail, memberDoc?.id)
  if (holder) {
    // The caller's own row, reached through either of its addresses: the same
    // refusal as the self guard in PATCH.
    if (isSelfRow(holder.email, actorEmail, holder.also_signs_in_as)) {
      return NextResponse.json({ error: "You can't set the maker's email to your own." }, { status: 400 })
    }
    return NextResponse.json(
      { error: `${normalizedEmail} already belongs to another member on this brief.` },
      { status: 409 }
    )
  }
  if (memberDoc && normalizeEmail(memberDoc.data().also_signs_in_as as string | undefined) === normalizedEmail) {
    return NextResponse.json(
      {
        error: `${normalizedEmail} is already this member's second sign-in address. Remove it under People first, then change the email.`,
      },
      { status: 409 }
    )
  }

  // Approve the new email for sign-in (old one left in place — see PATCH note).
  await db.collection('approved_emails').doc(normalizedEmail).set({
    email: normalizedEmail,
    approved_by: actorEmail,
    created_at: now,
  })

  if (memberDoc) {
    await memberDoc.ref.update({ email: normalizedEmail, updated_at: now })
  }

  await projectRef.update({ requester_email: normalizedEmail, updated_at: now })

  // Garm dual-write: the membership row moved from oldEmail to normalizedEmail.
  // Sync both — the new email needs its grant upserted, and the old email's
  // role may have just dropped (it could still hold grants via other briefs
  // or its own approved_emails row, which this rekey never removes).
  scheduleGarmGrantSync(normalizedEmail)
  if (oldEmail) scheduleGarmGrantSync(oldEmail)

  return NextResponse.json({ email: normalizedEmail })
}
