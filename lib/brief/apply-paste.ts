import { upsertBrief } from '@/lib/api/briefs'
import {
  briefWithoutProvenance,
  contestFor,
  dismissedFor,
  restoreLocksOnPaste,
  stampDecisionProvenance,
  topicKey,
} from '@/lib/api/brief-merge'
import { carryRiskOwners, normalizeRisks } from '@/lib/brief/risks'
import { applyBriefPatch, normalizeBriefPatch, type ApplyBriefPatchResult } from '@/lib/brief/patch'
import { hasBriefContent } from '@/lib/brief/has-content'
import { normalizeShipped, normalizeQueued, isShippedArrayShape } from '@/lib/brief/shipped'
import { foldNotes, listUnfoldedNotes, parsePrepStamp } from '@/lib/api/brief-notes'
import { foldReports } from '@/lib/build-status/reports'
import { briefSizeChars, briefSizeWarning } from '@/lib/agent/brief-size'
import type { BriefContent, BriefNote, BriefPatchSummary, BriefSource, PrepStamp } from '@/lib/types'

// The rules of a brief paste, shared by PUT /api/briefs and the round approval.
// The caller has already checked the role; everything else lives here. The
// result says what to send back: the route maps it 1:1 to a JSON response.

// The raw fields of the request body; this function validates them.
export type BriefPasteInput = {
  content?: unknown
  patch?: unknown
  source?: unknown
  prep_stamp?: unknown
  force?: unknown
}

export type BriefPasteResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: 400 | 409; body: Record<string, unknown> }

function refuse(status: 400 | 409, body: Record<string, unknown>): BriefPasteResult {
  return { ok: false, status, body }
}

