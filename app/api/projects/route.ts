import { NextResponse } from 'next/server'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  getViewerMembership,
  requireRole,
  hasSystemRole,
} from '@/lib/api/firebase-server-helpers'
import { enrichProjects } from '@/lib/api/enrich-projects'
import { sortProjectsByActivity } from '@/lib/api/sort-projects-by-activity'
import { generateSlug } from '@/lib/utils'
import { isLocale } from '@/lib/locale'
import { resolveBriefRole, defaultBriefRole } from '@/lib/roles/brief-role'
import { normalizeRisks } from '@/lib/brief/risks'
import { normalizeShipped, normalizeQueued } from '@/lib/brief/shipped'
import { copy } from '@/lib/copy'
import { applyImportToOpenSession } from '@/lib/sessions/apply-import'
import { deleteS3Object } from '@/lib/s3/client'
import { stampDecisionProvenance } from '@/lib/api/brief-merge'
import { normalizeEmail, isValidEmail } from '@/lib/email/normalize'
import { scheduleGarmGrantSync } from '@/lib/garm-grants'
import { isActiveMember } from '@/lib/members/lifecycle'
import { BRIEF_MODELS, isBriefModel, briefModelSnapshot } from '@/lib/agent/model-choices'
import type { BriefRole, MemberRole } from '@/lib/types'

const MODEL_ERROR = `model must be one of: ${BRIEF_MODELS.join(', ')}`

// Ensure slug is unique by appending -2, -3, etc. if needed
async function ensureUniqueSlug(db: FirebaseFirestore.Firestore, slug: string, excludeProjectId?: string): Promise<string> {
  let candidate = slug
  let suffix = 1
  while (true) {
    const existing = await db.collection('projects').where('slug', '==', candidate).limit(1).get()
    if (existing.empty) return candidate
    // If the only match is the project we're updating, the slug is fine
    if (excludeProjectId && existing.docs[0].id === excludeProjectId) return candidate
    suffix++
    candidate = `${slug}-${suffix}`
  }
}

// The email-in fields of a project doc (its address, when mail last came, and
// the drop counters, which can hold a member's address) are builder-side only:
// the Setup panel reads them through /api/projects/email-in, and a maker's or
// apprentice's browser never gets them.
const EMAIL_IN_FIELDS = ['email_in_address', 'last_email_at', 'email_in_dropped'] as const

// Fields only builder-side viewers get. last_nudged_to holds the maker's
// address(es); a maker or apprentice keeps last_nudged_at, which their
// dashboard card shows as "Nudged ...".
const BUILDER_ONLY_FIELDS = ['last_nudged_to'] as const

function withoutEmailInFields<T extends Record<string, unknown>>(
  project: T,
  viewerRole: string | null | undefined
): T {
  if (viewerRole === 'owner' || viewerRole === 'builder' || viewerRole === 'admin') return project
  const stripped: Record<string, unknown> = { ...project }
  for (const field of [...EMAIL_IN_FIELDS, ...BUILDER_ONLY_FIELDS]) delete stripped[field]
  return stripped as T
}

