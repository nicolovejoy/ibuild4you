// Drafts a brief's next round: reserve a call slot, build the prep, ask the
// curator, check its answer the way a paste would be checked, and store the
// result as a `round_drafts` document. A pending draft also stores its approval
// email, which is then sent to the owners. Nothing is applied to the brief here
// and no memory file is written; the owner approves a pending draft later.
// Spec: docs/superpowers/specs/2026-12-03-round-draft-approve-design.md
import type { DocumentData, DocumentReference, Firestore } from 'firebase-admin/firestore'
import { listUnfoldedNotes } from '@/lib/api/brief-notes'
import { getLatestBriefDoc } from '@/lib/api/latest-brief'
import { buildPrepForProject, type ServerPrep } from '@/lib/agent/prep-server'
import { settledRiskTexts } from '@/lib/brief/removed'
import { makerAnsweredAt } from '@/lib/projects/maker-answered'
import { makerAnsweredOpening, type ReplyCheckMessage } from '@/lib/sessions/maker-replied'
import { listVisibleSessions } from '@/lib/sessions/list'
import type { AnthropicUsage } from '@/lib/observability/anthropic-pricing'
import type { BriefContent, PrepStamp } from '@/lib/types'
import { buildApprovalEmail } from './approval-email'
import {
  callCurator,
  curatorUserContent,
  CURATOR_MODEL,
  type CuratorClient,
  type CuratorMode,
} from './curator'
import {
  ROUND_DAILY_CALL_CAP,
  RUNNING_LOCK_MS,
  callsToday,
  failedInputKey,
  pacificDay,
} from './budget'
import { pendingFit } from './freshness'
import { readCuratorMemory } from './memory'
import { ownerEmails } from './owners'
import { buildRoundFailureEmail } from './failure-email'
import { sendApprovalEmail } from './send-approval'
import { sendRoundEmail } from './send-email'
import type { RewriteFailSizes, RoundDraft, RoundFailCode, RoundNextStep } from './types'
import { validateSubmission } from './validate'

export type DraftResult = { status: 200 | 404 | 409 | 429; body: Record<string, unknown> }

type DraftOptions = {
  trigger: 'manual' | 'cron'
  now: Date
  client: CuratorClient
  // The pause between store attempts. Tests pass a stub so nothing really waits.
  sleep?: (ms: number) => Promise<void>
}

const ZERO_USAGE: AnthropicUsage = {
  input_tokens: 0,
  output_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}

// The curator call is paid for by the time the draft is stored, so a failed
// store is tried again. The Firestore SDK already retries transient errors
// inside runTransaction; this outer loop only covers an outage that outlasts
// it. The pauses grow (1, 5, then 15 seconds, 21 in all) so that an outage of
// a few seconds does not lose the draft; a store that hangs inside the SDK's
// own retries can still be cut off by the 300-second limit (see the runbook).
// There is no second place to store it: a store that fails four times over 21
// seconds means Firestore is down, and the cost of the loss is one curator call.
export const STORE_RETRY_PAUSES_MS = [1000, 5000, 15000]
export const STORE_ATTEMPTS = STORE_RETRY_PAUSES_MS.length + 1
// Firestore answers these the same way every time, so a retry cannot help:
// INVALID_ARGUMENT, NOT_FOUND (the project was deleted), PERMISSION_DENIED,
// FAILED_PRECONDITION.
const STORE_NO_RETRY_CODES = new Set([3, 5, 7, 9])
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// What a failed attempt carries into its document and its email.
type Failure = {
  code: RoundFailCode
  message: string
  unmatched?: Record<string, string[]>
  // Unset when the failure came before the mode was decided: `no_brief`.
  mode?: CuratorMode
  // Set only for `rewrite_over_budget`.
  sizes?: RewriteFailSizes
  // Set only when the curator was called.
  usage?: AnthropicUsage | null
  costUsd?: number
}

// What step 1 hands on: the project as it read it.
type Reserved = { project: DocumentData }

const log = (event: string, fields: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...fields }))

