// Checks the curator's `submit_round` answer the way a pasted payload would be
// checked. The answer becomes a next-convo payload string, and that string goes
// through the same parser, patch normalizer and applier a real paste uses, so
// the verdicts cannot drift from the paste path. Pure: nothing is written.
import { nextConvoImportWarnings, parseNextConvoPayload } from '@/lib/api/import-payload'
import { topicKey } from '@/lib/api/brief-merge'
import { BRIEF_CHAR_BUDGET, briefSizeChars } from '@/lib/agent/brief-size'
import { wholeBriefDryRun } from '@/lib/brief/apply-paste'
import { applyBriefPatch, normalizeBriefPatch } from '@/lib/brief/patch'
import { normalizeRisks } from '@/lib/brief/risks'
import { pastePreviewLines, type PastePreviewLine } from '@/lib/brief/paste-preview'
import type { BriefContent, BriefNote, PrepStamp } from '@/lib/types'
import { deriveAskedFor, diffBriefs } from './asked-for'
import type { CuratorMode } from './curator'
import { checkMemoryUpdates } from './memory'
import { removedReasons } from './removed-reasons'
import type {
  AskedFor,
  MemoryName,
  MemoryRefusal,
  MemoryUpdate,
  RemovedReason,
  RewriteCountKey,
  RewriteFailSizes,
  RewriteSummary,
} from './types'

export type RoundValidation =
  | {
      ok: true
      payload: string
      previewLines: PastePreviewLine[]
      warnings: string[]
      locksTouched: string[]
      // What the patch changes in the brief, as text lists.
      askedFor: AskedFor
      // The curator's sentence for each item the round removes, matched to askedFor's lists.
      removedReasons: RemovedReason[]
      memory: { accepted: MemoryUpdate[]; refused: MemoryRefusal[] }
      curatorNotes: { summary_for_builder: string; concerns: string[] }
      // What a rewrite changed in the brief; null in patch mode.
      rewrite: RewriteSummary | null
    }
  | {
      ok: false
      code: 'invalid_payload' | 'drop_unmatched' | 'no_welcome' | 'rewrite_over_budget'
      message: string
      unmatched?: Record<string, string[]>
      // Set only with `rewrite_over_budget`: the sizes behind the message.
      sizes?: RewriteFailSizes
    }

// The round config fields the model may set besides the welcome. Anything else
// in its answer (identity, say) is ignored.
const OPTIONAL_CONFIG_FIELDS = ['session_mode', 'seed_questions', 'builder_directives', 'context'] as const

// The model may not lock a decision: a lock is the builder's call. Every
// `locked` flag is removed; an existing lock is kept by the server on approve.
function withoutLocks(briefPatch: unknown): unknown {
  if (!briefPatch || typeof briefPatch !== 'object' || Array.isArray(briefPatch)) return briefPatch
  const patch = briefPatch as Record<string, unknown>
  if (!Array.isArray(patch.decisions)) return briefPatch
  const decisions = patch.decisions.map((d) => {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return d
    const rest = { ...(d as Record<string, unknown>) }
    delete rest.locked
    return rest
  })
  return { ...patch, decisions }
}

// What only a builder or the code may set on a decision. The model's whole
// brief loses all of it: the paste restores real locks from the live brief, and
// code stamps provenance itself.
const BUILDER_ONLY_DECISION_FIELDS = [
  'locked',
  'contested',
  'contest_dismissed',
  'decided_at',
  'decided_in_session',
  'revised_at',
  'revised_in_session',
] as const

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

// A copy of the model's brief with those fields removed from every decision.
function withoutBuilderOnlyFields(brief: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(brief.decisions)) return brief
  const decisions = brief.decisions.map((d) => {
    if (!isPlainObject(d)) return d
    const rest = { ...d }
    for (const field of BUILDER_ONLY_DECISION_FIELDS) delete rest[field]
    return rest
  })
  return { ...brief, decisions }
}

const shippedItemCount = (brief: BriefContent) => (brief.shipped ?? []).reduce((n, batch) => n + batch.items.length, 0)

