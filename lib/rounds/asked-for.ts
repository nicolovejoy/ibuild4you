// What a brief patch changes, as text lists for the approval email and page.
//
// Nothing is matched here. The patch goes through applyBriefPatch, the same
// applier a paste uses, and the result is compared with the live brief by exact
// stored text. So the lists say what approving would really do: a locked
// decision the patch touched is not listed (the applier leaves it alone), and
// neither is a decision sent again with the same text.
import { applyBriefPatch } from '@/lib/brief/patch'
import { riskOwner, riskText } from '@/lib/brief/risks'
import { copy } from '@/lib/copy'
import type { BriefContent, BriefPatch } from '@/lib/types'
import type { AskedFor } from './types'

// The items of `list` that are not in `other`, in order.
function notIn(list: string[], other: string[]): string[] {
  const others = new Set(other)
  return list.filter((text) => !others.has(text))
}

// The brief's text fields a patch can replace whole.
const TEXT_FIELDS = ['problem', 'target_users', 'constraints', 'additional_context'] as const

export function deriveAskedFor(live: BriefContent, patch: BriefPatch): AskedFor {
  const next = applyBriefPatch(live, patch).content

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

  // A risk dropped and added again in other words is settled, and the reworded
  // one is a new risk.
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

  // Shipped items, batch by batch: what a date holds now that it did not before.
  const shippedAdded: string[] = []
  for (const batch of next.shipped ?? []) {
    const before = (live.shipped ?? []).find((b) => b.date === batch.date)?.items ?? []
    for (const item of notIn(batch.items, before)) shippedAdded.push(`${batch.date}: ${item}`)
  }

  return {
    new_decisions: newDecisions,
    revised_decisions: revisedDecisions,
    decisions_dropped: decisionsDropped,
    new_queued: notIn(nextQueued, liveQueued),
    queued_dropped: notIn(liveQueued, nextQueued),
    new_features: notIn(nextFeatures, liveFeatures),
    features_dropped: notIn(liveFeatures, nextFeatures),
    new_risks: notIn(nextRisks, liveRisks),
    risks_reassigned: risksReassigned,
    risks_settled: notIn(liveRisks, nextRisks),
    shipped_added: shippedAdded,
    fields_replaced: fieldsReplaced,
  }
}
