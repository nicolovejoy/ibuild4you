import { prepSizeMode } from '@/lib/agent/next-convo-prompt'
import type { BriefContent } from '@/lib/types'

// Why "Copy what's new" is off, or null when it can be pressed. It drives the
// button's disabled state from the Brief tab's caches, and the same check runs
// again at click time on fresh reads.
//
// A round that needs the whole brief (none yet, or over budget) cannot be a
// patch from memory, so the full prep is the way. `brief_moved` is a brief that
// is not the version the last import produced, so the comms conversation does
// not hold it. It misses a round the app drafted and an owner approved (that
// sets `payload_pasted_version` too); the version check in `whatsNewHeader`
// covers that.
//
// `undefined` means "not loaded yet" for every input and never blocks;
// `pastedVersion: null` means "loaded, never pasted".
export type WhatsNewBlock = 'no_brief' | 'over_budget' | 'brief_moved' | 'nothing_new' | null

export function whatsNewBlock(args: {
  briefContent: BriefContent | null | undefined
  briefVersion: number | undefined
  pastedVersion: number | null | undefined
  noteCount: number | undefined
  reportCount: number | undefined
}): WhatsNewBlock {
  const { briefContent, briefVersion, pastedVersion, noteCount, reportCount } = args

  if (briefContent !== undefined) {
    const mode = prepSizeMode(briefContent)
    if (mode === 'no_brief' || mode === 'over_budget') return mode
  }

  if (
    briefVersion !== undefined &&
    pastedVersion !== undefined &&
    (pastedVersion === null || pastedVersion !== briefVersion)
  ) {
    return 'brief_moved'
  }

  if (noteCount === 0 && reportCount === 0) return 'nothing_new'
  return null
}
