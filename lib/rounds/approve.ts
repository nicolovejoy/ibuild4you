// Applies a pending round draft when an owner approves it: claim the draft,
// check it still fits the live brief, then run what the Brief tab's one-press
// import runs, in the same order, through the same lib functions the routes
// call (nothing is copied from a route). Memory files are written last, and
// only when the brief was saved here.
// Spec: docs/superpowers/specs/2026-12-03-round-draft-approve-design.md, section 6.
import type { Firestore } from 'firebase-admin/firestore'
import { applyBriefPaste } from '@/lib/brief/apply-paste'
import { applyProjectConfig } from '@/lib/projects/apply-config'
import { refreshPrepNudge } from '@/lib/agent/prep-refresh'
import { startSession } from '@/lib/sessions/start'
import { emailMakers } from '@/lib/email/email-makers'
import { followUpMatchesImport } from '@/lib/builder/import-follow-up'
import { parseNextConvoPayload } from '@/lib/api/import-payload'
import { getLatestBriefDoc } from '@/lib/api/latest-brief'
import { listUnfoldedNotes } from '@/lib/api/brief-notes'
import { draftFreshness } from './freshness'
import { writeCuratorMemory } from './memory'
import { APPROVE_CLAIM_MS, claimExpired, interruptedClose } from './claim'
import type { BriefContent } from '@/lib/types'
import type { MemoryName, RoundDraft, RoundResult } from './types'

// Kept exported from here, where the claim is taken; it lives in claim.ts.
export { APPROVE_CLAIM_MS }

// How long the start waits for the prep refresh. It is a model call with the
// SDK's long defaults, inside a function Vercel stops at 100 seconds, after the
// brief is saved: past this, the email falls back to the template.
export const PREP_REFRESH_TIMEOUT_MS = 20_000

export type ApproveResult = { status: 200 | 404 | 409; body: Record<string, unknown> }

// What every step after the claim needs.
type Ctx = {
  db: Firestore
  draftId: string
  projectId: string
  now: Date
  sender: string | null
  // The claim's `applying_at`, which tells this call's claim from a later one.
  claimedAt: string
}

// What the brief paste carries: a patch (the usual round) or a whole brief (a
// rewrite round, drafted when the brief is over its budget).
type BriefInput = { patch: Record<string, unknown> } | { content: BriefContent }

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...fields }))

// Waits for `work` at most `ms`, then goes on; a rejection within `ms` is
// thrown to the caller. Promise.race subscribes to `work`, so a rejection
// after `ms` is handled there and never becomes an unhandled rejection. The
// timer is cleared when `work` settles first, so it does not hold the function open.
async function withinTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([work, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))])
  } finally {
    clearTimeout(timer)
  }
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

// The caller has checked that `approverEmail` belongs to an owner of the draft's project.
export async function approveRound(
  db: Firestore,
  draftId: string,
  opts: { now: Date; approverEmail: string | null }
): Promise<ApproveResult> {
  const claim = await claimDraft(db, draftId, opts)
  if ('answer' in claim) {
    // Logged here, not in the transaction body: a retried transaction would log twice.
    if (claim.interruptedProjectId) {
      log('round_approve_failed', {
        project_id: claim.interruptedProjectId,
        draft_id: draftId,
        code: 'interrupted',
      })
    }
    return claim.answer
  }

  const draft = claim.draft
  const ctx: Ctx = {
    db,
    draftId,
    projectId: draft.project_id,
    now: opts.now,
    sender: opts.approverEmail,
    claimedAt: opts.now.toISOString(),
  }

  // Steps 2 and 3 only read. A throw here comes before anything was saved,
  // so the claim is released rather than the draft closed.
  let ready: Awaited<ReturnType<typeof readAndParse>>
  try {
    ready = await readAndParse(ctx, draft)
  } catch (err) {
    return releaseClaim(ctx, errorText(err))
  }
  if (ready.kind === 'stale' || ready.kind === 'expired') return closeStale(ctx, ready.kind)
  if (ready.kind === 'invalid') return closeFailed(ctx, 'invalid_payload', ready.message)
  const { brief, projectUpdate } = ready

  // The reads may have run past the claim's time, and another call may have
  // closed the draft meanwhile. Save nothing then.
  // A throw here comes before anything was saved too: release, as above.
  let lost: ApproveResult | null
  try {
    lost = await claimLost(ctx)
  } catch (err) {
    return releaseClaim(ctx, errorText(err))
  }
  if (lost) return lost

  // Step 4.
  const saved = await saveBrief(ctx, draft, brief)
  if (saved.kind === 'stale') return closeStale(ctx, 'stale')
  if (saved.kind === 'failed') return closeFailed(ctx, saved.code, saved.message)

  // Steps 5 to 9. From here the brief is saved and the draft ends `applied`,
  // whatever fails after it.
  const result = await runAfterSave(ctx, draft, saved.version, projectUpdate)
  await finishApplied(ctx, result)
  return { status: 200, body: { draft_id: draftId, state: 'applied', result } }
}

