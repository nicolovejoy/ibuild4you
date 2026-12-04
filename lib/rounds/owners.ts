// Who owns a brief: the people a round draft's mail goes to.
import type { Firestore } from 'firebase-admin/firestore'
import { NOTIFICATION_EMAILS } from '@/lib/constants'
import { normalizeEmail } from '@/lib/email/normalize'

/**
 * Emails of the brief's active owners, normalized and without duplicates.
 * A brief with no active owner row falls back to NOTIFICATION_EMAILS, so a
 * failure is never silent.
 */
export async function ownerEmails(db: Firestore, projectId: string): Promise<string[]> {
  const snap = await db
    .collection('project_members')
    .where('project_id', '==', projectId)
    .where('role', '==', 'owner')
    .get()
  const emails = new Set<string>()
  for (const doc of snap.docs) {
    const d = doc.data()
    if (d.removed_at) continue
    const email = normalizeEmail(d.email as string | undefined)
    if (email) emails.add(email)
  }
  return emails.size > 0 ? [...emails] : [...NOTIFICATION_EMAILS]
}
