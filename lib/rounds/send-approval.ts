// Sends a pending draft's approval email. The draft stores the subject and
// the text; the HTML is rebuilt from the text here, so the first send (from
// draftRound) and a later retry (the cron) mail the same thing.
import type { Firestore } from 'firebase-admin/firestore'
import { approvalEmailHtml, approvalMakerName } from './approval-email'
import { ownerEmails } from './owners'
import { sendRoundEmail } from './send-email'
import type { RoundDraft } from './types'

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...fields }))

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

// Mails a pending draft's stored approval email to the brief's owners and
// records when. Never throws. 'skipped': the draft is missing, not pending,
// has no stored email, was already sent, or another call holds the send
// claim. The claim (`email.send_claimed_at`) is taken in a transaction before
// sending, so two calls at the same moment mail the draft once.
export async function sendApprovalEmail(
  db: Firestore,
  draftId: string,
  now: Date
): Promise<'sent' | 'suppressed' | 'skipped' | 'failed'> {
  const draftRef = db.collection('round_drafts').doc(draftId)
  // Known once the draft is read; a failure before that logs it as null.
  let projectId: string | null = null
  // Set once this call holds the claim: a failure after that releases it.
  let claimed = false

  // Gives the claim back so a later call can try again. Never throws.
  const releaseClaim = async () => {
    try {
      await draftRef.update({ 'email.send_claimed_at': null })
    } catch (err) {
      log('round_draft_email_claim_release_failed', {
        project_id: projectId,
        draft_id: draftId,
        error: errorText(err),
      })
    }
  }

  let email: { subject: string; text: string }
  try {
    const draft = await db.runTransaction(async (tx) => {
      const snap = await tx.get(draftRef)
      if (!snap.exists) return null
      const d = snap.data() as RoundDraft
      if (d.state !== 'pending' || !d.email || d.email.sent_at || d.email.send_claimed_at) {
        return null
      }
      tx.update(draftRef, { 'email.send_claimed_at': now.toISOString() })
      return d
    })
    if (!draft || !draft.email) return 'skipped'
    claimed = true
    projectId = draft.project_id
    email = { subject: draft.email.subject, text: draft.email.text }

    // The maker's name is not stored with the email: read it for the link label.
    const projectSnap = await db.collection('projects').doc(projectId).get()
    const makerName = approvalMakerName(
      projectSnap.data()?.requester_first_name as string | null | undefined
    )
    const html = approvalEmailHtml(email.text, draftId, makerName)

    const to = await ownerEmails(db, projectId)
    const outcome = await sendRoundEmail(to, { ...email, html })
    if (outcome === 'suppressed') {
      log('round_draft_email_suppressed', { project_id: projectId, draft_id: draftId })
      await releaseClaim()
      return 'suppressed'
    }
  } catch (err) {
    log('round_draft_email_failed', {
      project_id: projectId,
      draft_id: draftId,
      error: errorText(err),
    })
    if (claimed) await releaseClaim()
    return 'failed'
  }

  // The mail went. Record it, writing the email map whole so the claim goes
  // with the write that makes it unneeded. If this write fails the claim
  // stays, so no later call mails it a second time.
  try {
    await draftRef.update({ email: { ...email, sent_at: now.toISOString() } })
  } catch (err) {
    log('round_draft_email_sent_unrecorded', {
      project_id: projectId,
      draft_id: draftId,
      error: errorText(err),
    })
  }
  return 'sent'
}