// GET /api/projects — list projects, or look up a single project by slug/id
export async function GET(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const db = getAdminDb()
  const { searchParams } = new URL(request.url)
  const slugParam = searchParams.get('slug')

  // Single project lookup by slug or Firestore ID. Includes viewer_role so
  // callers (useResolveProject) don't need a separate /api/projects/role hit.
  if (slugParam) {
    // Try slug first
    const bySlug = await db.collection('projects').where('slug', '==', slugParam).limit(1).get()
    let docId: string | null = null
    let docData: Record<string, unknown> | null = null
    if (!bySlug.empty) {
      const doc = bySlug.docs[0]
      docId = doc.id
      docData = doc.data() as Record<string, unknown>
    } else {
      // Fall back to Firestore document ID (supports old bookmarked URLs)
      const byId = await db.collection('projects').doc(slugParam).get()
      if (byId.exists) {
        docId = byId.id
        docData = byId.data() as Record<string, unknown>
      }
    }

    if (!docId || !docData) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    const viewerRole = hasSystemRole(auth, 'admin')
      ? 'admin'
      : await getProjectRole(db, docId, auth.uid, auth.email, auth.systemRoles, auth)
    // No role on this brief: answer as for an unknown one, so a non-member learns
    // nothing about it (not even that it exists). Admins resolve to 'admin' above;
    // invited members who have not claimed yet match by email in getProjectRole.
    if (!viewerRole) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }
    // Viewer's stored brief_role so chrome badges reflect what they're *doing*
    // (Contributor vs Originator), not just their access tier.
    // The same row says whether they archived the brief from their dashboard,
    // which the Settings tab's Archive button reads.
    const viewer = await getViewerMembership(db, docId, auth.uid, auth.email)

    return NextResponse.json(
      withoutEmailInFields(
        {
          id: docId,
          ...docData,
          viewer_role: viewerRole,
          viewer_brief_role: viewer.brief_role,
          viewer_archived: viewer.archived,
        },
        viewerRole
      )
    )
  }

  // Admins see all projects
  if (hasSystemRole(auth, 'admin')) {
    const allSnap = await db
      .collection('projects')
      .orderBy('created_at', 'desc')
      .get()
    const projects = allSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() }))

    // Build viewer_role map for admin: check their memberships, default to 'admin'
    // The admin's own rows: by their email, and by their second address (#306).
    const [adminByEmail, adminByAlias] = await Promise.all([
      db.collection('project_members').where('email', '==', auth.email).get(),
      db.collection('project_members').where('also_signs_in_as', '==', auth.email).get(),
    ])
    const adminMemberDocs = [...adminByEmail.docs, ...adminByAlias.docs]
    const viewerRoles = new Map<string, string>()
    const viewerBriefRoles = new Map<string, BriefRole | null>()
    const viewerArchived = new Map<string, boolean>()
    for (const doc of projects) viewerRoles.set(doc.id, 'admin')
    for (const doc of adminMemberDocs) {
      const d = doc.data()
      // A removed row says nothing about the admin's role: they stay admin there.
      if (!isActiveMember(d)) continue
      viewerRoles.set(d.project_id as string, d.role as string)
      viewerBriefRoles.set(d.project_id as string, (d.brief_role as BriefRole | null) ?? null)
      viewerArchived.set(d.project_id as string, !!d.archived_at)
    }

    // A system admin keeps the email-in fields on every project, whatever
    // their membership role on it.
    const enriched = await enrichProjects(db, projects, viewerRoles, viewerBriefRoles, viewerArchived)
    return NextResponse.json(sortProjectsByActivity(enriched))
  }

  // Get project IDs from membership: by uid, by email, and by second address
  // (#306: a member who signs in with their second address has no row under
  // it). The three queries are independent, so they run together.
  const [memberSnap, memberByEmail, memberByAlias] = await Promise.all([
    db.collection('project_members').where('user_id', '==', auth.uid).get(),
    db.collection('project_members').where('email', '==', auth.email).get(),
    db.collection('project_members').where('also_signs_in_as', '==', auth.email).get(),
  ])

  // A removed member (removed_at set) has no access: their row stays for the
  // history, but it must not bring the brief into their list.
  const activeByUid = memberSnap.docs.filter((doc) => isActiveMember(doc.data()))
  // The rows found by address, by email or by second address, are one group:
  // below they fill in after the rows found by uid.
  const activeByEmail = [...memberByEmail.docs, ...memberByAlias.docs].filter((doc) =>
    isActiveMember(doc.data())
  )

  // Collect all project IDs. Membership rows are the only access source —
  // projects.requester_* is display-only denormalization (Garm PR E).
  const projectIds = new Set<string>()
  for (const doc of activeByUid) projectIds.add(doc.data().project_id as string)
  for (const doc of activeByEmail) projectIds.add(doc.data().project_id as string)

  if (projectIds.size === 0) {
    return NextResponse.json([])
  }

  // Fetch all project docs
  const projectIdArray = Array.from(projectIds)
  const projects: { id: string; [key: string]: unknown }[] = []

  // Firestore 'in' queries support up to 30 values
  for (let i = 0; i < projectIdArray.length; i += 30) {
    const chunk = projectIdArray.slice(i, i + 30)
    const snap = await db
      .collection('projects')
      .where('__name__', 'in', chunk)
      .get()
    for (const doc of snap.docs) {
      projects.push({ id: doc.id, ...doc.data() })
    }
  }

  // Build viewer_role + viewer_brief_role maps from the same membership docs
  // (the brief_role ride-along is free — no extra Firestore reads).
  const viewerRoles = new Map<string, string>()
  const viewerBriefRoles = new Map<string, BriefRole | null>()
  const viewerArchived = new Map<string, boolean>()
  for (const doc of activeByUid) {
    const d = doc.data()
    viewerRoles.set(d.project_id as string, d.role as string)
    viewerBriefRoles.set(d.project_id as string, (d.brief_role as BriefRole | null) ?? null)
    viewerArchived.set(d.project_id as string, !!d.archived_at)
  }
  for (const doc of activeByEmail) {
    const d = doc.data()
    if (!viewerRoles.has(d.project_id as string)) {
      viewerRoles.set(d.project_id as string, d.role as string)
      viewerBriefRoles.set(d.project_id as string, (d.brief_role as BriefRole | null) ?? null)
      viewerArchived.set(d.project_id as string, !!d.archived_at)
    }
  }

  const enriched = await enrichProjects(db, projects, viewerRoles, viewerBriefRoles, viewerArchived)
  return NextResponse.json(
    sortProjectsByActivity(enriched.map((p) => withoutEmailInFields(p, p.viewer_role)))
  )
}