// Before and after, for the five lists the rewrite summary counts.
function rewriteCounts(live: BriefContent, next: BriefContent): Record<RewriteCountKey, { before: number; after: number }> {
  return {
    decisions: { before: (live.decisions ?? []).length, after: (next.decisions ?? []).length },
    features: { before: live.features.length, after: next.features.length },
    open_risks: { before: normalizeRisks(live.open_risks).length, after: normalizeRisks(next.open_risks).length },
    queued: { before: (live.queued ?? []).length, after: (next.queued ?? []).length },
    shipped_items: { before: shippedItemCount(live), after: shippedItemCount(next) },
  }
}

// Topics of the live brief's locked decisions that the model's brief left out
// or reworded. The paste keeps each of them as it was.
function locksRestored(live: BriefContent, modelDecisions: unknown): string[] {
  const modelByTopic = new Map<string, string>()
  if (Array.isArray(modelDecisions)) {
    for (const d of modelDecisions) {
      if (isPlainObject(d) && typeof d.topic === 'string' && typeof d.decision === 'string') {
        modelByTopic.set(topicKey({ topic: d.topic, decision: d.decision }), d.decision)
      }
    }
  }
  return (live.decisions ?? [])
    .filter((d) => d.locked && modelByTopic.get(topicKey(d)) !== d.decision)
    .map((d) => d.topic)
}

// The answer to a rewrite is a whole brief. It is checked by a dry run of the
// paste that will apply it, and the stored payload carries the brief that dry
// run produced, so the email, the edit link and the approve all see what will
// be saved.
function validateRewrite(args: {
  input: Record<string, unknown>
  stamp: Required<PrepStamp>
  liveBrief: BriefContent
  liveVersion: number
  currentMode: 'discover' | 'converge' | undefined
  memory: Record<MemoryName, string>
  settledRisks: string[]
  notes: BriefNote[]
}): RoundValidation {
  const { input, stamp, liveBrief, liveVersion, currentMode, memory, settledRisks, notes } = args
  const invalid = (message: string): RoundValidation => ({ ok: false, code: 'invalid_payload', message })

  if (!isPlainObject(input.brief)) return invalid('The answer has no whole brief.')
  const modelBrief = withoutBuilderOnlyFields(input.brief)

  const dry = wholeBriefDryRun(liveBrief, modelBrief)
  if (!dry.ok) return invalid(dry.error)

  const welcome = input.welcome_message
  if (typeof welcome !== 'string' || welcome.trim() === '') {
    return { ok: false, code: 'no_welcome', message: 'The answer has no welcome message.' }
  }

  const sizeAfter = briefSizeChars(dry.content)
  if (sizeAfter > BRIEF_CHAR_BUDGET) {
    return {
      ok: false,
      code: 'rewrite_over_budget',
      message: `The rewrite is ${sizeAfter.toLocaleString('en-US')} characters, over the budget of ${BRIEF_CHAR_BUDGET.toLocaleString('en-US')}.`,
      sizes: { size_before: briefSizeChars(liveBrief), size_after: sizeAfter, budget: BRIEF_CHAR_BUDGET },
    }
  }

  const obj: Record<string, unknown> = {
    _payload_type: 'next-convo',
    _prep_stamp: stamp,
    brief: dry.content,
    welcome_message: welcome,
  }
  for (const field of OPTIONAL_CONFIG_FIELDS) {
    if (input[field] !== undefined) obj[field] = input[field]
  }
  const payload = JSON.stringify(obj, null, 2)

  const parsed = parseNextConvoPayload(payload)
  if (!parsed.ok) return invalid(parsed.error)
  if (parsed.value.mode !== 'multi') return invalid('The answer is not a whole brief.')

  const restored = locksRestored(liveBrief, modelBrief.decisions)
  const askedFor = diffBriefs(liveBrief, dry.content, settledRisks, notes, stamp.note_ids)
  return {
    ok: true,
    payload,
    previewLines: pastePreviewLines(payload, liveBrief, liveVersion),
    warnings: nextConvoImportWarnings(parsed.value.projectUpdate, currentMode),
    locksTouched: restored,
    askedFor,
    removedReasons: reasonsOf(input, askedFor),
    memory: checkMemoryUpdates(memory, input.memory_updates),
    curatorNotes: curatorNotesOf(input),
    rewrite: {
      size_before: briefSizeChars(liveBrief),
      size_after: sizeAfter,
      counts: rewriteCounts(liveBrief, dry.content),
      locks_restored: restored,
    },
  }
}

