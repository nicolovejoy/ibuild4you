// Checks the curator's `submit_round` answer the way a pasted payload would be
// checked. The answer becomes a next-convo payload string, and that string goes
// through the same parser, patch normalizer and applier a real paste uses, so
// the verdicts cannot drift from the paste path. Pure: nothing is written.
import { nextConvoImportWarnings, parseNextConvoPayload } from '@/lib/api/import-payload'
import { applyBriefPatch, normalizeBriefPatch } from '@/lib/brief/patch'
import { pastePreviewLines, type PastePreviewLine } from '@/lib/brief/paste-preview'
import type { BriefContent, PrepStamp } from '@/lib/types'
import { deriveAskedFor } from './asked-for'
import { checkMemoryUpdates } from './memory'
import type { AskedFor, MemoryName, MemoryRefusal, MemoryUpdate } from './types'

export type RoundValidation =
  | {
      ok: true
      payload: string
      previewLines: PastePreviewLine[]
      warnings: string[]
      locksTouched: string[]
      // What the patch changes in the brief, as text lists.
      askedFor: AskedFor
      memory: { accepted: MemoryUpdate[]; refused: MemoryRefusal[] }
      curatorNotes: { summary_for_builder: string; concerns: string[] }
    }
  | {
      ok: false
      code: 'invalid_payload' | 'drop_unmatched' | 'no_welcome'
      message: string
      unmatched?: Record<string, string[]>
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

export function validateSubmission(args: {
  input: Record<string, unknown>
  stamp: Required<PrepStamp>
  liveBrief: BriefContent
  liveVersion: number
  currentMode: 'discover' | 'converge' | undefined
  memory: Record<MemoryName, string>
}): RoundValidation {
  const { input, stamp, liveBrief, liveVersion, currentMode, memory } = args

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

  return {
    ok: true,
    payload,
    previewLines: pastePreviewLines(payload, liveBrief, liveVersion),
    warnings: nextConvoImportWarnings(parsed.value.projectUpdate, currentMode),
    locksTouched: applied.locksTouched,
    askedFor: deriveAskedFor(liveBrief, patch),
    memory: checkMemoryUpdates(memory, input.memory_updates),
    curatorNotes: {
      summary_for_builder: typeof input.summary_for_builder === 'string' ? input.summary_for_builder : '',
      concerns: Array.isArray(input.concerns) ? input.concerns.filter((c): c is string => typeof c === 'string') : [],
    },
  }
}