// Step 1. One transaction on the draft. Returns the answer to give straight
// away, or the draft this call now holds the claim on.
async function claimDraft(
  db: Firestore,
  draftId: string,
  opts: { now: Date; approverEmail: string | null }
): Promise<{ answer: ApproveResult; interruptedProjectId?: string } | { draft: RoundDraft }> {
  const draftRef = db.collection('round_drafts').doc(draftId)
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(draftRef)
    if (!snap.exists) return { answer: { status: 404, body: { error: 'Not found' } } }
    const draft = snap.data() as RoundDraft

    if (draft.state === 'applied') {
      return {
        answer: {
          status: 200,
          body: { draft_id: draftId, state: 'applied', result: draft.result },
        },
      }
    }

    if (draft.state === 'applying') {
      if (!claimExpired(draft, opts.now)) {
        return { answer: { status: 409, body: { error: 'in_progress' } } }
      }
      // An approve that died midway: closed, never run again (claim.ts).
      const projectRef = db.collection('projects').doc(draft.project_id)
      const projectSnap = await tx.get(projectRef)
      const close = interruptedClose()
      tx.update(draftRef, close)
      if (projectSnap.exists && projectSnap.data()?.round_draft_pending_id === draftId) {
        tx.update(projectRef, { round_draft_pending_id: null })
      }
      return {
        answer: { status: 409, body: { error: 'apply_failed', ...close.apply_error } },
        interruptedProjectId: draft.project_id,
      }
    }

    if (draft.state !== 'pending') return { answer: notPending(draft) }

    // The pointer stays set while the draft is `applying`.
    tx.update(draftRef, {
      state: 'applying',
      applying_at: opts.now.toISOString(),
      approved_by: opts.approverEmail,
    })
    return { draft }
  })
}

// The answer for a draft that is not (or no longer) this call's to apply.
function notPending(draft: RoundDraft): ApproveResult {
  const body: Record<string, unknown> = { error: 'not_pending', state: draft.state }
  if (draft.apply_error) body.apply_error = draft.apply_error
  return { status: 409, body }
}

// True while the draft is still `applying` under this call's own claim.
function holdsClaim(ctx: Ctx, draft: RoundDraft | undefined): draft is RoundDraft {
  return draft?.state === 'applying' && draft.applying_at === ctx.claimedAt
}

// The answer once this call no longer holds its claim: the draft's state now,
// or 404 if it is gone.
function lostClaimAnswer(draft: RoundDraft | undefined): ApproveResult {
  return draft ? notPending(draft) : { status: 404, body: { error: 'Not found' } }
}

// Null while this call still holds its claim; otherwise the answer to give.
async function claimLost(ctx: Ctx): Promise<ApproveResult | null> {
  const draftRef = ctx.db.collection('round_drafts').doc(ctx.draftId)
  return ctx.db.runTransaction(async (tx) => {
    const draft = (await tx.get(draftRef)).data() as RoundDraft | undefined
    return holdsClaim(ctx, draft) ? null : lostClaimAnswer(draft)
  })
}

