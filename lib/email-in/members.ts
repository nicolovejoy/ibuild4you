import type { Firestore } from 'firebase-admin/firestore'
import { getUserDisplayName } from '@/lib/api/firebase-server-helpers'
import { formatDisplayName } from '@/lib/copy'
import { isValidEmail, normalizeEmail } from '@/lib/email/normalize'
import { resolveAliasQuietly } from '@/lib/garm'
import type { ProjectEmail } from '@/lib/types'
import { FEEDBACK_INBOX_HOST } from '@/lib/feedback/inbound'
import { groupAddresses } from './quote-author'
import type { SenderMember } from './sender'

// The project's member rows with display names resolved, as checkSender and
// resolveQuoteAuthor take them. Moved from the inbound webhook route, unchanged,
// so the note writer and the builder's email panel read members the same way.

// The project fields the loader reads: its id, and the requester fields that
// can name a member who has never signed in.
export interface EmailProject {
  id: string
  requester_email: string // normalized, '' when absent
  requester_name: string | null // formatted as getUserDisplayName does
}

// A project doc as an EmailProject. The inbound webhook and the note writer
// both build it here, so a member's name is the same at the sender check and
// in the reading the note writer is given.
export function emailProjectOf(id: string, d: Record<string, unknown> | undefined): EmailProject {
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
  return {
    id,
    requester_email: normalizeEmail(str(d?.requester_email) ?? ''),
    requester_name: formatDisplayName(str(d?.requester_first_name), str(d?.requester_last_name)),
  }
}

// The name of an active member, resolved the way the members route builds
// ProjectMemberSummary.display_name (the rows carry none): their users row,
// else the email's local part. A maker who has never signed in has no users
// row, so before that last fallback the project's requester name is used when
// the member is the requester.
async function memberDisplayName(
  db: Firestore,
  project: EmailProject,
  uid: string,
  email: string
): Promise<string> {
  const name = await getUserDisplayName(db, uid, email)
  // getUserDisplayName gives the local part when nothing names the member.
  const unnamed = name === email.split('@')[0]
  if (
    unnamed &&
    project.requester_name &&
    project.requester_email &&
    normalizeEmail(email) === project.requester_email
  ) {
    return project.requester_name
  }
  return name
}

// The project's member rows, display names resolved. Removed rows are passed
// through, unresolved, so checkSender sees them as removed.
export async function loadSenderMembers(
  db: Firestore,
  project: EmailProject
): Promise<SenderMember[]> {
  const snap = await db.collection('project_members').where('project_id', '==', project.id).get()
  return Promise.all(
    snap.docs.map(async (doc) => {
      const d = doc.data()
      const email = typeof d.email === 'string' ? d.email : ''
      // Any truthy removed_at counts as removed, whatever its type.
      const removed_at = d.removed_at ? String(d.removed_at) : null
      const uid = typeof d.user_id === 'string' ? d.user_id : ''
      // The row's second address (#306), when it has one.
      const also_signs_in_as =
        typeof d.also_signs_in_as === 'string' && d.also_signs_in_as ? d.also_signs_in_as : undefined
      return {
        email,
        also_signs_in_as,
        role: d.role,
        removed_at,
        display_name:
          removed_at || !email ? undefined : await memberDisplayName(db, project, uid, email),
      }
    })
  )
}

// Garm lookups are one network call each, so a read asks about this many
// unknown addresses at most; the rest stay non-members.
export const ALIAS_LOOKUP_MAX = 5

// The addresses in a text that could prove who wrote a quote: the ones inside
// an angle group or a [mailto:...] form (a bare token never proves anything, so
// asking Garm about it would waste a lookup). Normalized, de-duplicated, in order
// of first appearance. The brief's own address at the inbox domain is never a
// person, so it is left out.
export function addressesIn(text: string): string[] {
  const inboxSuffix = `@${FEEDBACK_INBOX_HOST.toLowerCase()}`
  return [...new Set(groupAddresses(text))].filter((address) => !address.endsWith(inboxSuffix))
}

// The addresses in the text of these emails: where the quote headers that the
// reading credits to a member are.
export function emailAddressesOf(emails: ProjectEmail[]): string[] {
  return addressesIn(emails.map((e) => e.text).join('\n'))
}

// Adds a copy of a member's row under each address that Garm knows as an alias
// of that member, so the sender check and the quote reading (which only match
// addresses against rows) treat the alias as the member. An address that any row
// already holds is not asked about, so a removed member's own address stays
// removed. An alias of a removed member adds nothing. One direction only: this
// resolves alias to canonical, so a row whose own email is an alias is not
// matched by mail from the canonical address or from another alias. Garm being down means no
// rows are added (resolveAliasQuietly gives the address back unchanged). The quiet
// lookup is used on purpose: the check endpoint would record a denial row with a
// stranger's address in Garm.
export async function withAliasRows(
  members: SenderMember[],
  addresses: string[]
): Promise<SenderMember[]> {
  const held = new Set(
    members.flatMap((m) => [normalizeEmail(m.email), normalizeEmail(m.also_signs_in_as)])
  )
  const unknown = [
    ...new Set(addresses.filter(isValidEmail).map(normalizeEmail)),
  ]
    .filter((address) => !held.has(address))
    .slice(0, ALIAS_LOOKUP_MAX)
  if (unknown.length === 0) return members

  const canonicals = await Promise.all(unknown.map((address) => resolveAliasQuietly(address)))
  const added: SenderMember[] = []
  unknown.forEach((address, i) => {
    const canonical = canonicals[i]
    if (canonical === address) return
    for (const m of members) {
      if (m.removed_at) continue
      if (normalizeEmail(m.email) !== canonical && normalizeEmail(m.also_signs_in_as) !== canonical) continue
      added.push({ ...m, email: address, also_signs_in_as: undefined })
    }
  })
  return added.length > 0 ? [...members, ...added] : members
}
