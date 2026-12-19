// What a brief patch, or a whole new brief, changes, as text lists for the
// approval email and page.
//
// Nothing is matched here. A patch goes through applyBriefPatch, the same
// applier a paste uses, and the result is compared with the live brief by exact
// stored text. So the lists say what approving would really do: a locked
// decision the patch touched is not listed (the applier leaves it alone), and
// neither is a decision sent again with the same text.
//
// The two lists of what leaves the brief unanswered (queued_dropped,
// risks_dropped) and risks_settled come from removedFromBrief, the comparison
// the paste preview uses: by matchKey, a queued item that moved to shipped is
// not dropped, and a risk is settled only by a folded note. note_risks_missing
// comes from noteRisksMissing: the risks the folded notes added that the next
// brief does not hold.
import { applyBriefPatch } from '@/lib/brief/patch'
import { noteRisksMissing, removedFromBrief } from '@/lib/brief/removed'
import { riskOwner, riskText } from '@/lib/brief/risks'
import { copy } from '@/lib/copy'
import type { BriefContent, BriefNote, BriefPatch } from '@/lib/types'
import type { AskedFor } from './types'

// The items of `list` that are not in `other`, in order.
function notIn(list: string[], other: string[]): string[] {
  const others = new Set(other)
  return list.filter((text) => !others.has(text))
}

// The brief's text fields a patch can replace whole.
const TEXT_FIELDS = ['problem', 'target_users', 'constraints', 'additional_context'] as const

// `settled` is the risk texts the folded notes settle (settledRiskTexts).
// `notes` and `noteIds` are the prep's notes and the ids the payload folds.
export function deriveAskedFor(
  live: BriefContent,
  patch: BriefPatch,
  settled: string[] = [],
  notes: BriefNote[] = [],
  noteIds: string[] = []
): AskedFor {
  return diffBriefs(live, applyBriefPatch(live, patch).content, settled, notes, noteIds)
}

// Compares two whole briefs. `next` is a patched brief or a rewritten one.
export function diffBriefs(
  live: BriefContent,
  next: BriefContent,
  settled: string[] = [],
  notes: BriefNote[] = [],
  noteIds: string[] = []
): AskedFor {
  // Decisions, by topic. The applier keeps the stored topic spelling on a
  // revision, so an exact topic match is enough.
  const liveDecisions = live.decisions ?? []
  const nextDecisions = next.decisions ?? []
  const nextTopics = new Set(nextDecisions.map((d) => d.topic))

  const newDecisions: string[] = []
  const revisedDecisions: string[] = []
  for (const d of nextDecisions) {
    // Unchanged when live holds this exact topic and text. A brief can hold two
    // decisions on one topic, so the topic alone does not say which one this is.
    if (liveDecisions.some((l) => l.topic === d.topic && l.decision === d.decision)) continue
    // The applier revises the first decision on a topic, so that is the old text.
    const was = liveDecisions.find((l) => l.topic === d.topic)
    if (!was) newDecisions.push(`${d.topic}: ${d.decision}`)
    else revisedDecisions.push(copy.rounds.approval.revised(d.topic, was.decision, d.decision))
  }
  const decisionsDropped = liveDecisions.filter((d) => !nextTopics.has(d.topic)).map((d) => d.topic)

  const liveFeatures = live.features ?? []
  const nextFeatures = next.features ?? []
  const liveQueued = live.queued ?? []
  const nextQueued = next.queued ?? []

  // A risk dropped and added again in other words is dropped (or settled), and
  // the reworded one is a new risk.
  const liveRisks = (live.open_risks ?? []).map(riskText)
  const nextRisks = (next.open_risks ?? []).map(riskText)

  // A risk whose text is in both and whose owner differs. The applier only ever
  // sets an owner, so the new one is always there.
  const risksReassigned: string[] = []
  for (const risk of next.open_risks ?? []) {
    const before = (live.open_risks ?? []).find((r) => riskText(r) === riskText(risk))
    const owner = riskOwner(risk)
    if (!before || !owner || owner === riskOwner(before)) continue
    risksReassigned.push(copy.rounds.approval.reassigned(riskText(risk), owner))
  }

  // Text fields whose text differs, by their readable names.
  const fieldsReplaced: string[] = []
  for (const field of TEXT_FIELDS) {
    if ((live[field] ?? '') !== (next[field] ?? '')) {
      fieldsReplaced.push(copy.rounds.approval.fieldLabels[field])
    }
  }

  // Shipped items, by text across all batches: an item that only moved to
  // another date is neither added nor removed. An item is listed under the date
  // it has in the brief it is found in (added: next, removed: live). A patch
  // never removes a shipped item, so the removed list is empty for one.
  const liveShippedTexts = new Set((live.shipped ?? []).flatMap((b) => b.items))
  const nextShippedTexts = new Set((next.shipped ?? []).flatMap((b) => b.items))
  const shippedAdded: string[] = []
  for (const batch of next.shipped ?? []) {
    for (const item of batch.items) {
      if (!liveShippedTexts.has(item)) shippedAdded.push(`${batch.date}: ${item}`)
    }
  }
  const shippedRemoved: string[] = []
  for (const batch of live.shipped ?? []) {
    for (const item of batch.items) {
      if (!nextShippedTexts.has(item)) shippedRemoved.push(`${batch.date}: ${item}`)
    }
  }

  const removed = removedFromBrief(live, next, settled)

  return {
    new_decisions: newDecisions,
    revised_decisions: revisedDecisions,
    decisions_dropped: decisionsDropped,
    new_queued: notIn(nextQueued, liveQueued),
    queued_dropped: removed.queued,
    new_features: notIn(nextFeatures, liveFeatures),
    features_dropped: notIn(liveFeatures, nextFeatures),
    new_risks: notIn(nextRisks, liveRisks),
    risks_reassigned: risksReassigned,
    risks_dropped: removed.open_risks,
    risks_settled: removed.risks_settled,
    note_risks_missing: noteRisksMissing(next, notes, noteIds),
    shipped_added: shippedAdded,
    shipped_removed: shippedRemoved,
    fields_replaced: fieldsReplaced,
  }
}