// Step 2. Read as draftRound reads it: the latest brief version, its unfolded
// notes and the project's payload_pasted_at.
async function readFreshness(ctx: Ctx, draft: RoundDraft) {
  const briefDoc = await getLatestBriefDoc(ctx.db, ctx.projectId)
  const briefVersion = briefDoc ? (briefDoc.data().version as number) || 0 : 0
  const notes = briefDoc ? await listUnfoldedNotes(ctx.db, briefDoc.id) : []
  const projectSnap = await ctx.db.collection('projects').doc(ctx.projectId).get()
  const payloadPastedAt =
    (projectSnap.data()?.payload_pasted_at as string | null | undefined) ?? null
  return draftFreshness(
    draft,
    { briefVersion, unfoldedNoteIds: notes.map((n) => n.id), payloadPastedAt },
    ctx.now
  )
}

// Steps 2 and 3: freshness, then the payload. Reads only; nothing is written.
async function readAndParse(
  ctx: Ctx,
  draft: RoundDraft
): Promise<
  | { kind: 'stale' }
  | { kind: 'expired' }
  | { kind: 'invalid'; message: string }
  | { kind: 'ready'; brief: BriefInput; projectUpdate: Record<string, unknown> }
> {
  const freshness = await readFreshness(ctx, draft)
  if (freshness !== 'fresh') return { kind: freshness }

  const parsed = parseNextConvoPayload(draft.payload)
  if (!parsed.ok) return { kind: 'invalid', message: parsed.error }
  // `patch` is the usual round; `multi` is a rewrite round, whose payload
  // carries a whole `brief`. A bare brief with no payload type stays refused.
  if (parsed.value.mode === 'patch') {
    return {
      kind: 'ready',
      brief: { patch: parsed.value.patch },
      projectUpdate: parsed.value.projectUpdate,
    }
  }
  if (parsed.value.mode === 'multi') {
    return {
      kind: 'ready',
      brief: { content: parsed.value.brief },
      projectUpdate: parsed.value.projectUpdate,
    }
  }
  return {
    kind: 'invalid',
    message: `The payload is a "${parsed.value.mode}" round, not a brief_patch.`,
  }
}

// Step 4. The brief paste, exactly as the Brief tab sends it, with the
// draft's own stamp and no force. A whole brief goes in as `content`; the
// paste keeps locked decisions either way.
async function saveBrief(
  ctx: Ctx,
  draft: RoundDraft,
  brief: BriefInput
): Promise<
  | { kind: 'saved'; version: number }
  | { kind: 'stale' }
  | { kind: 'failed'; code: string; message: string }
> {
  try {
    const res = await applyBriefPaste(ctx.db, ctx.projectId, {
      ...brief,
      prep_stamp: draft.stamp,
      force: false,
    })
    if (res.ok) return { kind: 'saved', version: res.body.version as number }
    // The brief moved between the freshness read and the paste.
    if (res.status === 409 && res.body.error === 'stale_prep') return { kind: 'stale' }
    const code = typeof res.body.error === 'string' ? res.body.error : 'paste_refused'
    return { kind: 'failed', code, message: `The brief paste was refused: ${code}.` }
  } catch (err) {
    return { kind: 'failed', code: 'paste_threw', message: errorText(err) }
  }
}

// Steps 5 to 8. Every failure here is recorded in the result and stops only
// the steps that depend on it; the brief stays saved.
async function runAfterSave(
  ctx: Ctx,
  draft: RoundDraft,
  briefVersion: number,
  projectUpdate: Record<string, unknown>
): Promise<RoundResult> {
  const result: RoundResult = {
    brief_version: briefVersion,
    import_applied: null,
    step: 'none',
    failed_step: null,
    failed_message: null,
    session_number: null,
    welcome_posted: null,
    emailed_to: [],
    suppressed: false,
    memory_written: [],
  }

  const config = await importConfig(ctx, briefVersion, projectUpdate)
  if (config.ok) {
    result.import_applied = config.importApplied
    await runNextStep(ctx, draft, result)
  } else {
    result.failed_step = 'config'
    result.failed_message = config.message
  }

  // Step 7.
  if (result.failed_step) {
    log('round_followup_failed', {
      project_id: ctx.projectId,
      draft_id: ctx.draftId,
      step: result.failed_step,
      message: result.failed_message,
    })
  }

  result.memory_written = await writeMemory(ctx, draft)
  return result
}

