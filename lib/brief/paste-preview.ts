// What a pasted next-convo payload will do to the live brief, as the lines the
// Brief tab shows under the paste box before Import. Pure: FerryDesk only
// renders what this returns. A patch is run through the same applyBriefPatch
// the server uses, so the preview and the import cannot disagree.
import { copy } from '@/lib/copy'
import { nextConvoImportWarnings, parseNextConvoPayload, type SessionMode } from '@/lib/api/import-payload'
import { BRIEF_CHAR_BUDGET, briefSizeChars, briefSizeLevel } from '@/lib/agent/brief-size'
import { applyBriefPatch, normalizeBriefPatch, removedDecisionTopics } from '@/lib/brief/patch'
import { hasBriefContent } from '@/lib/brief/has-content'
import { noteRisksMissing, removedFromBrief, settledRiskTexts } from '@/lib/brief/removed'
import { restoreLocksOnPaste } from '@/lib/api/brief-merge'
import type { BriefContent, BriefNote } from '@/lib/types'

export type PastePreviewLine = {
  id:
    | 'changes'
    | 'implicit'
    | 'unmatched'
    | 'locks'
    | 'rewrite'
    | 'removed-queued'
    | 'removed-risks'
    | 'note-risks-missing'
    | 'no-brief'
    | 'not-evaluated'
    | 'ignored-fields'
    | 'unstamped'
    | 'size'
  text: string
  warn: boolean // warning style, like a stale version line
}

// The warnings the import itself raises after the save, as shown before the press.
export type PasteWarningKind = 'size-near' | 'size-over' | 'locks' | 'ignored-fields' | 'unstamped'
export type PasteWarnings = {
  kinds: PasteWarningKind[]
  lockTopics: string[] // the topics on the locks line; [] when there is none
}
// warnings is null when nothing was evaluated: empty box, JSON that does not
// parse, a throw, a patch with no brief to merge into, a patch that is not an
// object, or a patch "not evaluated" because the brief moved.
export type PastePreview = { lines: PastePreviewLine[]; warnings: PasteWarnings | null }

const NOT_EVALUATED: PastePreview = { lines: [], warnings: null }

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

// A whole brief is untrusted pasted JSON, so check the one part the rewrite
// line reads. Null when its decisions are not a list we can compare.
function wholeBriefForCompare(brief: unknown): BriefContent | null {
  if (!isPlainObject(brief)) return null
  const raw = brief.decisions
  if (raw !== undefined && !Array.isArray(raw)) return null
  const decisions = (raw ?? []).filter(
    (d): d is { topic: string; decision: string } => isPlainObject(d) && typeof d.topic === 'string'
  )
  return { ...(brief as unknown as BriefContent), decisions }
}

// The preview runs on every keystroke and the pasted JSON and the stored brief
// are both untrusted shapes, so any failure means no preview, never a crash.
// briefVersion is the live brief's version, null when it is not known.
// sessionMode is the project's, undefined while the project loads.
// notes are the brief's notes not yet folded: a stamped paste folds the ones in
// its stamp, and their resolved risks are not named as removed.
export function pastePreview(
  pasteValue: string,
  briefContent: BriefContent | null,
  briefVersion: number | null = null,
  sessionMode?: SessionMode,
  notes: BriefNote[] = []
): PastePreview {
  try {
    return buildPreview(pasteValue, briefContent, briefVersion, sessionMode, notes)
  } catch {
    return NOT_EVALUATED
  }
}

// The round drafts store and email these lines, so they keep the lines they
// always had: none of the three the import raises after the save.
const AFTER_SAVE_LINE_IDS: PastePreviewLine['id'][] = ['size', 'ignored-fields', 'unstamped']
// A draft lists the same removed items through AskedFor, where it knows which
// risks a note settled, so it does not also carry the preview's two lines,
// nor the open risks the folded notes added that it leaves out.
const DRAFT_LISTS_THESE_LINE_IDS: PastePreviewLine['id'][] = ['removed-queued', 'removed-risks', 'note-risks-missing']

export function pastePreviewLines(
  pasteValue: string,
  briefContent: BriefContent | null,
  briefVersion: number | null = null
): PastePreviewLine[] {
  return pastePreview(pasteValue, briefContent, briefVersion).lines.filter(
    (line) => !AFTER_SAVE_LINE_IDS.includes(line.id) && !DRAFT_LISTS_THESE_LINE_IDS.includes(line.id)
  )
}

