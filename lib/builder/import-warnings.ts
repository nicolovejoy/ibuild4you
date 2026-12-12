import { copy } from '@/lib/copy'
import { briefSizeLevel, type BriefSizeLevel } from '@/lib/agent/brief-size'
import type { PasteWarnings } from '@/lib/brief/paste-preview'

// What PUT /api/briefs answered (or, on a retry, what the first save answered).
export type SavedBriefWarnings = {
  size_chars?: number
  size_warning?: string | null
  locks_kept?: string[]
}

export type ImportWarningSplit = {
  all: string[] // every warning, in the import's order: ignored fields, locks, unstamped, size
  predicted: string[] // shown before the press: these ride to the hand-over
  unpredicted: string[] // not shown: any one of these stops the flow
}

const LEVEL_RANK: Record<BriefSizeLevel, number> = { none: 0, near: 1, over: 2 }

// Splits the import's warnings by whether the preview under the paste box
// showed them before the press. The texts are the import's own (past tense, or
// a statement about the saved brief), never the preview's forecast.
export function splitImportWarnings(args: {
  shown: PasteWarnings | null // captured at the press; null = no preview
  ignored: string[] // nextConvoImportWarnings(projectUpdate, mode) as the import computes them
  unstamped: boolean // payload.stamp === null
  saved: SavedBriefWarnings | undefined
}): ImportWarningSplit {
  const { shown, ignored, unstamped, saved } = args
  const all: string[] = []
  const predicted: string[] = []
  const unpredicted: string[] = []
  const add = (text: string, wasShown: boolean) => {
    all.push(text)
    ;(wasShown ? predicted : unpredicted).push(text)
  }

  // A project that was not loaded at the press has no 'ignored-fields' kind, so these are unpredicted.
  const ignoredShown = !!shown?.kinds.includes('ignored-fields')
  for (const text of ignored) add(text, ignoredShown)

  const kept = saved?.locks_kept ?? []
  if (kept.length > 0) {
    add(
      copy.brief.patchLocksKept(kept),
      !!shown && kept.every((topic) => shown.lockTopics.includes(topic))
    )
  }

  if (unstamped) add(copy.brief.pasteNotFromPrep, !!shown?.kinds.includes('unstamped'))

  if (saved?.size_warning) {
    const shownLevel: BriefSizeLevel = shown?.kinds.includes('size-over')
      ? 'over'
      : shown?.kinds.includes('size-near')
        ? 'near'
        : 'none'
    const savedLevel =
      typeof saved.size_chars === 'number' ? briefSizeLevel(saved.size_chars) : null
    add(
      saved.size_warning,
      !!shown &&
        savedLevel !== null &&
        savedLevel !== 'none' && // a warning on a brief that measures as fine is not one the preview forecast
        LEVEL_RANK[savedLevel] <= LEVEL_RANK[shownLevel]
    )
  }

  return { all, predicted, unpredicted }
}
