// Shared types for round drafts: the app drafts a brief's next round and the
// owner approves it. One `round_drafts` document per attempt. Spec:
// docs/superpowers/specs/2026-12-03-round-draft-approve-design.md
import type { AnthropicUsage } from '@/lib/observability/anthropic-pricing'
import type { PrepStamp } from '@/lib/types'

// `pending` waits for the owner. `failed` never became pending (the curator
// call or its validation failed). The rest are what happens to a pending draft;
// `applying`, `applied`, `apply_failed`, `superseded` and `dismissed` are
// written by the approve slice, not by drafting.
export type RoundDraftState =
  | 'pending'
  | 'applying'
  | 'applied'
  | 'apply_failed'
  | 'stale'
  | 'superseded'
  | 'dismissed'
  | 'expired'
  | 'failed'

export type RoundFailCode =
  | 'no_brief'
  | 'over_budget'
  | 'model_failed'
  | 'invalid_payload'
  | 'drop_unmatched'
  | 'no_welcome'
  | 'rewrite_over_budget'

// What a rewrite did to the brief, for the approval email and the review page.
export type RewriteCountKey = 'decisions' | 'features' | 'open_risks' | 'queued' | 'shipped_items'
export type RewriteSummary = {
  size_before: number // briefSizeChars of the live brief
  size_after: number // briefSizeChars of the brief the paste will save
  counts: Record<RewriteCountKey, { before: number; after: number }>
  // Topics of locked decisions the model's brief left out or reworded. The paste keeps them as they were.
  locks_restored: string[]
}

// The numbers of a rewrite that was refused for its size. Characters, by
// briefSizeChars; `budget` is BRIEF_CHAR_BUDGET as it stood at the time.
export type RewriteFailSizes = { size_before: number; size_after: number; budget: number }

// The curator's three memory files, per brief. Fixed names.
export type MemoryName = 'about' | 'voice' | 'promises'
export const MEMORY_NAMES: readonly MemoryName[] = ['about', 'voice', 'promises']

// Characters, per file and for the three together.
export const MEMORY_FILE_CAP = 4000
export const MEMORY_TOTAL_CAP = 10000

// One whole new text for one memory file, as the model returns it.
export type MemoryUpdate = { file: MemoryName; text: string }

// An update code did not accept. `file` is a string because an unknown name is
// one of the reasons.
export type MemoryRefusal = {
  file: string
  reason: 'unknown_file' | 'over_file_cap' | 'over_total_cap'
}

// What the patch changes in the brief, as text, derived by code: fifteen lists
// that between them cover everything applyBriefPatch can change, and what a
// whole rewritten brief can change besides: shipped_removed, which a patch
// never fills. Every entry is one display line.
export type AskedFor = {
  new_decisions: string[] // "Topic: text"
  revised_decisions: string[] // worded by copy.rounds.approval.revised
  decisions_dropped: string[] // topics
  new_queued: string[]
  queued_dropped: string[] // live texts gone from queued and not in shipped (removedFromBrief)
  new_features: string[]
  features_dropped: string[]
  new_risks: string[] // risk texts added
  risks_reassigned: string[] // worded by copy.rounds.approval.reassigned
  // Live risk texts gone that no folded note settles. A draft stored before
  // this list existed has none: read a missing one as empty.
  risks_dropped: string[]
  risks_settled: string[] // live risk texts gone that a folded note settles
  // Open risks a folded note added that the brief to be saved does not hold and
  // no folded note settles (noteRisksMissing). A draft stored before this list
  // existed has none: read a missing one as empty.
  note_risks_missing: string[]
  shipped_added: string[] // "DATE: item"
  shipped_removed: string[] // "DATE: item", the date it had in the live brief; always empty for a patch
  fields_replaced: string[] // names of replaced text fields, from copy.rounds.approval.fieldLabels
}

// One removed item's display sentence: the curator's words on what happened to
// an open risk or queued item the app lists as removed (roundDrops). Matched by
// code at draft time; `text` is the live brief's text exactly as asked_for has
// it, `reason` one line of at most REASON_MAX_WORDS words.
export type RemovedReason = { text: string; reason: string }

