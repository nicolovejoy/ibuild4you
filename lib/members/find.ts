// One rule for "which membership row is this person's": the active one (#295).
//
// A removed row (removed_at set) stays in project_members for the history, and
// a person can have a removed row next to an active one (an email re-key, an
// alias). So a lookup must never take the first row with limit(1): it reads
// every matching row and picks the active one. The removed row is returned
// apart, for callers that need to say "this person was removed".

import { isActiveMember } from '@/lib/members/lifecycle'
import { normalizeEmail } from '@/lib/email/normalize'

type MemberDoc = FirebaseFirestore.QueryDocumentSnapshot

export interface MemberRows {
  active: MemberDoc | undefined // the row to read and write
  removed: MemberDoc | undefined // a removed row, when there is one
}

/** The project's membership rows matching one field (user_id, email or also_signs_in_as). */
export async function findMemberRows(
  db: FirebaseFirestore.Firestore,
  projectId: string,
  field: 'user_id' | 'email' | 'also_signs_in_as',
  value: string
): Promise<MemberRows> {
  const snap = await db
    .collection('project_members')
    .where('project_id', '==', projectId)
    .where(field, '==', value)
    .get()
  return {
    active: snap.docs.find((d) => isActiveMember(d.data())),
    removed: snap.docs.find((d) => !isActiveMember(d.data())),
  }
}

/**
 * The project's rows that an address belongs to: the row whose `email` is the
 * address, or whose `also_signs_in_as` is (#306). A member who signs in with
 * their second address has no row under it. Two equality queries, merged:
 * the active row from either wins, and a removed row (by either field) never
 * gives access.
 */
export async function findMemberRowsByAddress(
  db: FirebaseFirestore.Firestore,
  projectId: string,
  address: string
): Promise<MemberRows> {
  const normalized = normalizeEmail(address)
  // An empty address belongs to no row.
  if (!normalized) return { active: undefined, removed: undefined }
  const [byEmail, byAlias] = await Promise.all([
    findMemberRows(db, projectId, 'email', normalized),
    findMemberRows(db, projectId, 'also_signs_in_as', normalized),
  ])
  return {
    active: byEmail.active ?? byAlias.active,
    removed: byEmail.removed ?? byAlias.removed,
  }
}

/**
 * The viewer's own rows on a project: by uid first, then by address: their email or
 * second address (a member who has not claimed yet has no user_id). An active row found either way wins over
 * a removed row found the other way.
 */
export async function findViewerMemberRows(
  db: FirebaseFirestore.Firestore,
  projectId: string,
  userId: string,
  email: string
): Promise<MemberRows> {
  const byUid = await findMemberRows(db, projectId, 'user_id', userId)
  if (byUid.active) return byUid
  const byEmail = await findMemberRowsByAddress(db, projectId, email)
  return { active: byEmail.active, removed: byUid.removed ?? byEmail.removed }
}