export async function draftRound(
  db: Firestore,
  projectId: string,
  opts: DraftOptions
): Promise<DraftResult> {
  // Read outside the transaction: these helpers take `db`, not a transaction.
  // They tell us whether a pending draft still fits the live brief.
  const briefDoc = await getLatestBriefDoc(db, projectId)
  const liveVersion = briefDoc ? (briefDoc.data().version as number) || 0 : 0
  const liveNotes = briefDoc ? await listUnfoldedNotes(db, briefDoc.id) : []
  const liveStamp = {
    brief_version: liveVersion,
    note_ids: liveNotes.map((n) => n.id),
    report_ids: [],
  }

  const reserved = await reserveCall(db, projectId, opts.trigger, opts.now, liveStamp)
  if ('result' in reserved) {
    // Logged here, not in the transaction body: a retried transaction would log twice.
    if (reserved.skipped)
      log('round_draft_skipped', { project_id: projectId, reason: reserved.skipped })
    return reserved.result
  }

  // From here the call slot is spent and `round_draft_running_until` is set.
  // Success and failure clear it in their own writes; an unexpected throw
  // clears it here so a press is not locked out for five minutes.
  try {
    return await makeDraft(db, projectId, opts, reserved)
  } catch (err) {
    await clearRunningLock(db, projectId)
    throw err
  }
}

// Step 1. One transaction that reads the project and its pending draft only.
// Returns the answer to give straight away, or the project to go on with.
async function reserveCall(
  db: Firestore,
  projectId: string,
  trigger: DraftOptions['trigger'],
  now: Date,
  liveStamp: Required<PrepStamp>
): Promise<{ result: DraftResult; skipped?: string } | Reserved> {
  const projectRef = db.collection('projects').doc(projectId)
  // Set by the transaction when it closes a dead approve's claim, and logged
  // after it: a retried transaction would log twice.
  let interruptedDraftId: string | null = null
  type Outcome = { result: DraftResult; skipped?: string } | Reserved
  const outcome = await db.runTransaction<Outcome>(async (tx) => {
    interruptedDraftId = null
    const projectSnap = await tx.get(projectRef)
    if (!projectSnap.exists) return { result: { status: 404, body: { error: 'Not found' } } }
    const project = projectSnap.data() as DocumentData

    const pendingId = project.round_draft_pending_id as string | null | undefined
    const pendingRef = pendingId ? db.collection('round_drafts').doc(pendingId) : null
    const pendingSnap = pendingRef ? await tx.get(pendingRef) : null

    const projectPatch: Record<string, unknown> = {}
    if (pendingRef && pendingSnap) {
      const draft = pendingSnap.exists ? (pendingSnap.data() as RoundDraft) : null
      const fit = pendingFit(
        draft,
        {
          briefVersion: liveStamp.brief_version,
          unfoldedNoteIds: liveStamp.note_ids,
          payloadPastedAt: (project.payload_pasted_at as string | undefined) ?? null,
        },
        now
      )
      // An owner's approve is running on it. While its claim holds, leave the
      // draft and its pointer alone and answer as for a draft being made.
      if (fit.outcome === 'applying') {
        return { result: { status: 409, body: { error: 'in_progress' } } }
      }
      if (fit.outcome === 'fresh') {
        return {
          result: { status: 200, body: { draft_id: pendingId, state: 'pending', reused: true } },
        }
      }
      // Stale, expired or interrupted (a dead approve, closed as approve does,
      // never run again): the old draft is done, and a new one is made below.
      if (fit.close) tx.update(pendingRef, fit.close)
      if (fit.outcome === 'interrupted') interruptedDraftId = pendingRef.id
      projectPatch.round_draft_pending_id = null
    }

    const runningUntil = project.round_draft_running_until as string | null | undefined
    if (runningUntil && runningUntil > now.toISOString()) {
      if (Object.keys(projectPatch).length > 0) tx.update(projectRef, projectPatch)
      return { result: { status: 409, body: { error: 'in_progress' } } }
    }

    const spent = callsToday(project, now)
    // The cron makes at most one call per project per Pacific day. The runner
    // checks this before calling, but two deliveries of the same cron event can
    // both pass that check; this one, inside the transaction, lets only the
    // first take the slot. A manual press is held only by the cap below.
    if (trigger === 'cron' && spent > 0) {
      if (Object.keys(projectPatch).length > 0) tx.update(projectRef, projectPatch)
      return { result: { status: 429, body: { error: 'called_today' } }, skipped: 'called_today' }
    }
    if (spent >= ROUND_DAILY_CALL_CAP) {
      if (Object.keys(projectPatch).length > 0) tx.update(projectRef, projectPatch)
      return { result: { status: 429, body: { error: 'daily_cap' } }, skipped: 'daily_cap' }
    }

    tx.update(projectRef, {
      ...projectPatch,
      round_draft_calls_today: { day: pacificDay(now), count: spent + 1 },
      round_draft_last_call_at: now.toISOString(),
      round_draft_running_until: new Date(now.getTime() + RUNNING_LOCK_MS).toISOString(),
    })
    return { project }
  })
  if (interruptedDraftId) {
    log('round_approve_failed', {
      project_id: projectId,
      draft_id: interruptedDraftId,
      code: 'interrupted',
    })
  }
  return outcome
}

