import { NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import {
  getAuthenticatedUser,
  getAdminDb,
  getProjectRole,
  hasSystemRole,
  requireRole,
  type AuthSuccess,
} from '@/lib/api/firebase-server-helpers'
import {
  planAccessTierChange,
  planRemoveMember,
  planRestoreMember,
  selfEditError,
  type MemberRow,
  type LifecyclePlan,
} from '@/lib/members/lifecycle'
import { planAlsoSignsInAs, rowAddresses, DELETE_MARKER, type AliasMemberRow } from '@/lib/members/sign-in-address'
import { getAdminAuth } from '@/lib/firebase/admin'
import { normalizeEmail } from '@/lib/email/normalize'
import type { MemberRole } from '@/lib/types'
import { scheduleGarmGrantSync } from '@/lib/garm-grants'

// Member-scoped access-tier + lifecycle ops (#106). All builder+.
//   PATCH  { role }            → change access tier
//   PATCH  { removed: false }  → restore a moved-out member
//   PATCH  { also_signs_in_as: string | null } → set or clear the row's second
//          address (#306); one kind of change per request
//   DELETE                     → move a member out (non-destructive)

type Roster =
  | { ok: false; response: NextResponse }
  | { ok: true; db: FirebaseFirestore.Firestore; members: RosterRow[]; auth: AuthSuccess }

// A roster row also carries the second address and the claimed user id, which
// the also-signs-in-as planner reads.
type RosterRow = MemberRow & AliasMemberRow

// Auth + load the whole roster (the last-owner guards need the full active set).
// Returns an early NextResponse on failure, or the db/members/auth to act on.
async function loadRoster(request: Request, projectId: string, memberId: string): Promise<Roster> {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return { ok: false, response: auth.error }

  if (!projectId || !memberId) {
    return { ok: false, response: NextResponse.json({ error: 'project id and member id are required' }, { status: 400 }) }
  }

  const db = getAdminDb()
  const callerRole = await getProjectRole(db, projectId, auth.uid, auth.email, auth.systemRoles, auth)
  const roleCheck = requireRole(callerRole, 'builder')
  if (roleCheck) return { ok: false, response: roleCheck }

  const snap = await db.collection('project_members').where('project_id', '==', projectId).get()
  const members: RosterRow[] = snap.docs.map((d) => ({
    id: d.id,
    email: (d.data().email as string) || '',
    role: d.data().role as MemberRole,
    removed_at: (d.data().removed_at as string | null | undefined) ?? null,
    also_signs_in_as: (d.data().also_signs_in_as as string | null | undefined) ?? null,
    user_id: (d.data().user_id as string | null | undefined) ?? null,
  }))

  return { ok: true, db, members, auth }
}

// Apply a planner result to the target doc, or surface its error as a 400.
// `target` (the member's row, from the already-loaded roster) drives the
// post-write Garm dual-write sync — a no-op unless GARM_DUAL_WRITE=on. Both of
// the row's addresses are synced (#309): a second sign-in address gets its
// grant from this row too, so it must lose it on remove and regain it on restore.
async function apply(
  db: FirebaseFirestore.Firestore,
  memberId: string,
  target: { email: string; also_signs_in_as?: string | null } | undefined,
  plan: LifecyclePlan
) {
  if ('error' in plan) return NextResponse.json({ error: plan.error }, { status: 400 })
  await db.collection('project_members').doc(memberId).update(plan.patch)
  for (const email of target ? rowAddresses(target) : []) scheduleGarmGrantSync(email)
  return NextResponse.json({ ok: true, ...plan.patch })
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; memberId: string }> }
): Promise<NextResponse> {
  const { id: projectId, memberId } = await params

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const loaded = await loadRoster(request, projectId, memberId)
  if (!loaded.ok) return loaded.response
  const { db, members } = loaded
  const now = new Date().toISOString()
  const target = members.find((m) => m.id === memberId)
  const targetEmail = target?.email ?? ''

  const isAliasBody = 'also_signs_in_as' in body
  if (isAliasBody && ('role' in body || 'removed' in body)) {
    return NextResponse.json(
      { error: 'Send also_signs_in_as on its own, not together with another change.' },
      { status: 400 }
    )
  }

  // #245: no self-edits (tier change or restore) — ask another owner. The row's
  // second address counts as the row (#306). An admin may set their own second
  // address, and only that.
  if (!(isAliasBody && hasSystemRole(loaded.auth, 'admin'))) {
    const selfError = selfEditError(targetEmail, loaded.auth.email, target?.also_signs_in_as)
    if (selfError) return NextResponse.json({ error: selfError }, { status: 400 })
  }

  if (isAliasBody) {
    return setAlsoSignsInAs(db, members, memberId, body.also_signs_in_as, now, loaded.auth.email)
  }

  if (body.removed === false) {
    return apply(db, memberId, target, planRestoreMember({ members, memberId, now }))
  }
  if ('role' in body) {
    return apply(db, memberId, target, planAccessTierChange({ members, memberId, newRole: body.role, now }))
  }
  return NextResponse.json({ error: 'Provide { role } to change tier or { removed: false } to restore.' }, { status: 400 })
}