export async function applyBriefPaste(
  db: FirebaseFirestore.Firestore,
  project_id: string,
  input: BriefPasteInput
): Promise<BriefPasteResult> {
  const { content, patch: rawPatch, source: rawSource, prep_stamp: rawStamp, force } = input

  // A patch (only what changed) takes the place of `content` (the whole brief).
  // Exactly one of the two.
  const isPatch = rawPatch !== undefined
  if (isPatch && content !== undefined && content !== null) {
    return refuse(400, { error: 'Send either content or patch, not both' })
  }
  const patch = isPatch ? normalizeBriefPatch(rawPatch) : null
  if (isPatch && !patch) {
    return refuse(400, { error: 'patch must be an object' })
  }

  // A whole brief is validated and normalized now. A patch is applied to the
  // live brief below, once that is loaded.
  let briefContent: BriefContent = { problem: '', target_users: '', features: [], constraints: '', additional_context: '' }
  if (!isPatch) {
    const validationError = validateBriefContent(content)
    if (validationError) {
      return refuse(400, { error: validationError })
    }
    briefContent = normalizeWholeBrief(content as Record<string, unknown>)
  }

  // #194: the Brief tab's Restore re-submits an archived version through this
  // same path so locks and provenance behave as a paste; only 'restore' is
  // accepted from the client — regen/create are server-side sources.
  // A patch is always a paste: a Restore re-submits a whole archived version.
  const source: BriefSource = rawSource === 'restore' && !isPatch ? 'restore' : 'paste'

  // #229: the prep stamp only matters on a paste (a Restore ignores it). A
  // stamp that is present but malformed is refused rather than treated as
  // "no stamp", which would silently skip the guard.
  let stamp: PrepStamp | null = null
  if (source === 'paste' && rawStamp !== undefined && rawStamp !== null) {
    stamp = parsePrepStamp(rawStamp)
    if (!stamp) {
      return refuse(400, { error: 'prep_stamp is malformed' })
    }
  }

  // The latest stored brief: provenance and risk owners carry forward from
  // it, and the paste guard compares its version with the stamp.
  const prevSnap = await db
    .collection('briefs')
    .where('project_id', '==', project_id)
    .orderBy('version', 'desc')
    .limit(1)
    .get()
  const prevDoc = prevSnap.empty ? null : prevSnap.docs[0]
  const prevContent = prevDoc ? (prevDoc.data().content as BriefContent | undefined) : null
  const liveVersion = prevDoc ? ((prevDoc.data().version as number) || 0) : 0

  // A patch is merged into the live brief. Nothing is written or folded if it
  // is refused here. The first brief is a whole one, and "no brief" includes a
  // doc with empty content (the note writer creates one to hang notes on).
  let patchSummary: BriefPatchSummary | null = null
  let locksKept: string[] = []
  let patchChanged = true
  let patchUnmatched: ApplyBriefPatchResult['unmatched'] | null = null
  if (patch) {
    if (!prevContent || !hasBriefContent(prevContent)) {
      return refuse(400, { error: 'patch_no_brief' })
    }
    const applied = applyBriefPatch(prevContent, patch)
    patchUnmatched = applied.unmatched
    briefContent = applied.content
    patchSummary = applied.summary
    locksKept = applied.locksTouched
    patchChanged = applied.changed
  }

  // #229 paste guard. Notes the stamp lists are the ones the comms agent saw;
  // any other unfolded note was written after the prep was copied. Stale →
  // 409 and nothing written, unless the builder chose Save anyway (force).
  // Unlisted notes are never folded, forced or not, so Sam and the next prep
  // still see them.
  let listed: BriefNote[] = []
  if (stamp) {
    const unfolded = prevDoc ? await listUnfoldedNotes(db, prevDoc.id) : []
    const stamped = new Set(stamp.note_ids)
    listed = unfolded.filter((n) => stamped.has(n.id))
    const unlisted = unfolded.filter((n) => !stamped.has(n.id))
    const stale = unlisted.length > 0 || liveVersion > stamp.brief_version
    if (stale && force !== true) {
      return refuse(409, {
        error: 'stale_prep',
        unlisted_notes: unlisted.map((n) => ({ id: n.id, created_at: n.created_at })),
        live_version: liveVersion,
        prep_version: stamp.brief_version,
      })
    }
  }

  // A drop that matches nothing refuses the whole paste. This comes after the
  // stale check on purpose: when the brief moved since the prep, a failed drop
  // is a symptom of that, and the builder should be told the brief moved.
  if (patchUnmatched) {
    const u = patchUnmatched
    if (u.decisions.length + u.features.length + u.open_risks.length + u.queued.length > 0) {
      return refuse(400, { error: 'patch_drop_unmatched', unmatched: u })
    }
  }

  // #229 (kept guarantee #71/#197): a stamped paste is the comms agent's
  // rewrite, so it can't drop or reword a lock or change its contest state —
  // the live brief's locks come back verbatim with their contest fields.
  // Unstamped saves (structured editor, Accept/Dismiss, Restore, a raw paste)
  // skip this: their unlock or dismiss is deliberate, and the Brief tab asks
  // before one drops a lock. A patch always runs it, stamped or not: a patch
  // never changes a lock, and this also brings back each lock's contest state.
  if (stamp || patch) {
    briefContent.decisions = restoreLocksOnPaste(prevContent?.decisions, briefContent.decisions)
  }

  // #121: stamp decision provenance against the latest stored brief. Paste path
  // stamps sessionId null ("decided out-of-band"); carry-forward also restores
  // stamps an outside agent dropped when round-tripping the brief JSON.
  // #229: a new topic a folded note introduced takes that note's session and
  // time instead, and a topic a folded note revised takes it as the revision
  // (notes are oldest first, so the later note wins).
  const originByTopic = new Map<string, { session_id: string | null; at: string }>()
  for (const n of listed) {
    for (const d of n.decisions ?? []) {
      originByTopic.set(topicKey(d), { session_id: n.session_id, at: n.created_at })
    }
  }
  briefContent.decisions = stampDecisionProvenance({
    prev: prevContent?.decisions,
    next: briefContent.decisions ?? [],
    sessionId: null,
    now: new Date().toISOString(),
    originByTopic,
  })

  // #229 Q3: an ownerless risk takes its owner by text match from the stored
  // brief or from a folded note's risks_added (a note wins over the brief).
  briefContent.open_risks = carryRiskOwners(
    [...normalizeRisks(prevContent?.open_risks), ...listed.flatMap((n) => normalizeRisks(n.risks_added))],
    briefContent.open_risks ?? []
  )

  // A patch that changes nothing writes no version: the response carries the
  // live one, and the notes and reports below still fold against it.
  const result =
    patch && !patchChanged && prevDoc
      ? {
          id: prevDoc.id,
          project_id: prevDoc.data().project_id ?? project_id,
          version: liveVersion,
          content: prevContent as BriefContent,
          updated_at: prevDoc.data().updated_at,
          source: prevDoc.data().source ?? null,
        }
      : await upsertBrief(db, project_id, briefContent, source)

  // Fold the listed notes now the brief that absorbed them is saved. A fold
  // failure must not turn a saved paste into an error: the notes stay
  // unfolded (Sam still sees them) and the next prep lists them again.
  const now = new Date().toISOString()
  let folded: string[] = []
  if (stamp && listed.length > 0) {
    const ids = listed.map((n) => n.id)
    try {
      await foldNotes(db, result.id, ids, now)
      folded = ids
    } catch (err) {
      console.error('[briefs] folding notes failed for brief', result.id, 'notes', ids, err)
    }
  }

  // Fold the build reports the stamp lists, the same way. Only the stamp's own
  // ids are passed, so a report posted after the prep was copied stays
  // unfolded for the next prep; reports play no part in the stale_prep check.
  // foldReports reads only this project's reports and skips ids it can't fold.
  let foldedReports: string[] = []
  if (stamp?.report_ids && stamp.report_ids.length > 0) {
    try {
      foldedReports = await foldReports(db, project_id, stamp.report_ids, now)
    } catch (err) {
      console.error('[briefs] folding reports failed for project', project_id, 'reports', stamp.report_ids, err)
    }
  }

  return {
    ok: true,
    body: {
      ...result,
      folded,
      folded_reports: foldedReports,
      size_warning: briefSizeWarning(briefContent),
      size_chars: briefSizeChars(briefContent),
      ...(patchSummary && { patch_summary: patchSummary, locks_kept: locksKept }),
    },
  }
}

