import type { BriefContent, PrepStamp } from '@/lib/types'
import { parsePrepStamp } from '@/lib/api/brief-notes'
import { copy } from '@/lib/copy'
import { parseLooseJson } from '@/lib/utils'

// Pure parsers for the two pasted JSON payload shapes:
//   - "new-project" → consumed by POST /api/projects (Dashboard's Import JSON modal)
//   - "next-convo"  → consumed by PATCH /api/projects + new brief revision (Brief tab)
//
// Both payloads may include `_payload_type` as their first key as a self-identifying
// marker. When present, parsers reject a mismatch with a clear "wrong place" error.
// When absent, parsers proceed (backward compatible with hand-rolled blobs).

export type ParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string }

export interface NewProjectPayload {
  title: string
  [key: string]: unknown
}

// `stamp` is the `_prep_stamp` the comms agent copied back from the prep
// (#229), or null when absent or malformed (old prep, hand-written JSON).
export type NextConvoPayload =
  | { mode: 'multi'; brief: BriefContent; projectUpdate: Record<string, unknown>; stamp: PrepStamp | null }
  | {
      mode: 'patch'
      patch: Record<string, unknown>
      // true only when the payload had no "brief" or "brief_patch" and the patch is the empty one read in its place
      implicit?: true
      projectUpdate: Record<string, unknown>
      stamp: PrepStamp | null
    }
  | { mode: 'brief-only'; brief: unknown; stamp: PrepStamp | null }

// Fields the next-convo import handler accepts and forwards to PATCH /api/projects.
// Kept here as a constant so tests can lockstep-check the prompt schema against this.
export const NEXT_CONVO_IMPORT_FIELDS = [
  'welcome_message',
  'nudge_message',
  'identity',
  'context',
  'session_mode',
  'seed_questions',
  'builder_directives',
] as const

function parseJsonObject(raw: string): ParseResult<Record<string, unknown>> {
  let parsed: unknown
  try {
    parsed = parseLooseJson(raw)
  } catch {
    return { ok: false, error: 'Invalid JSON — check the format and try again' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'JSON must be an object' }
  }
  return { ok: true, value: parsed as Record<string, unknown> }
}

export function parseNewProjectPayload(raw: string): ParseResult<NewProjectPayload> {
  const parsed = parseJsonObject(raw)
  if (!parsed.ok) return parsed

  const obj = parsed.value
  if (obj._payload_type !== undefined && obj._payload_type !== 'new-project') {
    return {
      ok: false,
      error: `This is a "${obj._payload_type}" payload — paste it into the Brief tab inside the project, not the New Project modal.`,
    }
  }
  delete obj._payload_type

  if (!obj.title || typeof obj.title !== 'string' || !obj.title.trim()) {
    return { ok: false, error: 'JSON must include a "title" field' }
  }
  return { ok: true, value: obj as NewProjectPayload }
}

export function parseNextConvoPayload(raw: string): ParseResult<NextConvoPayload> {
  const parsed = parseJsonObject(raw)
  if (!parsed.ok) return parsed

  const obj = parsed.value
  if (obj._payload_type !== undefined && obj._payload_type !== 'next-convo') {
    return {
      ok: false,
      error: `This is a "${obj._payload_type}" payload — paste it into the Dashboard's "Import JSON" modal, not the Brief tab.`,
    }
  }
  delete obj._payload_type
  // Pulled off before either mode so it never lands in the brief content.
  const stamp = parsePrepStamp(obj._prep_stamp)
  delete obj._prep_stamp

  // A payload carries a whole "brief" or a "brief_patch" (only what changed), never both.
  // Checked by key presence, so `"brief_patch": null` is refused rather than ignored.
  const hasPatch = obj.brief_patch !== undefined
  if (hasPatch && obj.brief !== undefined) {
    return { ok: false, error: copy.brief.pasteBothBriefAndPatch }
  }
  if (hasPatch && (!obj.brief_patch || typeof obj.brief_patch !== 'object' || Array.isArray(obj.brief_patch))) {
    return { ok: false, error: copy.brief.pastePatchNotObject }
  }

  // A payload with no brief at all, none of the brief's own keys at its top
  // level, and at least one config field (welcome_message and the rest, or the
  // legacy session_opener) is a round that changed nothing in the brief (a comms
  // agent that left `brief_patch` out). Read it as an empty patch so the notes
  // still fold and the welcome still imports. Without a config field it is not
  // recognisably a next-convo round ({}, a new-project payload, stray JSON), so it
  // stays the legacy shape and the server refuses it as an empty brief.
  const BRIEF_KEYS = [
    'problem',
    'target_users',
    'features',
    'constraints',
    'additional_context',
    'decisions',
    'open_risks',
    'shipped',
    'queued',
  ]
  const hasConfigField =
    obj.session_opener !== undefined || NEXT_CONVO_IMPORT_FIELDS.some((f) => obj[f] !== undefined)
  const noBriefAtAll =
    obj.brief === undefined && !hasPatch && hasConfigField && !BRIEF_KEYS.some((k) => obj[k] !== undefined)

  if (obj.brief || hasPatch || noBriefAtAll) {
    const projectUpdate: Record<string, unknown> = {}
    // session_opener is a legacy alias for welcome_message; explicit welcome_message wins
    if (obj.session_opener !== undefined) projectUpdate.welcome_message = obj.session_opener
    for (const field of NEXT_CONVO_IMPORT_FIELDS) {
      if (obj[field] !== undefined) projectUpdate[field] = obj[field]
    }
    if (hasPatch) {
      return {
        ok: true,
        value: { mode: 'patch', patch: obj.brief_patch as Record<string, unknown>, projectUpdate, stamp },
      }
    }
    if (noBriefAtAll) {
      return { ok: true, value: { mode: 'patch', patch: {}, implicit: true, projectUpdate, stamp } }
    }
    return {
      ok: true,
      value: { mode: 'multi', brief: obj.brief as BriefContent, projectUpdate, stamp },
    }
  }

  // Legacy: whole payload is brief content
  return { ok: true, value: { mode: 'brief-only', brief: obj, stamp } }
}

export type SessionMode = 'discover' | 'converge'

// Warn about mode-scoped fields that the agent will ignore for the effective mode.
// Effective mode: payload session_mode if valid, else the project's current mode, else discover.
// Since #192, seed_questions only reach the agent in discover; builder_directives only in converge.
// A field counts as present only when it is a non-empty array.
export function nextConvoImportWarnings(
  projectUpdate: Record<string, unknown>,
  currentMode: SessionMode | undefined,
  // 'before' words the same warnings as a forecast, for the line shown before the press.
  when: 'before' | 'after' = 'after',
): string[] {
  const payloadMode = projectUpdate.session_mode
  const effective: SessionMode =
    payloadMode === 'discover' || payloadMode === 'converge'
      ? payloadMode
      : (currentMode ?? 'discover')

  const isPresent = (value: unknown) => Array.isArray(value) && value.length > 0
  const warnings: string[] = []
  if (effective === 'converge' && isPresent(projectUpdate.seed_questions)) {
    warnings.push(when === 'before' ? copy.brief.importIgnoredSeedQuestionsForecast : copy.brief.importIgnoredSeedQuestions)
  }
  if (effective === 'discover' && isPresent(projectUpdate.builder_directives)) {
    warnings.push(when === 'before' ? copy.brief.importIgnoredDirectivesForecast : copy.brief.importIgnoredDirectives)
  }
  return warnings
}
