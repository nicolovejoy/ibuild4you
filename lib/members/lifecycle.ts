// Pure planners for the multi-human membership lifecycle (#106).
//
// No Firestore here: each planner takes the current member rows (as the route
// has already loaded them) plus a `now` timestamp, and returns the write to
// apply — { patch } — or an { error } the route surfaces as a 400.
//
// Guarantees:
//   - NON-DESTRUCTIVE: removal sets removed_at/removed_by; the row is never
//     deleted, and restore clears removed_at (see planRemoveMember / planRestore
//     added in P2).
//   - OWNERSHIP INTEGRITY: the last ACTIVE owner can't be demoted (or, in P2,
//     removed). A removed owner doesn't count toward the guard.

import type { MemberRole } from '@/lib/types'
import { isMemberRole } from '@/lib/roles/member-role'
import { isSelfRow } from '@/lib/members/self'
import { activeRowHoldingAddress } from '@/lib/members/sign-in-address'
import { normalizeEmail } from '@/lib/email/normalize'

export interface MemberRow {
  id: string
  email: string
  role: MemberRole
  removed_at?: string | null
  also_signs_in_as?: string | null // the row's second sign-in address (#306)
}

export type LifecyclePlan = { patch: Record<string, unknown> } | { error: string }

/** A member is active until they've been moved out (removed_at set). */
export function isActiveMember(m: { removed_at?: string | null }): boolean {
  return !m.removed_at
}

const activeOwners = (members: MemberRow[]) =>
  members.filter((m) => isActiveMember(m) && m.role === 'owner')

/**
 * Change a member's access tier. Refuses an unknown target, an invalid role, a
 * removed member (restore first), and demoting the last active owner.
 */
export function planAccessTierChange({
  members,
  memberId,
  newRole,
  now,
}: {
  members: MemberRow[]
  memberId: string
  newRole: unknown
  now: string
}): LifecyclePlan {
  const target = members.find((m) => m.id === memberId)
  if (!target) return { error: `Member ${memberId} not found on this brief.` }
  if (!isMemberRole(newRole))
    return { error: 'role must be one of: owner, builder, apprentice, maker.' }
  if (!isActiveMember(target))
    return {
      error: 'This member has been removed. Restore them before changing their access tier.',
    }

  const demotingOwner = target.role === 'owner' && newRole !== 'owner'
  if (demotingOwner && activeOwners(members).length <= 1) {
    return { error: "Can't change the last owner's access tier — promote another owner first." }
  }

  return { patch: { role: newRole, updated_at: now } }
}

/**
 * Move a member out of the brief (non-destructive): stamp removed_at/removed_by.
 * Refuses an unknown target, an already-removed member, and removing the last
 * active owner. The row is never deleted; planRestoreMember reverses it.
 */
export function planRemoveMember({
  members,
  memberId,
  actorEmail,
  now,
}: {
  members: MemberRow[]
  memberId: string
  actorEmail: string
  now: string
}): LifecyclePlan {
  const target = members.find((m) => m.id === memberId)
  if (!target) return { error: `Member ${memberId} not found on this brief.` }
  if (!isActiveMember(target)) return { error: 'This member has already been removed.' }
  if (target.role === 'owner' && activeOwners(members).length <= 1) {
    return { error: "Can't remove the last owner — promote another owner first." }
  }

  return { patch: { removed_at: now, removed_by: actorEmail, updated_at: now } }
}

/**
 * Reverse a move-out: clear removed_at/removed_by. Errors if not currently
 * removed, or when one of the row's addresses now belongs to another active
 * row (#306: a row merged away by "also signs in as" would come back as the
 * duplicate the merge removed).
 */
export function planRestoreMember({
  members,
  memberId,
  now,
}: {
  members: MemberRow[]
  memberId: string
  now: string
}): LifecyclePlan {
  const target = members.find((m) => m.id === memberId)
  if (!target) return { error: `Member ${memberId} not found on this brief.` }
  if (isActiveMember(target)) return { error: 'This member is already active.' }

  for (const address of [target.email, target.also_signs_in_as]) {
    const holder = activeRowHoldingAddress(members, address, memberId)
    if (!holder) continue
    const shown = normalizeEmail(address)
    // #309: say how the other row holds the address, its own or its second.
    if (normalizeEmail(holder.email) === shown) {
      return {
        error: `${shown} is now the address of another member of this brief. Remove that member or change their address first, then restore.`,
      }
    }
    return {
      error: `${shown} is now a second sign-in address on another member of this brief. Remove it there first, then restore.`,
    }
  }

  // merged_into is cleared too (#309): a restored row is no longer merged away.
  return { patch: { removed_at: null, removed_by: null, merged_into: null, updated_at: now } }
}

/**
 * #245: nobody edits their own access (invite, tier, brief role, removal) —
 * another owner does it. Returns the 400 message, or null when the target is
 * someone else (or either email is empty).
 */
export function selfEditError(
  targetEmail: string,
  actorEmail: string,
  targetAlias?: string | null
): string | null {
  if (isSelfRow(targetEmail, actorEmail, targetAlias)) {
    return "You can't change your own access on a brief. Ask another owner or an admin."
  }
  return null
}