// PATCH /api/projects — update project setup fields (builder+)
export async function PATCH(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const body = await request.json()
  const { project_id, ...updates } = body

  if (!project_id) {
    return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
  }

  const db = getAdminDb()
  const role = await getProjectRole(db, project_id, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(role, 'builder')
  if (roleCheck) return roleCheck

  const projectDoc = await db.collection('projects').doc(project_id).get()
  if (!projectDoc.exists) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  }

  // Only allow updating specific setup fields; unknown fields are ignored.
  const allowed = ['welcome_message', 'nudge_message', 'seed_questions', 'context', 'title', 'builder_directives', 'session_mode', 'requester_first_name', 'requester_last_name', 'last_nudged_at', 'prep_copied_at', 'payload_pasted_at', 'payload_pasted_version', 'last_builder_activity_at', 'identity', 'github_repo', 'auto_reminders_enabled', 'language', 'hide_title_in_previews', 'model'] as const
  if ('language' in updates && !isLocale(updates.language)) {
    return NextResponse.json({ error: 'language must be one of: en, fr' }, { status: 400 })
  }
  if ('hide_title_in_previews' in updates && typeof updates.hide_title_in_previews !== 'boolean') {
    return NextResponse.json({ error: 'hide_title_in_previews must be a boolean' }, { status: 400 })
  }
  // Blank or null clears the choice (back to Default); anything else must be an allowed id.
  if ('model' in updates && updates.model !== '' && updates.model !== null && !isBriefModel(updates.model)) {
    return NextResponse.json({ error: MODEL_ERROR }, { status: 400 })
  }
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  for (const key of allowed) {
    if (key in updates) {
      patch[key] = updates[key]
    }
  }
  if ('model' in updates && !isBriefModel(updates.model)) patch.model = null
  // Only the copy buttons send last_nudged_at, so the server records it as a
  // copy. The client cannot claim an email, and the email route is the only
  // writer of method 'email'. A copy leaves last_nudged_to and
  // last_nudge_emailed_at alone, so they always describe the last email. The
  // three method and email fields are not in `allowed`.
  if ('last_nudged_at' in updates) {
    patch.last_nudged_method = 'copy'
    // The browser's clock is not compared with server times (the reminder line
    // takes the newest of copies, emails and the cron), so the server's time
    // replaces the client's. Builder activity sent in the same request is the
    // same moment (useNudgeCopy sends both).
    patch.last_nudged_at = patch.updated_at
    if ('last_builder_activity_at' in updates) patch.last_builder_activity_at = patch.updated_at
  }

  // Regenerate slug when title changes
  if (patch.title && typeof patch.title === 'string') {
    patch.slug = await ensureUniqueSlug(db, generateSlug(patch.title), project_id)
  }

  await db.collection('projects').doc(project_id).update(patch)

  // A later payload import: clean and re-arm the open conversation (#214).
  // Best effort; the project update above already succeeded.
  // The answer says what the import did, so the builder's page does not have to
  // guess it from messages that may still be stale. null = the step threw.
  let importApplied: Awaited<ReturnType<typeof applyImportToOpenSession>>['result'] | null | undefined
  let importWelcomePosted: boolean | undefined
  if ('payload_pasted_at' in updates) {
    importApplied = null
    importWelcomePosted = false
    try {
      const outcome = await applyImportToOpenSession(db, project_id, { ...projectDoc.data(), ...patch }, patch.updated_at as string)
      console.log('[projects] apply_import', { project_id, result: outcome.result, welcome_posted: outcome.welcomePosted })
      importApplied = outcome.result
      importWelcomePosted = outcome.welcomePosted
    } catch (err) {
      console.error('[projects] apply_import_failed', err)
    }
  }

  return NextResponse.json({
    id: project_id,
    ...patch,
    ...(importApplied !== undefined
      ? { import_applied: importApplied, import_welcome_posted: importWelcomePosted }
      : {}),
  })
}

