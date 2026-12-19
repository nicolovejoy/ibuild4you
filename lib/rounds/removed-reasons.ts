// The curator's one-sentence reason for each open risk or queued item a round
// takes out of the brief, matched to the items the app lists as removed. The
// app decides what is listed (removedFromBrief, through asked_for); a sentence
// is only display text for one of those items. Pure: validate.ts calls it.
import { matchKey } from '@/lib/brief/patch'
import { REASON_MAX_WORDS, cutWords } from './round-top'
import type { RemovedReason } from './types'

// The convention removed.ts uses: an empty key compares by the exact text.
function keyOf(text: string): string {
  return matchKey(text) || `\0${text}`
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

// `raw` is the model's `removed_items`, untrusted. `listed` is the live texts
// the app lists as removed, risks then queued items. Returns one entry per
// listed item that has a sentence, in `listed` order, under the listed text.
export function removedReasons(raw: unknown, listed: string[]): RemovedReason[] {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, string>()
  for (const entry of raw) {
    if (!isPlainObject(entry) || typeof entry.text !== 'string' || typeof entry.reason !== 'string') continue
    const reason = cutWords(entry.reason, REASON_MAX_WORDS)
    if (reason === '') continue
    const key = keyOf(entry.text.trim())
    if (!byKey.has(key)) byKey.set(key, reason)
  }
  const out: RemovedReason[] = []
  const seen = new Set<string>()
  for (const text of listed) {
    const key = keyOf(text)
    const reason = byKey.get(key)
    if (reason === undefined || seen.has(text)) continue
    seen.add(text)
    out.push({ text, reason })
  }
  return out
}
