// The daily check: for each brief with the switch on, close a pending draft
// that no longer fits, mail an approval email that never went, and otherwise
// draft the next round when cronDecision says so. Nothing is applied, no
// conversation is started and no maker is emailed; the only mail goes to the
// brief's owners, or to NOTIFICATION_EMAILS when it has none (through
// draftRound and sendApprovalEmail).
// Spec: docs/superpowers/specs/2026-12-03-round-draft-approve-design.md, section 3.
import type { DocumentData, Firestore } from 'firebase-admin/firestore'
import { buildPrepForProject } from '@/lib/agent/prep-server'
import type { CuratorClient } from './curator'
import { draftRound } from './draft'
import { closeUnfitPending } from './pending'
import { sendApprovalEmail } from './send-approval'
import { cronDecision } from './trigger'
import type { RoundDraft } from './types'

// No new brief is started past this point. The curator call can run up to its
// 240-second timeout (CURATOR_TIMEOUT_MS) and the route is killed at 300
// seconds, so only a draft started before about 45 seconds (300 minus 240,
// minus the prep and the writes) is sure to finish or fail cleanly. In effect
// one draft a run; later briefs wait for the next morning.
export const CRON_BUDGET_MS = 45 * 1000

// A send claim with no `sent_at` younger than this is a send still in
// progress (another run between its claim and its send). Older, the send died
// midway: the email is mailed once more, and after that one resend only
// reported (`round_draft_email_stuck`).
export const EMAIL_RESEND_AFTER_MS = 15 * 60 * 1000

export interface RoundCronSummary {
  checked: number // briefs with the switch on
  drafted: number // draftRound answered with a pending draft that is not reused
  failed: number // draftRound stored a failed draft
  // Also counts a fresh pending draft that was left waiting, whether or not
  // its approval email was mailed in this run (that mail counts in `emailed`).
  skipped: number
  emailed: number // approval emails only, that had never gone and went now
  failure_emailed: number // failure emails that really went (draftRound sends them); not in `emailed`
  errors: number // briefs whose check threw
  deferred: number // briefs not reached within CRON_BUDGET_MS
}

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...fields }))

// One brief at a time, in the order the query returns them.
export async function runRoundDraftsCron(
  db: Firestore,
  opts: { now: Date; client: CuratorClient; elapsedMs?: () => number }
): Promise<RoundCronSummary> {
  const started = Date.now()
  const elapsedMs = opts.elapsedMs ?? (() => Date.now() - started)

  const summary: RoundCronSummary = {
    checked: 0,
    drafted: 0,
    failed: 0,
    skipped: 0,
    emailed: 0,
    failure_emailed: 0,
    errors: 0,
    deferred: 0,
  }

  // Only `true` turns the check on; absent or any other value is off.
  const snap = await db.collection('projects').where('round_autodraft', '==', true).get()
  summary.checked = snap.docs.length

  const deferredIds: string[] = []
  for (const doc of snap.docs) {
    if (deferredIds.length > 0 || elapsedMs() > CRON_BUDGET_MS) {
      deferredIds.push(doc.id)
      continue
    }
    // One brief that throws must not stop the others.
    try {
      await checkProject(db, doc.id, opts, summary)
    } catch (err) {
      summary.errors++
      log('round_cron_project_failed', {
        project_id: doc.id,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  if (deferredIds.length > 0) {
    summary.deferred = deferredIds.length
    log('round_cron_deferred', { count: deferredIds.length, project_ids: deferredIds })
  }
  return summary
}

// The check for one brief. Adds to `summary` as it goes.
async function checkProject(
  db: Firestore,
  projectId: string,
  opts: { now: Date; client: CuratorClient },
  summary: RoundCronSummary
) {
  const { now } = opts
  const skip = (reason: string) => {
    summary.skipped++
    log('round_draft_skipped', { project_id: projectId, reason })
  }

  // Read the project now, not from the query at the start of the run: a brief
  // reached minutes later may have had a call since (a press, or the other run
  // of a duplicate cron delivery), and cronDecision must see it.
  const projectSnap = await db.collection('projects').doc(projectId).get()
  if (!projectSnap.exists) {
    skip('not_found')
    return
  }
  const project = projectSnap.data() as DocumentData
  if (project.round_autodraft !== true) {
    skip('switch_off')
    return
  }

  // The prep's stamp is the live state the pending draft is checked against.
  const prep = await buildPrepForProject(db, projectId)
  const pending = await closeUnfitPending(
    db,
    projectId,
    {
      briefVersion: prep.stamp.brief_version,
      unfoldedNoteIds: prep.stamp.note_ids,
      payloadPastedAt: (project.payload_pasted_at as string | undefined) ?? null,
    },
    now
  )

  // A draft that still fits waits for the owner. Mail its approval email if it
  // never went. A young claim with no send is a send in progress and is left
  // alone. An old one means a send died midway: it may or may not have gone
  // out, and a lost email is worse than a second one (Approve is safe to press
  // twice), so it is mailed once more. After that resend it is only reported.
  if (pending === 'fresh') {
    const draftId = project.round_draft_pending_id as string | null | undefined
    const draftSnap = draftId ? await db.collection('round_drafts').doc(draftId).get() : null
    const email = draftSnap?.exists ? (draftSnap.data() as RoundDraft).email : null
    if (draftId && email && !email.sent_at) {
      if (email.send_claimed_at) {
        const claimAgeMs = now.getTime() - new Date(email.send_claimed_at).getTime()
        if (claimAgeMs > EMAIL_RESEND_AFTER_MS) {
          if (email.resend_claimed_at) {
            log('round_draft_email_stuck', { project_id: projectId, draft_id: draftId })
          } else {
            const resent = await sendApprovalEmail(db, draftId, now, {
              resendClaimOlderThanMs: EMAIL_RESEND_AFTER_MS,
            })
            if (resent === 'sent') summary.emailed++
          }
        }
      } else if ((await sendApprovalEmail(db, draftId, now)) === 'sent') {
        summary.emailed++
      }
    }
  }

  // A draft that was stale, expired or an approve that died has just been
  // closed: for the decision there is no draft waiting.
  const decision = cronDecision(
    {
      pending: pending === 'fresh' || pending === 'applying' ? pending : 'none',
      project,
      stamp: prep.stamp,
    },
    now
  )
  if (!decision.draft) {
    skip(decision.reason)
    return
  }

  const result = await draftRound(db, projectId, { trigger: 'cron', now, client: opts.client })
  if (result.status === 200 && result.body.state === 'failed') {
    summary.failed++
    if (result.body.failure_emailed === true) summary.failure_emailed++
  } else if (result.status === 200 && result.body.state === 'pending' && !result.body.reused) {
    summary.drafted++
  } else if (result.status === 429) {
    // draftRound has already logged its round_draft_skipped line: called_today
    // (another run took today's slot first) or daily_cap.
    summary.skipped++
  } else if (result.status === 200 && result.body.reused) {
    // A draft made between our check and draftRound's: it waits for the owner.
    skip('reused')
  } else if (result.status === 404) {
    // The project went between our read and draftRound's. Same reason as the
    // check at the top, so one grep finds both.
    skip('not_found')
  } else {
    // 409 in_progress (another draft or an approve is running).
    skip(typeof result.body.error === 'string' ? result.body.error : `status_${result.status}`)
  }
}