// What a stamped whole-brief paste of `content` would save over `prev`, without
// provenance stamps: validate, normalize, restore locks, carry risk owners. The
// same steps, in the same order, as applyBriefPaste takes for a stamped whole
// brief (a test pins the two together). Pure: nothing is read or written.
// One known difference: the real paste also carries risk owners from the stamped
// notes' `risks_added`; this carries them from the live brief only. A risk a note
// added can show without its owner in the stored payload and the email, and the
// saved brief can be a few characters larger than this dry run.
export function wholeBriefDryRun(
  prev: BriefContent,
  content: unknown
): { ok: true; content: BriefContent } | { ok: false; error: string } {
  const error = validateBriefContent(content)
  if (error) return { ok: false, error }
  const brief = normalizeWholeBrief(content as Record<string, unknown>)
  brief.decisions = restoreLocksOnPaste(prev.decisions, brief.decisions)
  brief.open_risks = carryRiskOwners(normalizeRisks(prev.open_risks), brief.open_risks ?? [])
  return { ok: true, content: briefWithoutProvenance(brief) }
}

function validateBriefContent(content: unknown): string | null {
  if (!content || typeof content !== 'object') {
    return 'content must be an object with BriefContent shape'
  }

  const c = content as Record<string, unknown>

  // #219: a present shipped/queued must be a list (bad entries inside are dropped).
  if (!isShippedArrayShape(c.shipped)) return '"shipped" must be a list'
  if (c.queued !== undefined && !Array.isArray(c.queued)) return '"queued" must be a list'

  // At least one field should have data
  const hasData =
    (typeof c.problem === 'string' && c.problem.length > 0) ||
    (typeof c.target_users === 'string' && c.target_users.length > 0) ||
    (Array.isArray(c.features) && c.features.length > 0) ||
    (typeof c.constraints === 'string' && c.constraints.length > 0) ||
    (typeof c.additional_context === 'string' && c.additional_context.length > 0) ||
    (Array.isArray(c.decisions) && c.decisions.length > 0) ||
    normalizeShipped(c.shipped).length > 0 ||
    normalizeQueued(c.queued).length > 0

  if (!hasData) {
    return 'Brief content is empty — at least one field must have data'
  }

  return null
}

// The whole-brief paste: coerce the sent content into a BriefContent.
function normalizeWholeBrief(content: Record<string, unknown>): BriefContent {
  // #219: normalized once, kept only when non-empty.
  const shipped = normalizeShipped(content.shipped)
  const queued = normalizeQueued(content.queued)
  return {
    problem: typeof content.problem === 'string' ? content.problem : '',
    target_users: typeof content.target_users === 'string' ? content.target_users : '',
    features: Array.isArray(content.features) ? content.features.filter((f: unknown) => typeof f === 'string') : [],
    constraints: typeof content.constraints === 'string' ? content.constraints : '',
    additional_context: typeof content.additional_context === 'string' ? content.additional_context : '',
    decisions: Array.isArray(content.decisions)
      ? content.decisions
          .filter(
            (d: unknown) => d && typeof (d as Record<string, unknown>).topic === 'string' && typeof (d as Record<string, unknown>).decision === 'string'
          )
          .map((d: Record<string, unknown>) => {
            // #197: a contest survives a round-trip only on a locked decision.
            const contested = contestFor(d.locked === true, d.contested)
            const dismissed = dismissedFor(d.locked === true, d.contest_dismissed)
            return {
              topic: d.topic as string,
              decision: d.decision as string,
              // #71: preserve the durable-constraint flag set by the builder.
              ...(d.locked === true && { locked: true }),
              ...(contested && { contested }),
              ...(dismissed && { contest_dismissed: dismissed }),
              // #121: explicit provenance in the payload is honored — an outside
              // agent may know the real origin. Anything else is stamped below.
              ...(typeof d.decided_at === 'string' && { decided_at: d.decided_at }),
              ...((typeof d.decided_in_session === 'string' || d.decided_in_session === null) && {
                decided_in_session: d.decided_in_session as string | null,
              }),
              ...(typeof d.revised_at === 'string' && { revised_at: d.revised_at }),
              ...((typeof d.revised_in_session === 'string' || d.revised_in_session === null) && {
                revised_in_session: d.revised_in_session as string | null,
              }),
            }
          })
      : [],
    open_risks: normalizeRisks(content.open_risks),
    ...(shipped.length > 0 && { shipped }),
    ...(queued.length > 0 && { queued }),
  }
}