// The step approving the draft would take after the import.
export type RoundNextStep = { kind: 'start' | 'remind'; conversation_number: number }

// What approving did. Null on the draft until an approve saved the brief.
export type RoundResult = {
  brief_version: number
  // What the import did to the open conversation; null when that step threw.
  import_applied: 'no_session' | 'maker_replied' | 'applied' | null
  // What ran after the import. 'none': the import only, because its answer did
  // not match the draft's next step.
  step: 'start' | 'remind' | 'none'
  // The first step that failed after the brief was saved, or null.
  failed_step: 'config' | 'start' | 'email' | null
  failed_message: string | null
  session_number: number | null
  // Whether the conversation the approve started opens with a welcome message.
  // Null unless `step` is 'start' and the start worked. A result stored before
  // 2026-12-20 has none: read a missing one as null.
  welcome_posted?: boolean | null
  emailed_to: string[]
  suppressed: boolean
  memory_written: MemoryName[]
}

export interface RoundDraft {
  project_id: string
  state: RoundDraftState
  created_at: string
  trigger: 'cron' | 'manual'
  // Built by code from what the draft read, never from the model.
  stamp: Required<PrepStamp>
  // The two timestamps the draft's "something to do" condition rested on, as
  // read at draft time. A change to payload_pasted_at makes the draft stale.
  basis: { payload_pasted_at: string | null; maker_answered_at: string | null }
  // The next-convo JSON as a string, exactly the shape a paste takes, with
  // _payload_type and _prep_stamp added by code.
  payload: string
  // The texts of pastePreviewLines for this payload.
  preview_lines: string[]
  // Code-derived lists of what the patch changes. Null on a draft that failed.
  asked_for: AskedFor | null
  curator_notes: { summary_for_builder: string; concerns: string[] } | null
  // What a whole-brief rewrite changed; null for a patch. A draft stored
  // before rewrites existed has none: read a missing one as null.
  rewrite?: RewriteSummary | null
  // The curator's one-line reason for each removed item it wrote one for,
  // matched to the items roundDrops lists. A draft stored before 2026-12-16
  // has none: read a missing one as empty.
  removed_reasons?: RemovedReason[]
  // Topics of locked decisions with a contest waiting on the live brief at
  // draft time. A draft stored before 2026-12-16 has none: read missing as empty.
  contested_topics?: string[]
  // Held until approve; nothing is written to memory while a draft is pending.
  memory_updates: MemoryUpdate[]
  memory_refused: MemoryRefusal[]
  // Null on a draft that failed: nothing will be approved.
  next_step: RoundNextStep | null
  // The approval email of a pending draft: its subject and text as built at
  // draft time (the HTML is rebuilt from the text at send). `sent_at` is null
  // until it was really mailed. Null on a failed draft, or when the email
  // could not be built. `send_claimed_at` is set while one call is sending it
  // (so it is mailed at most once), cleared to null when that send did not go;
  // it stays set when the mail went but `sent_at` could not be written, or when
  // the send died midway. `resend_claimed_at` is set, and never cleared, when
  // the cron took over such a dead claim to mail the draft one more time.
  email: null | {
    subject: string
    text: string
    sent_at: string | null
    send_claimed_at?: string | null
    resend_claimed_at?: string | null
  }
  model: string
  usage: AnthropicUsage
  cost_usd: number
  warnings: string[]
  // Topics of locked decisions the patch touched; the server keeps the locks.
  locks_touched: string[]
  result: RoundResult | null
  // `sizes` is set only for `rewrite_over_budget`; a draft stored before
  // 2026-12-13 has the size only in `message`.
  error: {
    code: RoundFailCode
    message: string
    unmatched?: Record<string, string[]>
    sizes?: RewriteFailSizes
  } | null
  // Written by approve. A draft stored before the approve slice has none of
  // the three: read a missing one as null.
  // When the current claim was taken (state `applying`).
  applying_at?: string | null
  // The owner's address whose approve claimed the draft.
  approved_by?: string | null
  // Why an approve saved nothing (state `apply_failed`). `error` is the
  // drafting failure; this one is the approve's.
  apply_error?: { code: string; message: string } | null
}
