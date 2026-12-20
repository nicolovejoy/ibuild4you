// What a paste (or a drafted round) takes out of the live brief, by name.
//
// Pure functions, no I/O. The paste preview and the round draft both call
// removedFromBrief, so they cannot disagree about what "removed" means:
//
// - Keys are matchKey(text); a text whose key is empty is compared by its
//   exact text.
// - A queued item of the live brief is removed when the brief to be saved has
//   no queued item with the same key AND no shipped item (any batch) with the
//   same key. An item that moved to shipped is not removed, with or without
//   the status note in brackets at its end.
// - An open risk of the live brief is removed when the brief to be saved has no
//   open risk with the same key AND no folded note settles it. A change of
//   owner is not a removal.
// - A risk is settled when its key equals the key of a risks_resolved text on
//   a note the payload folds (its _prep_stamp.note_ids). Settlement comes from
//   those notes, never from the model.
// - A removed item is named by its text as the live brief stores it, whole.
// - noteRisksMissing names a risk a folded note added that the brief to be saved
//   does not hold and no folded note settles.
//
// `next` may be untrusted pasted JSON, so its lists are read through the
// normalize functions: a wrong-typed list reads as empty.
import { matchKey, removedDecisionTopics } from '@/lib/brief/patch'
import { normalizeResolvedRisks, normalizeRisks, resolvedText, riskText } from '@/lib/brief/risks'
import { normalizeQueued, normalizeShipped } from '@/lib/brief/shipped'
import type { BriefContent, BriefDecision, BriefNote } from '@/lib/types'

export type BriefRemovals = {
  decisions: string[] // topics: removedDecisionTopics(live, next) over next's decisions that have a string topic
  queued: string[] // live texts: gone from queued and not in shipped
  open_risks: string[] // live texts: gone and not settled
  risks_settled: string[] // live texts: gone and settled by a folded note
}

// The same convention uniqueByKey in patch.ts uses: an empty key compares by
// the exact text, so two punctuation-only items do not match each other.
function keyOf(text: string): string {
  return matchKey(text) || `\0${text}`
}

function withTopicedDecisions(next: BriefContent): BriefContent {
  if (!Array.isArray(next.decisions)) return next
  const decisions = (next.decisions as unknown[]).filter(
    (d): d is BriefDecision =>
      !!d && typeof d === 'object' && typeof (d as { topic?: unknown }).topic === 'string'
  )
  return { ...next, decisions }
}

// A queued item often ends in a status note in brackets, "(merged 12/14, not
// live)", that is untrue once it ships, so the prompts tell the curator to
// leave it off the shipped entry. The text without one bracketed note at its
// end; brackets anywhere else are part of the item.
function withoutEndNote(text: string): string {
  return text.replace(/\s*\([^()]*\)\s*$/, '')
}

// `settled` is risk texts (see settledRiskTexts).
export function removedFromBrief(
  live: BriefContent | null,
  next: BriefContent,
  settled: string[] = []
): BriefRemovals {
  if (!live) return { decisions: [], queued: [], open_risks: [], risks_settled: [] }

  const kept = new Set(normalizeQueued(next.queued).map(keyOf))
  const shipped = new Set<string>()
  for (const batch of normalizeShipped(next.shipped))
    for (const item of batch.items) shipped.add(keyOf(item))
  const queued = normalizeQueued(live.queued).filter((text) => {
    if (kept.has(keyOf(text)) || shipped.has(keyOf(text))) return false
    const bare = withoutEndNote(text)
    return !(bare !== text && shipped.has(keyOf(bare)))
  })

  const nextRisks = new Set(normalizeRisks(next.open_risks).map((r) => keyOf(riskText(r))))
  const settledKeys = new Set(settled.map(keyOf))
  const open_risks: string[] = []
  const risks_settled: string[] = []
  for (const risk of normalizeRisks(live.open_risks)) {
    const text = riskText(risk)
    if (nextRisks.has(keyOf(text))) continue
    if (settledKeys.has(keyOf(text))) risks_settled.push(text)
    else open_risks.push(text)
  }

  // removedDecisionTopics reads next.decisions as a list of objects with a topic.
  // `next` may be pasted or model-written JSON, so a wrong type is not a list and
  // an entry that is not an object with a string topic is left out of the
  // comparison (it matches no live decision).
  const decisionsOk = next.decisions === undefined || Array.isArray(next.decisions)
  const decisions = decisionsOk ? removedDecisionTopics(live, withTopicedDecisions(next)) : []

  return { decisions, queued, open_risks, risks_settled }
}

// The risks_resolved texts of the notes whose id is in noteIds: the notes a
// stamped paste folds. A note not in the stamp settles nothing. A stored note's
// risks_resolved is read through normalizeResolvedRisks, so a malformed entry
// (or a value that is not a list) settles nothing instead of throwing.
export function settledRiskTexts(
  notes: BriefNote[] | undefined,
  noteIds: string[] | undefined
): string[] {
  if (!notes || !noteIds) return []
  const folded = new Set(noteIds)
  return notes
    .filter((n) => !!n && folded.has(n.id))
    .flatMap((n) => normalizeResolvedRisks(n.risks_resolved).map(resolvedText))
}

// The open risks the folded notes add (risks_added on the notes whose id is in
// noteIds) that the brief to be saved does not hold and that no folded note
// settles. Not part of removedFromBrief: nothing left the brief, something
// never arrived. Same keys (keyOf) and the same settlement (settledRiskTexts)
// as removedFromBrief. Named as the note stores the text, one per key, in note
// order. A malformed note or entry is skipped, never thrown on.
export function noteRisksMissing(
  next: BriefContent,
  notes: BriefNote[] | undefined,
  noteIds: string[] | undefined
): string[] {
  if (!notes || !noteIds) return []
  const folded = new Set(noteIds)
  const held = new Set(normalizeRisks(next.open_risks).map((r) => keyOf(riskText(r))))
  const settled = new Set(settledRiskTexts(notes, noteIds).map(keyOf))
  const seen = new Set<string>()
  const missing: string[] = []
  for (const n of notes) {
    if (!n || !folded.has(n.id)) continue
    for (const risk of normalizeRisks(n.risks_added)) {
      const text = riskText(risk)
      const key = keyOf(text)
      if (seen.has(key)) continue
      seen.add(key)
      if (!held.has(key) && !settled.has(key)) missing.push(text)
    }
  }
  return missing
}