// Steps 2 to 5: the prep, the curator, the check, and the stored result.
async function makeDraft(
  db: Firestore,
  projectId: string,
  opts: DraftOptions,
  { project }: Reserved
): Promise<DraftResult> {
  const prep = await buildPrepForProject(db, projectId)
  const ctx: Ctx = { db, projectId, project, prep, trigger: opts.trigger, now: opts.now }

  // A brief with no content stops before any model call. The call slot stays
  // counted: the cap is about attempts.
  if (prep.sizeMode === 'no_brief' || !prep.currentBrief) {
    return recordFailure(ctx, { code: 'no_brief', message: 'The brief has no content to patch.' })
  }
  // A brief over its size budget is not patched: the curator rewrites the whole
  // brief to fit, and the check holds the rewrite to the budget too.
  const mode: CuratorMode = prep.sizeMode === 'over_budget' ? 'rewrite' : 'patch'

  const memory = await readCuratorMemory(db, projectId)
  // Read before the call: anything that throws after it would lose a paid draft.
  const nextStep = await guessNextStep(db, projectId, project, prep)
  // The risks the notes this round folds settle; any other risk the round
  // takes out is listed as dropped.
  const settledRisks = settledRiskTexts(prep.notes, prep.stamp.note_ids)
  const curated = await callCurator({
    client: opts.client,
    projectId,
    memory,
    userContent: curatorUserContent({
      userContent: prep.userContent,
      brief: prep.currentBrief,
      mode,
    }),
    mode,
  })
  if (!curated.ok) {
    return recordFailure(ctx, {
      code: 'model_failed',
      message: curated.message,
      mode,
      usage: curated.usage,
      costUsd: curated.costUsd,
    })
  }

  // The call is paid for. If checking its answer throws, keep the cost as a
  // failed draft instead of losing it to a 500.
  let checked: ReturnType<typeof validateSubmission>
  try {
    // The dry run and the stamp describe the prep's own brief, never a second read.
    checked = validateSubmission({
      input: curated.input,
      stamp: prep.stamp,
      liveBrief: prep.currentBrief,
      liveVersion: prep.stamp.brief_version,
      currentMode: project.session_mode as 'discover' | 'converge' | undefined,
      memory,
      mode,
      settledRisks,
    })
  } catch (err) {
    return recordFailure(ctx, {
      code: 'invalid_payload',
      message: `The answer could not be checked: ${err instanceof Error ? err.message : String(err)}`,
      mode,
      usage: curated.usage,
      costUsd: curated.costUsd,
    })
  }
  if (!checked.ok) {
    return recordFailure(ctx, {
      code: checked.code,
      message: checked.message,
      unmatched: checked.unmatched,
      mode,
      sizes: checked.sizes,
      usage: curated.usage,
      costUsd: curated.costUsd,
    })
  }

  const contestedTopics = contestedLockTopics(prep.currentBrief)
  const draft: RoundDraft = {
    ...draftBase(ctx, curated.usage),
    state: 'pending',
    payload: checked.payload,
    preview_lines: checked.previewLines.map((line) => line.text),
    asked_for: checked.askedFor,
    removed_reasons: checked.removedReasons,
    contested_topics: contestedTopics,
    curator_notes: checked.curatorNotes,
    memory_updates: checked.memory.accepted,
    memory_refused: checked.memory.refused,
    next_step: nextStep,
    model: CURATOR_MODEL,
    cost_usd: curated.costUsd,
    warnings: checked.warnings,
    locks_touched: checked.locksTouched,
    rewrite: checked.rewrite,
  }
  // The id comes first: the email's two links carry it.
  const draftRef = db.collection('round_drafts').doc()
  // The call is paid for. An email that cannot be built is logged and the
  // draft is stored without one.
  try {
    const { subject, text } = buildApprovalEmail({
      draftId: draftRef.id,
      draft,
      project: {
        title: (project.title as string | undefined) ?? '',
        slug: (project.slug as string | undefined) ?? projectId,
        makerFirstName: (project.requester_first_name as string | undefined) ?? null,
        language: (project.language as string | undefined) ?? null,
        sessionMode: (project.session_mode as string | undefined) ?? null,
      },
      contestedTopics,
    })
    // The HTML is not stored: the sender rebuilds it from the text.
    draft.email = { subject, text, sent_at: null }
  } catch (err) {
    draft.email = null
    log('round_draft_email_failed', {
      project_id: projectId,
      draft_id: draftRef.id,
      error: err instanceof Error ? err.message : String(err),
    })
  }
  // The draft and the project's pointer to it change together. The call is
  // paid for, so a failed store is tried again (storePendingDraft).
  await storePendingDraft(db, projectId, draftRef, draft, opts.sleep ?? defaultSleep)
  log('round_draft_created', {
    project_id: projectId,
    draft_id: draftRef.id,
    cost_usd: draft.cost_usd,
    mode,
  })
  // Both triggers. Never throws: a send problem leaves the draft pending with
  // `email.sent_at` null, and the response is the same. The time is read here:
  // `opts.now` was taken before the curator call, so it is the draft's
  // created_at, not when the email went.
  if (draft.email) await sendApprovalEmail(db, draftRef.id, new Date())
  return { status: 200, body: { draft_id: draftRef.id, state: 'pending', reused: false } }
}