// DELETE /api/projects?project_id=xxx — delete a project and all related data (owner only)
export async function DELETE(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const { searchParams } = new URL(request.url)
  const projectId = searchParams.get('project_id')

  if (!projectId) {
    return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
  }

  const db = getAdminDb()
  const role = await getProjectRole(db, projectId, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(role, 'owner')
  if (roleCheck) return roleCheck

  // Verify project exists
  const projectDoc = await db.collection('projects').doc(projectId).get()
  if (!projectDoc.exists) {
    return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  }

  // Collect all docs to delete
  const docsToDelete: FirebaseFirestore.DocumentReference[] = []

  // Sessions and their messages
  const sessionsSnap = await db
    .collection('sessions')
    .where('project_id', '==', projectId)
    .get()

  for (const sessionDoc of sessionsSnap.docs) {
    const messagesSnap = await db
      .collection('messages')
      .where('session_id', '==', sessionDoc.id)
      .get()
    messagesSnap.docs.forEach((doc) => docsToDelete.push(doc.ref))
    docsToDelete.push(sessionDoc.ref)
  }

  // Briefs
  const briefsSnap = await db
    .collection('briefs')
    .where('project_id', '==', projectId)
    .get()
  for (const briefDoc of briefsSnap.docs) {
    // Firestore doesn't cascade to subcollections: delete the archived
    // versions explicitly or they outlive the project (#194).
    const versionsSnap = await briefDoc.ref.collection('versions').get()
    versionsSnap.docs.forEach((v) => docsToDelete.push(v.ref))
    // Same for the per-conversation notes (#229).
    const notesSnap = await briefDoc.ref.collection('notes').get()
    notesSnap.docs.forEach((n) => docsToDelete.push(n.ref))
    docsToDelete.push(briefDoc.ref)
  }

  // Build status reports live under the project doc, which doesn't cascade either.
  const reportsSnap = await db
    .collection('projects')
    .doc(projectId)
    .collection('build_reports')
    .get()
  reportsSnap.docs.forEach((r) => docsToDelete.push(r.ref))

  // Emails members sent to the project's address (email-in). A top-level
  // collection keyed by project_id, so it goes with the project too.
  const emailsSnap = await db
    .collection('project_emails')
    .where('project_id', '==', projectId)
    .get()
  emailsSnap.docs.forEach((e) => docsToDelete.push(e.ref))

  // Project members
  const membersSnap = await db
    .collection('project_members')
    .where('project_id', '==', projectId)
    .get()
  membersSnap.docs.forEach((doc) => docsToDelete.push(doc.ref))

  // Files: drop the S3 object for each, then the Firestore doc (closes the #16
  // S3-orphan leftover). S3 delete is idempotent + tolerant — a missing/failed
  // object can't strand the doc deletion. Pending files have no S3 object yet.
  const filesSnap = await db
    .collection('files')
    .where('project_id', '==', projectId)
    .get()
  for (const fileDoc of filesSnap.docs) {
    const storagePath = fileDoc.data().storage_path
    if (storagePath) {
      try {
        await deleteS3Object(storagePath)
      } catch (err) {
        console.error('S3 delete failed (continuing to delete the doc):', err)
      }
    }
    docsToDelete.push(fileDoc.ref)
  }

  // The project itself
  docsToDelete.push(db.collection('projects').doc(projectId))

  // Batch delete in chunks of 450 (Firestore limit is 500 per batch)
  for (let i = 0; i < docsToDelete.length; i += 450) {
    const batch = db.batch()
    docsToDelete.slice(i, i + 450).forEach((ref) => batch.delete(ref))
    await batch.commit()
  }

  return NextResponse.json({ deleted: true, project_id: projectId })
}

// POST /api/projects — create a new project
// Accepts full setup payload: title (required), plus optional context,
// requester info and session config.
export async function POST(request: Request) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error

  const body = await request.json()
  const { title } = body

  if (!title?.trim()) {
    return NextResponse.json({ error: 'Title is required' }, { status: 400 })
  }

  const db = getAdminDb()
  const now = new Date().toISOString()

  const slug = await ensureUniqueSlug(db, generateSlug(title.trim()))

  const projectData: Record<string, unknown> = {
    requester_id: auth.uid,
    title: title.trim(),
    slug,
    status: 'active',
    // New projects opt into the auto-reminder cron by default. Existing
    // projects in the DB with an undefined field stay opt-out.
    auto_reminders_enabled: true,
    reminders_sent_count: 0,
    last_reminder_sent_at: null,
    created_at: now,
    updated_at: now,
  }

  // session_opener is an alias for welcome_message
  if (typeof body.session_opener === 'string' && body.session_opener.trim() && !body.welcome_message) {
    body.welcome_message = body.session_opener
  }

  // Optional setup fields — include only if provided
  const optionalStrings = ['context', 'requester_first_name', 'requester_last_name', 'requester_email', 'welcome_message', 'nudge_message', 'identity'] as const
  for (const field of optionalStrings) {
    if (typeof body[field] === 'string' && body[field].trim()) {
      projectData[field] = body[field].trim()
    }
  }
  if (body.session_mode === 'discover' || body.session_mode === 'converge') {
    projectData.session_mode = body.session_mode
  }
  if (Array.isArray(body.seed_questions) && body.seed_questions.length > 0) {
    projectData.seed_questions = body.seed_questions.filter((q: unknown) => typeof q === 'string' && q.trim())
  }
  if (Array.isArray(body.builder_directives) && body.builder_directives.length > 0) {
    projectData.builder_directives = body.builder_directives.filter((d: unknown) => typeof d === 'string' && d.trim())
  }
  if (isLocale(body.language)) {
    projectData.language = body.language
  }
  if (typeof body.hide_title_in_previews === 'boolean') {
    projectData.hide_title_in_previews = body.hide_title_in_previews
  }
  // Optional per-brief chat model (#189). Absent/blank/null = Default (omitted).
  if (body.model !== undefined && body.model !== null && body.model !== '') {
    if (!isBriefModel(body.model)) {
      return NextResponse.json({ error: MODEL_ERROR }, { status: 400 })
    }
    projectData.model = body.model
  }

  // Build the participant roster. A brief can be seeded with any number of
  // people (makers, contributors, reviewers) in one create payload. The legacy
  // single-requester fields are folded in as the first participant for
  // back-compat. Each resolved participant becomes a project_members row +
  // approved_emails entry below.
  const VALID_MEMBER_ROLES: MemberRole[] = ['owner', 'builder', 'apprentice', 'maker']
  const rawParticipants: Array<Record<string, unknown>> = []
  if (typeof projectData.requester_email === 'string') {
    rawParticipants.push({
      email: projectData.requester_email,
      first_name: projectData.requester_first_name,
      last_name: projectData.requester_last_name,
      role: 'maker',
      brief_role: body.brief_role,
    })
  }
  if (Array.isArray(body.participants)) {
    for (const p of body.participants) {
      if (p && typeof p === 'object') rawParticipants.push(p as Record<string, unknown>)
    }
  }

  // Normalize + dedup by normalized email; drop entries without an email and
  // the creator's own email (they're already the owner). The stored `email`
  // is the fully normalized (trim+lowercase) form — not just trimmed — so it
  // matches how project_members.email is read elsewhere (getProjectRole): a
  // previous version stored participants' emails trimmed but NOT lowercased,
  // which could silently lock out a mixed-case email.
  const creatorEmail = normalizeEmail(auth.email)
  const participants: Array<{
    email: string
    first_name?: string
    last_name?: string
    role: MemberRole
    brief_role: BriefRole | null
  }> = []
  const seenEmails = new Set<string>()
  for (const p of rawParticipants) {
    const email = normalizeEmail(typeof p.email === 'string' ? p.email : '')
    if (!email) continue
    // Reject the whole payload rather than silently dropping the entry — a
    // dropped participant looks like a successful invite that never arrives.
    if (!isValidEmail(email)) {
      return NextResponse.json(
        { error: `Not a valid email address: ${email}` },
        { status: 400 }
      )
    }
    if (email === creatorEmail || seenEmails.has(email)) continue
    seenEmails.add(email)
    const role: MemberRole =
      typeof p.role === 'string' && (VALID_MEMBER_ROLES as string[]).includes(p.role)
        ? (p.role as MemberRole)
        : 'maker'
    participants.push({
      email,
      first_name: typeof p.first_name === 'string' && p.first_name.trim() ? p.first_name.trim() : undefined,
      last_name: typeof p.last_name === 'string' && p.last_name.trim() ? p.last_name.trim() : undefined,
      role,
      brief_role: resolveBriefRole(p.brief_role, role),
    })
  }

  if (participants.length > 20) {
    return NextResponse.json(
      { error: 'Too many participants (max 20 per brief)' },
      { status: 400 }
    )
  }

  // The project doc displays ONE requester on the dashboard. Pick the first
  // maker (originator) participant, else the first participant overall.
  const primary = participants.find((p) => p.role === 'maker') ?? participants[0]
  if (primary) {
    projectData.requester_email = primary.email
    if (primary.first_name) projectData.requester_first_name = primary.first_name
    else delete projectData.requester_first_name
    if (primary.last_name) projectData.requester_last_name = primary.last_name
    else delete projectData.requester_last_name
  } else {
    // No resolvable participants — don't leave a stray requester_email behind.
    delete projectData.requester_email
  }

  const docRef = await db.collection('projects').add(projectData)

  // Create owner membership for the creator. Uses creatorEmail (normalized
  // above) — #155: this used to write the raw auth.email, inconsistent with
  // the participant rows below which already normalize.
  await db.collection('project_members').add({
    project_id: docRef.id,
    user_id: auth.uid,
    email: creatorEmail,
    role: 'owner',
    brief_role: defaultBriefRole('owner'),
    added_by: creatorEmail,
    created_at: now,
    updated_at: now,
  })
  scheduleGarmGrantSync(creatorEmail)

  // Create a membership + email approval for each participant.
  const createdMembers: Array<{
    email: string
    role: MemberRole
    brief_role: BriefRole | null
  }> = []
  for (const p of participants) {
    await db.collection('project_members').add({
      project_id: docRef.id,
      user_id: '', // set on claim
      email: p.email,
      role: p.role,
      brief_role: p.brief_role,
      added_by: creatorEmail,
      created_at: now,
      updated_at: now,
    })

    // Approve email so they can sign in (doc ID must be the email). p.email is
    // already normalizeEmail()'d above, but normalize again defensively so this
    // stays correct even if the participants[] normalization ever changes.
    await db.collection('approved_emails').doc(normalizeEmail(p.email)).set({
      email: normalizeEmail(p.email),
      approved_by: creatorEmail,
      created_at: now,
    })

    createdMembers.push({ email: p.email, role: p.role, brief_role: p.brief_role })
    scheduleGarmGrantSync(p.email)
  }

  // Mark project as shared once at least one participant exists.
  if (participants.length > 0) {
    await docRef.update({ shared_at: now })
    projectData.shared_at = now
  }

  // Create the first session, snapshotting any config provided
  const sessionData: Record<string, unknown> = {
    project_id: docRef.id,
    status: 'active',
    created_at: now,
    updated_at: now,
  }
  // Snapshot config fields onto the session so it captures the initial setup
  for (const field of ['session_mode', 'seed_questions', 'builder_directives', 'welcome_message', 'identity'] as const) {
    if (projectData[field] !== undefined) {
      sessionData[field] = projectData[field]
    }
  }
  sessionData.agent_model = briefModelSnapshot(projectData)
  const sessionRef = await db.collection('sessions').add(sessionData)

  // Persist the latest session timestamp on the project (mirrors the
  // sessions route) so the maker-reminders cron anchors cadence on the
  // newest session rather than falling back to shared_at.
  await docRef.update({ latest_session_created_at: now, session_count: 1 })
  projectData.latest_session_created_at = now
  projectData.session_count = 1

  // Add welcome message as first message so the maker sees a greeting
  const welcomeMessage = (projectData.welcome_message as string | undefined)
    || copy.chat.defaultWelcomeMessage(title.trim())
  await db.collection('messages').add({
    session_id: sessionRef.id,
    role: 'agent',
    content: welcomeMessage,
    created_at: now,
    updated_at: now,
  })

  // Create initial brief if provided in the payload
  if (body.brief && typeof body.brief === 'object') {
    const b = body.brief as Record<string, unknown>
    const seedRisks = normalizeRisks(b.open_risks)
    const seedShipped = normalizeShipped(b.shipped)
    const seedQueued = normalizeQueued(b.queued)
    const briefContent = {
      problem: typeof b.problem === 'string' ? b.problem : '',
      target_users: typeof b.target_users === 'string' ? b.target_users : '',
      features: Array.isArray(b.features) ? b.features.filter((f: unknown) => typeof f === 'string') : [],
      constraints: typeof b.constraints === 'string' ? b.constraints : '',
      additional_context: typeof b.additional_context === 'string' ? b.additional_context : '',
      // #121: stamp provenance on seeded decisions — explicit decided_* in the
      // payload is honored; the rest get decided_at now, session null (there is
      // no conversation yet). Also sanitizes to the known decision fields.
      ...(Array.isArray(b.decisions) &&
        b.decisions.length > 0 && {
          decisions: stampDecisionProvenance({
            prev: undefined,
            next: b.decisions
              .filter(
                (d: unknown) =>
                  d &&
                  typeof (d as Record<string, unknown>).topic === 'string' &&
                  typeof (d as Record<string, unknown>).decision === 'string'
              )
              .map((d: Record<string, unknown>) => ({
                topic: d.topic as string,
                decision: d.decision as string,
                ...(d.locked === true && { locked: true }),
                ...(typeof d.decided_at === 'string' && { decided_at: d.decided_at }),
                ...((typeof d.decided_in_session === 'string' || d.decided_in_session === null) && {
                  decided_in_session: d.decided_in_session as string | null,
                }),
                ...(typeof d.revised_at === 'string' && { revised_at: d.revised_at }),
                ...((typeof d.revised_in_session === 'string' || d.revised_in_session === null) && {
                  revised_in_session: d.revised_in_session as string | null,
                }),
              })),
            sessionId: null,
            now,
          }),
        }),
      ...(seedRisks.length > 0 && { open_risks: seedRisks }),
      ...(seedShipped.length > 0 && { shipped: seedShipped }),
      ...(seedQueued.length > 0 && { queued: seedQueued }),
    }
    await db.collection('briefs').add({
      project_id: docRef.id,
      version: 1,
      content: briefContent,
      created_at: now,
      updated_at: now,
      source: 'create',
    })
  }

  return NextResponse.json(
    { ...projectData, id: docRef.id, session_id: sessionRef.id, members: createdMembers },
    { status: 201 }
  )
}
