import { sendMakerEmail } from '@/lib/email/send-maker-email'
import { textToEmailHtml } from '@/lib/email/html'
import { getServerShareLink } from '@/lib/url'
import { ensureInviteResetLink } from '@/lib/auth/ensure-invite-account'
import { outboundCopyFor } from '@/lib/email/outbound-copy'
import { normalizeEmail } from '@/lib/email/normalize'

export type EmailKind = 'invite' | 'nudge' | 'reminder'

// One outbound email target.
type Recipient = {
  email: string
}

// Emails the maker(s) of a project directly via Resend (invite / new-conversation
// nudge / reminder). Shared by POST /api/projects/[id]/email and the round
// approval. The caller has already checked the role and the kind, and parsed the
// note and the single-recipient filter; `sender` is the signed-in builder's
// address (BCC + Reply-To, so a maker who replies reaches a human), or null. The
// result says what to send back, and the route maps it 1:1 to a JSON response.
// The Resend transport itself is lib/email/send-maker-email.ts.
// Bodies/subjects come from lib/email/outbound-copy in the brief's language, so
// the email matches what the builder sees in the UI and a French maker reads
// French. Invite fans out to every active maker on the brief (#115), one email
// per person (each carries its own fresh password-setup link); nudge is ONE
// email addressed to all active makers; reminder stays a single send to the
// requester (the cron path owns multi-recipient reminders if we ever want them).

export type EmailMakersResult =
  | { ok: true; status: 200; body: Record<string, unknown> }
  | { ok: false; status: 400 | 404; body: Record<string, unknown> }