// Writes the draft and the project's pointer to it in one transaction, up to
// STORE_ATTEMPTS times. Every attempt writes the same ref. A retry first reads
// the draft: if it exists, an earlier attempt's commit landed (its answer was
// lost), and an owner may already have approved or dismissed it since, so a
// blind write would put it back to pending. A store that fails for good is
// logged with its cost and rethrown.
async function storePendingDraft(
  db: Firestore,
  projectId: string,
  draftRef: DocumentReference,
  draft: RoundDraft,
  sleep: (ms: number) => Promise<void>
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await db.runTransaction(async (tx) => {
        if (attempt > 1) {
          const snap = await tx.get(draftRef)
          if (snap.exists) return
        }
        tx.set(draftRef, draft)
        tx.update(db.collection('projects').doc(projectId), {
          round_draft_pending_id: draftRef.id,
          round_draft_running_until: null,
        })
      })
      if (attempt > 1) {
        log('round_draft_store_retried', {
          project_id: projectId,
          draft_id: draftRef.id,
          attempts: attempt,
        })
      }
      return
    } catch (err) {
      // `?.` so a null or undefined rejection cannot throw here and lose the log line.
      const code = (err as { code?: unknown } | null)?.code
      if (STORE_NO_RETRY_CODES.has(code as number) || attempt === STORE_ATTEMPTS) {
        log('round_draft_store_failed', {
          project_id: projectId,
          draft_id: draftRef.id,
          cost_usd: draft.cost_usd,
          attempts: attempt,
          error: err instanceof Error ? err.message : String(err),
        })
        throw err
      }
      await sleep(STORE_RETRY_PAUSES_MS[attempt - 1])
    }
  }
}

// Topics of the locked decisions a maker has contested and no builder has
// answered yet. The approval email names them.
function contestedLockTopics(brief: BriefContent): string[] {
  return (brief.decisions ?? []).filter((d) => d.locked && d.contested).map((d) => d.topic)
}

// Every failure comes after the prep is built (a prep that throws stores no
// draft), so a failed draft's stamp is always the prep's.
type Ctx = {
  db: Firestore
  projectId: string
  project: DocumentData
  prep: ServerPrep
  trigger: 'manual' | 'cron'
  now: Date
}

// The fields every draft document has, whatever its state. A draft that
// failed leaves the rest empty.
function draftBase(ctx: Ctx, usage: AnthropicUsage | null): RoundDraft {
  return {
    project_id: ctx.projectId,
    state: 'failed',
    created_at: ctx.now.toISOString(),
    trigger: ctx.trigger,
    // The prep's own stamp, built by code. Never the model's.
    stamp: ctx.prep.stamp,
    basis: {
      payload_pasted_at: (ctx.project.payload_pasted_at as string | undefined) ?? null,
      maker_answered_at: makerAnsweredAt(ctx.project),
    },
    payload: '',
    preview_lines: [],
    asked_for: null,
    curator_notes: null,
    memory_updates: [],
    memory_refused: [],
    next_step: null,
    rewrite: null,
    email: null,
    // A draft with no call carries no model and zero usage.
    model: usage ? CURATOR_MODEL : '',
    usage: usage ?? ZERO_USAGE,
    cost_usd: 0,
    warnings: [],
    locks_touched: [],
    result: null,
    error: null,
  }
}