function buildPreview(
  pasteValue: string,
  briefContent: BriefContent | null,
  briefVersion: number | null,
  sessionMode: SessionMode | undefined,
  notes: BriefNote[]
): PastePreview {
  if (pasteValue.trim() === '') return NOT_EVALUATED
  const parsed = parseNextConvoPayload(pasteValue)
  if (!parsed.ok) return NOT_EVALUATED
  const payload = parsed.value
  const live = briefContent && hasBriefContent(briefContent) ? briefContent : null

  const lines: PastePreviewLine[] = []
  const kinds: PasteWarningKind[] = []
  let lockTopics: string[] = []
  // A line and its kind go in together, so no warning is counted apart from its line.
  const push = (line: PastePreviewLine, kind?: PasteWarningKind) => {
    lines.push(line)
    if (kind) kinds.push(kind)
  }
  // The brief as it will be saved, for the size line; set by each branch.
  let savedBrief: unknown
  // Risks the notes this paste folds settle; an unstamped paste folds none.
  const settled = settledRiskTexts(notes, payload.stamp?.note_ids)
  // Naming what leaves the brief: a forecast, so no warning kind (the import raises nothing for it).
  const pushRemoved = (live: BriefContent, next: BriefContent) => {
    const removed = removedFromBrief(live, next, settled)
    if (removed.queued.length > 0) {
      push({ id: 'removed-queued', text: copy.brief.removesQueued(removed.queued), warn: true })
    }
    if (removed.open_risks.length > 0) {
      push({ id: 'removed-risks', text: copy.brief.removesRisks(removed.open_risks), warn: true })
    }
  }
  // Open risks a folded note added that the brief to be saved does not hold.
  // A forecast like the removed lines: no warning kind, the import raises nothing for it.
  const pushNoteRisksMissing = (next: BriefContent) => {
    const missing = noteRisksMissing(next, notes, payload.stamp?.note_ids)
    if (missing.length > 0) {
      push({ id: 'note-risks-missing', text: copy.brief.leavesOutNoteRisks(missing), warn: true })
    }
  }

  if (payload.mode === 'patch') {
    // The first brief must be a whole one, so a patch has nothing to merge into.
    if (!live) return { lines: [{ id: 'no-brief', text: copy.brief.patchNoBrief, warn: true }], warnings: null }
    const patch = normalizeBriefPatch(payload.patch)
    if (!patch) return NOT_EVALUATED
    // The patch was written against an older brief. Merged into the live one,
    // a drop already made reads as a failed drop and an entry already added
    // reads as "Changes: none", so say it was not evaluated. The version line
    // above this one says the brief moved and what to do.
    if (payload.stamp && briefVersion != null && payload.stamp.brief_version < briefVersion) {
      return { lines: [{ id: 'not-evaluated', text: copy.brief.patchNotEvaluated, warn: true }], warnings: null }
    }
    const { summary, unmatched, locksTouched, content } = applyBriefPatch(live, patch)
    savedBrief = content
    // A payload that left "brief_patch" out (read as an empty patch) and would
    // still fold notes gets a warning in place of the plain "Changes: none".
    const noteCount = payload.stamp?.note_ids.length ?? 0
    if (payload.implicit && noteCount > 0) {
      push({ id: 'implicit', text: copy.brief.patchImplicitFolds(noteCount), warn: true })
    } else {
      push({ id: 'changes', text: copy.brief.patchPreview(summary, payload.stamp !== null), warn: false })
    }
    if (Object.values(unmatched).some((list) => list.length > 0)) {
      push({ id: 'unmatched', text: copy.brief.patchDropUnmatched(unmatched, true), warn: true })
    }
    if (locksTouched.length > 0) {
      push({ id: 'locks', text: copy.brief.patchLocksKept(locksTouched), warn: true }, 'locks')
      lockTopics = locksTouched
    }
    pushRemoved(live, content)
    pushNoteRisksMissing(content)
  } else {
    // A whole brief (multi, or the bare legacy form) is untrusted pasted JSON.
    if (!isPlainObject(payload.brief)) return NOT_EVALUATED
    savedBrief = payload.brief
    // A whole brief drops a decision by leaving it out. Nothing to compare
    // against when there is no live brief or its decisions are not a list.
    const next = live ? wholeBriefForCompare(payload.brief) : null
    if (live && next) {
      // A stamped paste has its locks restored by the server (restoreLocksOnPaste),
      // so a locked decision left out is not lost. An unstamped raw paste loses them.
      const lockedTopics = new Set((live.decisions ?? []).filter((d) => d.locked).map((d) => d.topic))
      const removed = removedDecisionTopics(live, next).filter((t) => !(payload.stamp && lockedTopics.has(t)))
      if (removed.length > 0) push({ id: 'rewrite', text: copy.brief.wholeRewriteRemoves(removed), warn: true })
    }
    // Queued items and risks do not depend on the decisions being a list, and
    // removedFromBrief reads a wrong-typed decisions as nothing to compare, so
    // name them from the pasted brief when wholeBriefForCompare found no list.
    if (live) pushRemoved(live, next ?? (payload.brief as unknown as BriefContent))
    pushNoteRisksMissing(payload.brief as unknown as BriefContent)
    // The server measures the saved brief, which for a stamped paste has the
    // locked decisions it left out put back (the same call applyBriefPaste makes).
    if (payload.stamp && live && next) {
      savedBrief = { ...payload.brief, decisions: restoreLocksOnPaste(live.decisions, next.decisions) }
    }
  }

  // What the import raises after the save, worded as a forecast. Skipped while
  // the project is unloaded, as the import skips it: the mode would default to
  // discover and could warn falsely. The bare legacy form has no config fields.
  if (payload.mode !== 'brief-only' && (sessionMode !== undefined || payload.projectUpdate.session_mode !== undefined)) {
    for (const text of nextConvoImportWarnings(payload.projectUpdate, sessionMode, 'before')) {
      push({ id: 'ignored-fields', text, warn: true }, 'ignored-fields')
    }
  }
  if (payload.stamp === null) push({ id: 'unstamped', text: copy.brief.previewUnstamped, warn: true }, 'unstamped')
  const chars = briefSizeChars(savedBrief)
  const level = briefSizeLevel(chars)
  if (level === 'near') {
    push({ id: 'size', text: copy.brief.previewSizeNear(chars, BRIEF_CHAR_BUDGET), warn: true }, 'size-near')
  } else if (level === 'over') {
    push({ id: 'size', text: copy.brief.previewSizeOver(chars, BRIEF_CHAR_BUDGET), warn: true }, 'size-over')
  }

  return { lines, warnings: { kinds, lockTopics } }
}
