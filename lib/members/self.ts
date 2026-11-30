import { normalizeEmail } from '@/lib/email/normalize'

/**
 * True when a membership row belongs to the signed-in viewer. The viewer's
 * email must be non-empty and match, after normalization, the row's email or
 * the row's `also_signs_in_as` address when it has one. One comparison, used
 * by the server guards and the People panel (#245).
 * A Garm email alias (#169) is not recognised as self: only the second address
 * stored on the row itself is.
 */
export function isSelfRow(
  memberEmail: string | null | undefined,
  viewerEmail: string | null | undefined,
  rowAlias?: string | null
): boolean {
  const viewer = normalizeEmail(viewerEmail)
  if (!viewer) return false
  const member = normalizeEmail(memberEmail)
  const alias = normalizeEmail(rowAlias)
  return (!!member && member === viewer) || (!!alias && alias === viewer)
}