// Step 5. Stores the failed attempt, remembers what it read so the cron does
// not retry the same input, and (cron only) tells the owners.
async function recordFailure(ctx: Ctx, failure: Failure): Promise<DraftResult> {
  const { db, projectId, project, prep } = ctx
  const draft: RoundDraft = {
    ...draftBase(ctx, failure.usage ?? null),
    cost_usd: failure.costUsd ?? 0,
    error: {
      code: failure.code,
      message: failure.message,
      ...(failure.unmatched ? { unmatched: failure.unmatched } : {}),
      ...(failure.sizes ? { sizes: failure.sizes } : {}),
    },
  }
  const draftRef = db.collection('round_drafts').doc()
  await db.runTransaction(async (tx) => {
    tx.set(draftRef, draft)
    tx.update(db.collection('projects').doc(projectId), {
      round_draft_failed_key: failedInputKey({
        briefVersion: prep.stamp.brief_version,
        noteIds: prep.stamp.note_ids,
        reportIds: prep.stamp.report_ids,
        makerAnsweredAt: makerAnsweredAt(project),
        payloadPastedAt: (project.payload_pasted_at as string | undefined) ?? null,
      }),
      round_draft_running_until: null,
    })
  })
  log('round_draft_failed', {
    project_id: projectId,
    draft_id: draftRef.id,
    code: failure.code,
    cost_usd: draft.cost_usd,
    // Left out when not known: a missing number must not read as zero.
    ...(failure.mode ? { mode: failure.mode } : {}),
    ...(failure.sizes ?? {}),
  })
  const mailed =
    ctx.trigger === 'cron' &&
    (await sendFailureEmail(db, projectId, draftRef.id, project, failure)) === 'sent'
  return {
    status: 200,
    body: {
      draft_id: draftRef.id,
      state: 'failed',
      code: failure.code,
      message: failure.message,
      // Only when the mail really went, so the cron can count it.
      ...(mailed ? { failure_emailed: true } : {}),
    },
  }
}

// A send problem is logged and changes nothing: the failed draft is stored and
// the response is the same. The answer says whether the mail really went.
async function sendFailureEmail(
  db: Firestore,
  projectId: string,
  draftId: string,
  project: DocumentData,
  failure: Failure
): Promise<'sent' | 'suppressed' | 'failed'> {
  try {
    const to = await ownerEmails(db, projectId)
    const email = buildRoundFailureEmail({
      projectTitle: (project.title as string | undefined) ?? '',
      slug: (project.slug as string | undefined) ?? projectId,
      code: failure.code,
      message: failure.message,
      unmatched: failure.unmatched,
      sizes: failure.sizes,
    })
    const sent = await sendRoundEmail(to, email)
    if (sent === 'sent') {
      log('round_draft_failure_email_sent', {
        project_id: projectId,
        draft_id: draftId,
        code: failure.code,
        recipients: to.length,
      })
    } else {
      log('round_draft_failure_email_suppressed', { project_id: projectId, draft_id: draftId })
    }
    return sent
  } catch (err) {
    log('round_draft_failure_email_failed', {
      project_id: projectId,
      draft_id: draftId,
      error: err instanceof Error ? err.message : String(err),
    })
    return 'failed'
  }
}

// Step 6. Best effort: the original error is the one that matters.
async function clearRunningLock(db: Firestore, projectId: string) {
  try {
    await db.collection('projects').doc(projectId).update({ round_draft_running_until: null })
  } catch (err) {
    log('round_draft_lock_clear_failed', {
      project_id: projectId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// The step the Brief tab would offer after importing this draft, by the same
// rule as the Conversations header (getDispatchState): an open conversation
// whose opening the maker has not answered gets a reminder; anything else
// starts the next conversation. The approve slice re-checks this against what
// the import actually did.
async function guessNextStep(
  db: Firestore,
  projectId: string,
  project: DocumentData,
  prep: ServerPrep
): Promise<RoundNextStep> {
  const sessions = await listVisibleSessions(db, projectId)
  const active = sessions.find((s) => s.status === 'active')
  if (!active) return { kind: 'start', conversation_number: prep.sessionCount + 1 }

  const snap = await db
    .collection('messages')
    .where('session_id', '==', active.id)
    .orderBy('created_at', 'asc')
    .get()
  const messages = snap.docs.map((d) => d.data() as ReplyCheckMessage)
  const answered = makerAnsweredOpening(messages, {
    at: project.last_maker_email_at as string | null | undefined,
    sessionStart: (active as { created_at?: string }).created_at,
  })
  return answered
    ? { kind: 'start', conversation_number: prep.sessionCount + 1 }
    : { kind: 'remind', conversation_number: prep.sessionCount }
}