// The curator's reasons for the items this round removes, matched to the app's
// own list (risks no note settles, then queued items not shipped). Never in the payload.
function reasonsOf(input: Record<string, unknown>, askedFor: AskedFor): RemovedReason[] {
  return removedReasons(input.removed_items, [...askedFor.risks_dropped, ...askedFor.queued_dropped])
}

function curatorNotesOf(input: Record<string, unknown>) {
  return {
    summary_for_builder: typeof input.summary_for_builder === 'string' ? input.summary_for_builder : '',
    concerns: Array.isArray(input.concerns) ? input.concerns.filter((c): c is string => typeof c === 'string') : [],
  }
}

export function validateSubmission(args: {
  mode?: CuratorMode
  input: Record<string, unknown>
  stamp: Required<PrepStamp>
  liveBrief: BriefContent
  liveVersion: number
  currentMode: 'discover' | 'converge' | undefined
  memory: Record<MemoryName, string>
  // Risk texts the notes the payload folds settle (settledRiskTexts). Without
  // them every risk that leaves the brief is listed as dropped.
  settledRisks?: string[]
  // The notes the prep read (prep.notes); the ones in stamp.note_ids are folded. Without them no note risk is checked.
  notes?: BriefNote[]
}): RoundValidation {
  const { input, stamp, liveBrief, liveVersion, currentMode, memory } = args
  const { mode = 'patch', settledRisks = [], notes = [] } = args
  if (mode === 'rewrite') {
    const rewriteArgs = { input, stamp, liveBrief, liveVersion, currentMode, memory, settledRisks, notes }
    return validateRewrite(rewriteArgs)
  }

  const obj: Record<string, unknown> = {
    _payload_type: 'next-convo',
    _prep_stamp: stamp,
    brief_patch: withoutLocks(input.brief_patch),
    welcome_message: input.welcome_message,
  }
  for (const field of OPTIONAL_CONFIG_FIELDS) {
    if (input[field] !== undefined) obj[field] = input[field]
  }
  const payload = JSON.stringify(obj, null, 2)

  const invalid = (message: string): RoundValidation => ({ ok: false, code: 'invalid_payload', message })

  const parsed = parseNextConvoPayload(payload)
  if (!parsed.ok) return invalid(parsed.error)
  if (parsed.value.mode !== 'patch') return invalid('The answer is not a brief patch.')
  const patch = normalizeBriefPatch(parsed.value.patch)
  if (!patch) return invalid('brief_patch must be an object.')

  const welcome = input.welcome_message
  if (typeof welcome !== 'string' || welcome.trim() === '') {
    return { ok: false, code: 'no_welcome', message: 'The answer has no welcome message.' }
  }

  // A drop that matches nothing refuses the round, as it refuses a paste.
  const applied = applyBriefPatch(liveBrief, patch)
  const unmatched = Object.fromEntries(Object.entries(applied.unmatched).filter(([, list]) => list.length > 0))
  if (Object.keys(unmatched).length > 0) {
    return {
      ok: false,
      code: 'drop_unmatched',
      message: 'A drop in the patch matches nothing in the live brief.',
      unmatched,
    }
  }

  const askedFor = deriveAskedFor(liveBrief, patch, settledRisks, notes, stamp.note_ids)
  return {
    ok: true,
    payload,
    previewLines: pastePreviewLines(payload, liveBrief, liveVersion),
    warnings: nextConvoImportWarnings(parsed.value.projectUpdate, currentMode),
    locksTouched: applied.locksTouched,
    askedFor,
    removedReasons: reasonsOf(input, askedFor),
    memory: checkMemoryUpdates(memory, input.memory_updates),
    curatorNotes: curatorNotesOf(input),
    rewrite: null,
  }
}
