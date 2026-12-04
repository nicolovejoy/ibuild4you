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
//
// A claim left with no `sent_at` belongs to a send that died midway, and its
// mail may or may not have gone. With `resendClaimOlderThanMs` (the cron
// passes it), a claim older than that is taken over and mailed once more, and
// `email.resend_claimed_at` marks that this was done. The marker is never
// cleared, so a draft is mailed twice at most, ever.
export async function sendApprovalEmail(
  db: Firestore,
  draftId: string,
  now: Date,
  opts: { resendClaimOlderThanMs?: number } = {}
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
  // The resend marker to keep on the draft: set by this call or an earlier one.
  let resendClaimedAt: string | null = null
  // True when this call took over a dead send's claim.
  let isResend = false
  try {
    const claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(draftRef)
      if (!snap.exists) return null
      const d = snap.data() as RoundDraft
      if (d.state !== 'pending' || !d.email || d.email.sent_at) return null

      if (!d.email.send_claimed_at) {
        tx.update(draftRef, { 'email.send_claimed_at': now.toISOString() })
        return { draft: d, resend: false }
      }

      // Another call holds the claim. Take it over only when asked to, when
      // it is old enough to be dead, and when no resend was made before.
      const ageMs = now.getTime() - new Date(d.email.send_claimed_at).getTime()
      if (
        opts.resendClaimOlderThanMs === undefined ||
        d.email.resend_claimed_at ||
        ageMs <= opts.resendClaimOlderThanMs
      ) {
        return null
      }
      tx.update(draftRef, {
        'email.send_claimed_at': now.toISOString(),
        'email.resend_claimed_at': now.toISOString(),
      })
      return { draft: d, resend: true }
    })
    if (!claim || !claim.draft.email) return 'skipped'
    const draft = claim.draft
    const storedEmail = claim.draft.email
    claimed = true
    isResend = claim.resend
    resendClaimedAt = claim.resend ? now.toISOString() : (storedEmail.resend_claimed_at ?? null)
    projectId = draft.project_id
    email = { subject: storedEmail.subject, text: storedEmail.text }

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

  if (isResend) log('round_draft_email_resent', { project_id: projectId, draft_id: draftId })

  // The mail went. Record it, writing the email map whole so the claim goes
  // with the write that makes it unneeded. If this write fails the claim
  // stays; one resend may then follow (see above), never more.
  try {
    await draftRef.update({
      email: {
        ...email,
        sent_at: now.toISOString(),
        ...(resendClaimedAt ? { resend_claimed_at: resendClaimedAt } : {}),
      },
    })
  } catch (err) {
    log('round_draft_email_sent_unrecorded', {
      project_id: projectId,
      draft_id: draftId,
      error: errorText(err),
    })
  }
  return 'sent'
}
