// What a brief patch changes, as text lists for the approval email and page.
//
// Nothing is matched here. The patch goes through applyBriefPatch, the same
// applier a paste uses, and the result is compared with the live brief by exact
// stored text. So the lists say what approving would really do: a locked
// decision the patch touched is not listed (the applier leaves it alone), and
// neither is a decision sent again with the same text.
import { applyBriefPatch } from '@/lib/brief/patch'
import { riskText } from '@/lib/brief/risks'
import { copy } from '@/lib/copy'
import type { BriefContent, BriefPatch } from '@/lib/types'
import type { AskedFor } from './types'

// The items of `list` that are not in `other`, in order.
function notIn(list: string[], other: string[]): string[] {
  const others = new Set(other)
  return list.filter((text) => !others.has(text))
}

export function deriveAskedFor(live: BriefContent, patch: BriefPatch): AskedFor {
  const next = applyBriefPatch(live, patch).content

  // Decisions, by topic. The applier keeps the stored topic spelling on a
  // revision, so an exact topic match is enough.
  const liveDecisions = live.decisions ?? []
  const nextDecisions = next.decisions ?? []
  const liveTextByTopic = new Map(liveDecisions.map((d) => [d.topic, d.decision]))
  const nextTopics = new Set(nextDecisions.map((d) => d.topic))

  const newDecisions: string[] = []
  const revisedDecisions: string[] = []
  for (const d of nextDecisions) {
    const was = liveTextByTopic.get(d.topic)
    if (was === undefined) newDecisions.push(`${d.topic}: ${d.decision}`)
    else if (was !== d.decision) revisedDecisions.push(copy.rounds.approval.revised(d.topic, was, d.decision))
  }
  const decisionsDropped = liveDecisions.filter((d) => !nextTopics.has(d.topic)).map((d) => d.topic)

  const liveFeatures = live.features ?? []
  const nextFeatures = next.features ?? []
  const liveQueued = live.queued ?? []
  const nextQueued = next.queued ?? []

  // A risk dropped and added again in other words is settled: the reworded one
  // is a new risk, and new risks are not listed.
  const liveRisks = (live.open_risks ?? []).map(riskText)
  const nextRisks = (next.open_risks ?? []).map(riskText)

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
    risks_settled: notIn(liveRisks, nextRisks),
    shipped_added: shippedAdded,
  }
}
