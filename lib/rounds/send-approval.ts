// Sends a pending draft's approval email. The draft stores the subject and
// the text; the HTML is rebuilt from the text here, so the first send (from
// draftRound) and a later retry (the cron) mail the same thing.
import type { Firestore } from 'firebase-admin/firestore'
import { textToEmailHtml } from '@/lib/email/html'
import { approvalLinkLabels, approvalMakerName } from './approval-email'
import { ownerEmails } from './owners'
import { sendRoundEmail } from './send-email'
import type { RoundDraft } from './types'

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...fields }))

// Mails a pending draft's stored approval email to the brief's owners and
// records when. Never throws. 'skipped': the draft is missing, not pending,
// has no stored email, or was already sent.
export async function sendApprovalEmail(
  db: Firestore,
  draftId: string,
  now: Date
): Promise<'sent' | 'suppressed' | 'skipped' | 'failed'> {
  // Known once the draft is read; a failure before that logs it as null.
  let projectId: string | null = null
  try {
    const draftRef = db.collection('round_drafts').doc(draftId)
    const snap = await draftRef.get()
    if (!snap.exists) return 'skipped'
    const draft = snap.data() as RoundDraft
    if (draft.state !== 'pending' || !draft.email || draft.email.sent_at) return 'skipped'
    projectId = draft.project_id

    // The maker's name is not stored with the email: read it for the link label.
    const projectSnap = await db.collection('projects').doc(projectId).get()
    const makerName = approvalMakerName(
      projectSnap.data()?.requester_first_name as string | null | undefined
    )
    const { subject, text } = draft.email
    const html = textToEmailHtml(text, {
      linkLabels: approvalLinkLabels(text, draftId, makerName),
    })

    const to = await ownerEmails(db, projectId)
    const outcome = await sendRoundEmail(to, { subject, text, html })
    if (outcome === 'suppressed') {
      log('round_draft_email_suppressed', { project_id: projectId, draft_id: draftId })
      return 'suppressed'
    }
    await draftRef.update({ 'email.sent_at': now.toISOString() })
    return 'sent'
  } catch (err) {
    log('round_draft_email_failed', {
      project_id: projectId,
      draft_id: draftId,
      error: err instanceof Error ? err.message : String(err),
    })
    return 'failed'
  }
}
