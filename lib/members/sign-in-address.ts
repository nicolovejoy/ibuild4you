// The "also signs in as" rule (#306): a project_members row may carry one
// second address, `also_signs_in_as`, so a person who emails from one address
// and signs in with another is one row, not two.
//
// Pure, like lifecycle.ts: no Firestore. The route loads the rows, calls the
// planner, and applies the result in one batch.

import type { MemberRole } from '@/lib/types'
import { isValidEmail, normalizeEmail } from '@/lib/email/normalize'

export interface AliasMemberRow {
  id: string
  email: string
  role: MemberRole
  removed_at?: string | null
  also_signs_in_as?: string | null
  user_id?: string | null
}

export type AliasPlan =
  | { error: string }
  | {
      // The target row's update. `also_signs_in_as: DELETE_MARKER` (or
      // `user_id: DELETE_MARKER`) means "delete the field"; the route maps it
      // to FieldValue.delete().
      patch: Record<string, unknown>
      // The other row (same person, same tier) to mark removed in the same batch.
      mergeFrom: string | null
      // Addresses whose Garm grant must be resynced afterwards, de-duplicated.
      syncEmails: string[]
    }

export const DELETE_MARKER = '__delete__'

/** True when the address is the row's email or its also_signs_in_as. */
export function rowMatchesAddress(
  row: { email: string; also_signs_in_as?: string | null },
  address: string
): boolean {
  const wanted = normalizeEmail(address)
  if (!wanted) return false
  return normalizeEmail(row.email) === wanted || normalizeEmail(row.also_signs_in_as) === wanted
}

/**
 * The active row, other than `exceptId`, that the address belongs to (by its
 * email or its second address), or undefined: "does this address belong to an
 * active row other than this one?"
 */
export function activeRowHoldingAddress<
  T extends { id: string; email: string; also_signs_in_as?: string | null; removed_at?: string | null },
>(rows: T[], address: string | null | undefined, exceptId?: string): T | undefined {
  if (!normalizeEmail(address)) return undefined
  return rows.find(
    (row) => row.id !== exceptId && !row.removed_at && rowMatchesAddress(row, address as string)
  )
}

/** A row's addresses, normalized: its email, then its second address when it has one. */
export function rowAddresses(row: { email?: string | null; also_signs_in_as?: string | null }): string[] {
  return [normalizeEmail(row.email), normalizeEmail(row.also_signs_in_as)].filter(Boolean)
}

function unique(addresses: string[]): string[] {
  return Array.from(new Set(addresses.filter(Boolean)))
}

/**
 * Set (address given) or clear (address null) the target row's second address.
 * Refuses an invalid address, the row's own email, and any address another
 * active row already holds, except the merge case: another active row whose
 * email is the address, with no alias of its own and the same role. That row
 * is the same person's duplicate; it is returned as `mergeFrom` for the route
 * to remove, and its user_id moves to the target when the target has none.
 *
 * Remove means the old address loses access: `claimedByOldAlias` (looked up
 * by the route) says the account in the row's user_id is the old second
 * address's. Then a clear or a replace deletes user_id too, so that account
 * no longer reaches the row; on a merge, the merged row's user_id takes its
 * place when it has one.
 */
export function planAlsoSignsInAs(args: {
  members: AliasMemberRow[]
  memberId: string
  address: string | null
  now: string
  claimedByOldAlias?: boolean
}): AliasPlan {
  const { members, memberId, address, now, claimedByOldAlias = false } = args
  const target = members.find((m) => m.id === memberId)
  if (!target) return { error: `Member ${memberId} not found on this brief.` }
  // A removed row is out of the brief; planning a merge onto it would remove
  // the person's only active row.
  if (target.removed_at) {
    return {
      error: 'This member has been removed. Restore them before changing their second address.',
    }
  }

  const targetEmail = normalizeEmail(target.email)
  const oldAlias = normalizeEmail(target.also_signs_in_as)

  if (address === null) {
    const patch: Record<string, unknown> = { also_signs_in_as: DELETE_MARKER, updated_at: now }
    if (claimedByOldAlias && oldAlias) patch.user_id = DELETE_MARKER
    return {
      patch,
      mergeFrom: null,
      syncEmails: unique([targetEmail, oldAlias]),
    }
  }

  const alias = normalizeEmail(address)
  if (!isValidEmail(alias)) return { error: `${address.trim()} is not a valid email address.` }
  if (alias === targetEmail) {
    return { error: 'That is already this row’s own address.' }
  }

  let mergeRow: AliasMemberRow | null = null
  for (const other of members) {
    if (other.id === memberId || other.removed_at) continue
    const holdsAsEmail = normalizeEmail(other.email) === alias
    const holdsAsAlias = normalizeEmail(other.also_signs_in_as) === alias
    if (!holdsAsEmail && !holdsAsAlias) continue

    if (holdsAsAlias) {
      return { error: `${alias} is already the second address of another row on this brief.` }
    }
    if (other.role !== target.role) {
      return {
        error: `${alias} already has its own row on this brief with a different access level. Remove that row first, then add the address.`,
      }
    }
    if (normalizeEmail(other.also_signs_in_as)) {
      return {
        error: `${alias} already has its own row on this brief, with a second address of its own. Remove that row first, then add the address.`,
      }
    }
    mergeRow = other
  }

  const patch: Record<string, unknown> = { also_signs_in_as: alias, updated_at: now }
  // The target's own claim is released when it came through the address being replaced.
  const releasesClaim = claimedByOldAlias && !!oldAlias && oldAlias !== alias
  const targetHasClaim = !!target.user_id && !releasesClaim
  if (mergeRow && !targetHasClaim && mergeRow.user_id) patch.user_id = mergeRow.user_id
  else if (releasesClaim) patch.user_id = DELETE_MARKER

  return {
    patch,
    mergeFrom: mergeRow ? mergeRow.id : null,
    syncEmails: unique([targetEmail, alias, oldAlias]),
  }
}