export async function emailMakers(
  db: FirebaseFirestore.Firestore,
  projectId: string,
  kind: EmailKind,
  {
    note,
    onlyTo,
    sender,
  }: { note?: string; onlyTo?: string | null; sender?: string | null }
): Promise<EmailMakersResult> {
  const projectDoc = await db.collection('projects').doc(projectId).get()
  if (!projectDoc.exists) {
    return { ok: false, status: 404, body: { error: 'Not found' } }
  }
  const project = projectDoc.data()!

  const requesterEmail = (project.requester_email as string | undefined)?.trim()

  // Resolve who gets this email.
  let recipients: Recipient[]
  if (kind === 'reminder') {
    recipients = requesterEmail ? [{ email: requesterEmail }] : []
  } else {
    // Every active maker membership; briefs that predate participants[] may
    // have no member rows, so fall back to the legacy requester_email.
    const makerSnap = await db
      .collection('project_members')
      .where('project_id', '==', projectId)
      .where('role', '==', 'maker')
      .get()
    recipients = makerSnap.docs
      .filter((doc) => !doc.data().removed_at)
      .map((doc) => ({ email: ((doc.data().email as string) || '').trim() }))
      .filter((r) => r.email)
    if (recipients.length === 0 && requesterEmail) {
      recipients = [{ email: requesterEmail }]
    }
  }
  if (onlyTo) {
    recipients = recipients.filter((r) => normalizeEmail(r.email) === onlyTo)
    if (recipients.length === 0) {
      return {
        ok: false,
        status: 400,
        body: { error: 'That person is not an active maker on this brief.' },
      }
    }
  }
  if (recipients.length === 0) {
    return {
      ok: false,
      status: 400,
      body: { error: 'This brief has no maker email to send to. Add one first.' },
    }
  }

  const projectTitle = (project.title as string) || 'your brief'
  const shareLink = getServerShareLink((project.slug as string) || projectId)
  const oc = outboundCopyFor(project.language)
  const now = new Date().toISOString()
  // In the HTML part the share link reads as words, not the bare URL: a body
  // that is mostly a link is scored as spam (2026-11-21).
  const linkLabels = { [shareLink]: oc.linkLabel(projectTitle) }

  let subject: string
  // The nudge/reminder body is the same for everyone; the invite body is
  // per-recipient (their own password-setup link), built inside the send loop.
  let sharedText: string | null = null

  if (kind === 'invite') {
    subject = oc.subject.invite(projectTitle)
  } else if (kind === 'nudge') {
    subject = oc.subject.nudge(projectTitle)
    // Precedence: a saved nudge_message override wins verbatim; else the AI-prepped
    // nudge (slice 2); else the static template. The share link is appended the
    // same way in every case so it can't go stale.
    const override = (project.nudge_message as string | undefined)?.trim()
    const prepped = (project.prep_nudge as string | undefined)?.trim()
    const bodyText = override || prepped
    sharedText = bodyText
      ? [bodyText, '', shareLink].join('\n')
      : oc.nudge.body({
          projectTitle,
          shareLink,
          note,
          sessionMode: project.session_mode as 'discover' | 'converge' | undefined,
        })
  } else {
    subject = oc.subject.reminder(projectTitle)
    sharedText = oc.nudge.reminder({
      firstName: (project.requester_first_name as string | undefined) || null,
      sessionNumber: (project.session_count as number | undefined) ?? null,
      projectTitle,
      shareLink,
      // Reply-To is the builder who sends this, so a reply reaches a person.
      canReply: !!sender,
    })
  }

  // On preview/dev, don't email real makers while testing. Only actually send to
  // an allowlist (any @ibuild4you.com address + Nico's own); for everyone else
  // the session/activity still updates but the real send is suppressed.
  const isProd = process.env.VERCEL_ENV === 'production'
  const allowlisted = (email: string) =>
    email.endsWith('@ibuild4you.com') ||
    normalizeEmail(email) === 'nlovejoy@me.com'

  const results: Array<{ to: string; emailId: string; suppressed: boolean }> = []
  if (kind === 'invite') {
    // Invite stays one email per person — each body carries that person's own
    // password-setup link.
    for (const r of recipients) {
      // Garm consumer plan Phase 1 / PR A: mint fresh each send (not at
      // creation time) so the link is never stale by the time it's actually
      // delivered — reset links expire, invites can sit unsent for a while.
      const resetLink = await ensureInviteResetLink(r.email)
      const text = oc.invite.body({ projectTitle, shareLink, resetLink })

      const suppressed = !isProd && !allowlisted(r.email)
      let emailId = 'suppressed'
      if (!suppressed) {
        ;({ emailId } = await sendMakerEmail({
          to: r.email,
          bcc: sender ? [sender] : undefined,
          replyTo: sender || undefined,
          subject,
          text,
          html: textToEmailHtml(text, { linkLabels }),
        }))
      }
      results.push({ to: r.email, emailId, suppressed })
    }
  } else {
    // Nudge/reminder: ONE email addressed to everyone. Separate per-person
    // copies of the same body read as a mail-merge bug (both said "Hey Matt";
    // Nico 2026-07-11), and a shared To: lets the makers see each other.
    const deliverable = recipients.filter((r) => isProd || allowlisted(r.email))
    let emailId = 'suppressed'
    if (deliverable.length > 0) {
      ;({ emailId } = await sendMakerEmail({
        to: deliverable.map((r) => r.email),
        bcc: sender ? [sender] : undefined,
        replyTo: sender || undefined,
        subject,
        text: sharedText!,
        html: textToEmailHtml(sharedText!, { linkLabels }),
      }))
    }
    for (const r of recipients) {
      const suppressed = !deliverable.includes(r)
      results.push({ to: r.email, emailId: suppressed ? 'suppressed' : emailId, suppressed })
    }
  }

  for (const r of results) {
    console.log(
      JSON.stringify({
        event: 'maker_email_sent',
        project_id: projectId,
        kind,
        to: r.to,
        email_id: r.emailId,
        suppressed: r.suppressed,
        by: sender,
      })
    )
  }

  // Stamp activity so the dashboard reflects the outbound touch.
  const update: Record<string, unknown> = { updated_at: now }
  if (kind === 'invite') {
    update.shared_at = now
  } else {
    // Record the reminder only when an email really went out. When every
    // recipient was suppressed (preview), nothing was sent, so no reminder is
    // recorded: not the time, the method or the addresses.
    const delivered = results.filter((r) => !r.suppressed).map((r) => r.to)
    if (delivered.length > 0) {
      update.last_nudged_at = now
      update.last_nudge_emailed_at = now
      update.last_nudged_method = 'email'
      update.last_nudged_to = delivered
    }
  }
  await projectDoc.ref.update(update)

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      results,
      to: results.map((r) => r.to),
      // true only when nothing actually went out (the all-suppressed preview case)
      suppressed: results.every((r) => r.suppressed),
    },
  }
}