// Step 5. The payload's config plus the paste stamp, in one project update.
// Its answer says what the import did to the open conversation.
async function importConfig(
  ctx: Ctx,
  briefVersion: number,
  projectUpdate: Record<string, unknown>
): Promise<
  { ok: true; importApplied: RoundResult['import_applied'] } | { ok: false; message: string }
> {
  try {
    const res = await applyProjectConfig(ctx.db, ctx.projectId, {
      ...projectUpdate,
      payload_pasted_at: ctx.now.toISOString(),
      payload_pasted_version: briefVersion,
    })
    if (!res.ok) return { ok: false, message: String(res.body.error ?? 'refused') }
    const applied = res.body.import_applied
    return {
      ok: true,
      importApplied:
        applied === 'no_session' || applied === 'maker_replied' || applied === 'applied'
          ? applied
          : null,
    }
  } catch (err) {
    return { ok: false, message: errorText(err) }
  }
}

// Step 6. The draft's next step runs only when the import's answer agrees
// with it, as on the Brief tab; otherwise the builder decides on Conversations.
async function runNextStep(ctx: Ctx, draft: RoundDraft, result: RoundResult) {
  const next = draft.next_step
  if (!next) return
  const followUp = { kind: next.kind, sessionNumber: next.conversation_number, names: '' }
  if (!followUpMatchesImport(followUp, result.import_applied)) return

  if (next.kind === 'remind') {
    result.step = 'remind'
    await sendEmail(ctx, 'reminder', result)
    return
  }

  result.step = 'start'
  // The nudge email takes its text from the prep; refresh it from the payload
  // just imported. A failure is ignored, as the page ignores it: the email
  // falls back to the template. A refresh slower than PREP_REFRESH_TIMEOUT_MS
  // is given up and counts as a failure.
  try {
    await withinTimeout(
      refreshPrepNudge(ctx.db, ctx.projectId, { force: false }),
      PREP_REFRESH_TIMEOUT_MS
    )
  } catch {
    // Ignored on purpose, see above.
  }

  try {
    const started = await startSession(ctx.db, ctx.projectId, ctx.now.toISOString())
    if (!started.ok) {
      result.failed_step = 'start'
      result.failed_message = String(started.body.error ?? 'refused')
      return
    }
    result.session_number = started.body.session_number as number
    result.welcome_posted = started.welcomePosted
  } catch (err) {
    result.failed_step = 'start'
    result.failed_message = errorText(err)
    return
  }

  // Bookkeeping for the dashboard, as the page sends it. A refusal or a throw
  // is logged; the email goes out regardless, the conversation being started.
  let activityError: string | null = null
  try {
    const res = await applyProjectConfig(ctx.db, ctx.projectId, {
      last_builder_activity_at: ctx.now.toISOString(),
    })
    if (!res.ok) activityError = String(res.body.error ?? 'refused')
  } catch (err) {
    activityError = errorText(err)
  }
  if (activityError !== null) {
    log('round_followup_failed', {
      project_id: ctx.projectId,
      draft_id: ctx.draftId,
      step: 'activity',
      message: activityError,
    })
  }

  await sendEmail(ctx, 'nudge', result)
}

// The maker email. Reply-To and BCC are the approving owner's address.
async function sendEmail(ctx: Ctx, kind: 'nudge' | 'reminder', result: RoundResult) {
  try {
    const res = await emailMakers(ctx.db, ctx.projectId, kind, { sender: ctx.sender })
    if (!res.ok) {
      result.failed_step = 'email'
      result.failed_message = String(res.body.error ?? 'refused')
      return
    }
    result.emailed_to = (res.body.to as string[] | undefined) ?? []
    result.suppressed = res.body.suppressed === true
  } catch (err) {
    result.failed_step = 'email'
    result.failed_message = errorText(err)
  }
}

// Step 8. One file at a time; a file that fails is logged and left out.
async function writeMemory(ctx: Ctx, draft: RoundDraft): Promise<MemoryName[]> {
  const written: MemoryName[] = []
  for (const update of draft.memory_updates ?? []) {
    try {
      await writeCuratorMemory(
        ctx.db,
        ctx.projectId,
        update.file,
        update.text,
        'curator',
        ctx.now.toISOString()
      )
      written.push(update.file)
    } catch (err) {
      log('round_memory_write_failed', {
        project_id: ctx.projectId,
        draft_id: ctx.draftId,
        file: update.file,
        error: errorText(err),
      })
    }
  }
  return written
}