// Set (an address) or clear (null) the row's second address (#306). A merge
// removes the same person's duplicate row in the same batch, so there is no
// moment when the second address matches no active row. Garm syncs only after
// the commit.
async function setAlsoSignsInAs(
  db: FirebaseFirestore.Firestore,
  members: RosterRow[],
  memberId: string,
  value: unknown,
  now: string,
  actorEmail: string
) {
  // Only null clears. An empty string or any other type is a mistake, not a clear.
  if (value !== null && (typeof value !== 'string' || !value.trim())) {
    return NextResponse.json(
      { error: 'also_signs_in_as must be an email address, or null to clear it.' },
      { status: 400 }
    )
  }

  // Remove means the old address loses access. When this save clears or
  // replaces the row's second address and the row is claimed, look up the
  // account: if it is the old address's, the planner releases the claim too.
  // A lookup that fails (other than "no such user") stops the save before any
  // write, so a Remove never reports success while leaving access in place.
  const target = members.find((m) => m.id === memberId)
  const oldAlias = normalizeEmail(target?.also_signs_in_as)
  const newAlias = value === null ? null : normalizeEmail(value as string)
  let claimedByOldAlias = false
  if (target?.user_id && !target.removed_at && oldAlias && newAlias !== oldAlias) {
    try {
      const account = await getAdminAuth().getUser(target.user_id)
      claimedByOldAlias = normalizeEmail(account.email) === oldAlias
    } catch (err) {
      if ((err as { code?: string } | null)?.code !== 'auth/user-not-found') {
        console.error('[members] also_signs_in_as_account_lookup_failed', err)
        return NextResponse.json(
          { error: 'Could not check which account uses the old address. Nothing was changed; try again.' },
          { status: 500 }
        )
      }
    }
  }

  const plan = planAlsoSignsInAs({
    members,
    memberId,
    address: value as string | null,
    now,
    claimedByOldAlias,
  })
  if ('error' in plan) return NextResponse.json({ error: plan.error }, { status: 400 })

  const patch = { ...plan.patch }
  const cleared = patch.also_signs_in_as === DELETE_MARKER
  if (cleared) patch.also_signs_in_as = FieldValue.delete()
  if (patch.user_id === DELETE_MARKER) patch.user_id = FieldValue.delete()

  const batch = db.batch()
  batch.update(db.collection('project_members').doc(memberId), patch)
  if (plan.mergeFrom) {
    // Removed as a Remove does it (removed_by), plus the row it went into.
    batch.update(db.collection('project_members').doc(plan.mergeFrom), {
      removed_at: now,
      removed_by: actorEmail,
      merged_into: memberId,
      updated_at: now,
    })
  }
  await batch.commit()

  for (const email of plan.syncEmails) scheduleGarmGrantSync(email)

  return NextResponse.json({
    ok: true,
    also_signs_in_as: cleared ? null : (patch.also_signs_in_as as string),
    merged_member_id: plan.mergeFrom,
  })
}

// DELETE — move a member out of the brief (non-destructive: sets removed_at).
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; memberId: string }> }
): Promise<NextResponse> {
  const { id: projectId, memberId } = await params

  const loaded = await loadRoster(request, projectId, memberId)
  if (!loaded.ok) return loaded.response
  const { db, members, auth } = loaded
  const target = members.find((m) => m.id === memberId)
  const targetEmail = target?.email ?? ''

  // #245: no removing yourself — ask another owner.
  const selfError = selfEditError(targetEmail, auth.email, target?.also_signs_in_as)
  if (selfError) return NextResponse.json({ error: selfError }, { status: 400 })

  return apply(
    db,
    memberId,
    target,
    planRemoveMember({ members, memberId, actorEmail: auth.email, now: new Date().toISOString() })
  )
}