// Step 9. The brief is saved, so the write that records it is tried twice.
// If both fail, the whole result goes to the log, where it can be recovered.
async function finishApplied(ctx: Ctx, result: RoundResult) {
  try {
    await closeDraft(ctx, { state: 'applied', result })
  } catch {
    try {
      await closeDraft(ctx, { state: 'applied', result })
    } catch (err) {
      log('round_approve_failed', {
        project_id: ctx.projectId,
        draft_id: ctx.draftId,
        code: 'close_failed',
        message: errorText(err),
        result,
      })
      throw err
    }
  }
  log('round_approve_applied', {
    project_id: ctx.projectId,
    draft_id: ctx.draftId,
    brief_version: result.brief_version,
    import_applied: result.import_applied,
    step: result.step,
    // The conversation this approve started, and whether it opens with a
    // welcome. `import_applied` is about the conversation that was open before.
    session_number: result.session_number,
    welcome_posted: result.welcome_posted ?? null,
  })
}

// Steps 2 and 4: the draft no longer fits the live brief. Nothing was saved.
async function closeStale(ctx: Ctx, state: 'stale' | 'expired'): Promise<ApproveResult> {
  await closeDraft(ctx, { state })
  log('round_approve_stale', { project_id: ctx.projectId, draft_id: ctx.draftId, state })
  return state === 'stale'
    ? { status: 409, body: { error: 'stale' } }
    : { status: 409, body: { error: 'not_pending', state } }
}

// Steps 2 and 3 threw. Unlike every other failure this does not close the
// draft: nothing was saved, and a failed read is most likely transient, so the
// draft goes back to `pending` (pointer kept) and a later approve can run it.
// Only this call's own claim is released.
async function releaseClaim(ctx: Ctx, message: string): Promise<ApproveResult> {
  const draftRef = ctx.db.collection('round_drafts').doc(ctx.draftId)
  let lost: ApproveResult | null
  try {
    // Null when released; otherwise the answer for the draft as it now is.
    lost = await ctx.db.runTransaction(async (tx) => {
      const draft = (await tx.get(draftRef)).data() as RoundDraft | undefined
      if (!holdsClaim(ctx, draft)) return lostClaimAnswer(draft)
      tx.update(draftRef, { state: 'pending', applying_at: null, approved_by: null })
      return null
    })
  } catch (err) {
    log('round_approve_failed', {
      project_id: ctx.projectId,
      draft_id: ctx.draftId,
      code: 'release_failed',
      message: errorText(err),
    })
    throw err
  }
  // The claim had run out and another call closed the draft: say what it is now.
  if (lost) return lost
  log('round_approve_failed', {
    project_id: ctx.projectId,
    draft_id: ctx.draftId,
    code: 'read_failed',
    message,
  })
  return { status: 409, body: { error: 'apply_failed', code: 'read_failed', message } }
}

// Steps 3 and 4: nothing was saved.
async function closeFailed(ctx: Ctx, code: string, message: string): Promise<ApproveResult> {
  await closeDraft(ctx, { state: 'apply_failed', apply_error: { code, message } })
  log('round_approve_failed', { project_id: ctx.projectId, draft_id: ctx.draftId, code })
  return { status: 409, body: { error: 'apply_failed', code, message } }
}

// Takes the draft out of `applying` for good and clears the project's pointer
// in the same write. A transaction rather than a batch, so the pointer is
// cleared only while it still names this draft: a new draft made meanwhile
// keeps its own pointer.
async function closeDraft(ctx: Ctx, patch: Record<string, unknown>) {
  const draftRef = ctx.db.collection('round_drafts').doc(ctx.draftId)
  const projectRef = ctx.db.collection('projects').doc(ctx.projectId)
  await ctx.db.runTransaction(async (tx) => {
    const projectSnap = await tx.get(projectRef)
    tx.update(draftRef, patch)
    if (projectSnap.exists && projectSnap.data()?.round_draft_pending_id === ctx.draftId) {
      tx.update(projectRef, { round_draft_pending_id: null })
    }
  })
}
