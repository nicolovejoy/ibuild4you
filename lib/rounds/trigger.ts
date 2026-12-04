// The daily check's decision: whether the cron drafts a round for one project.
// Pure, so the cron route only gathers the inputs and logs the answer.
// Spec: docs/superpowers/specs/2026-12-03-round-draft-approve-design.md, section 3.
import { makerAnsweredAt } from '@/lib/projects/maker-answered'
import { callsToday, failedInputKey } from './budget'

export type CronSkipReason =
  | 'pending_fresh' // a draft already waits and still fits
  | 'approve_running' // an approve holds its claim
  | 'maker_not_answered' // no answer since the last import
  | 'notes_behind' // the note writer has not caught up
  | 'nothing_new' // no unfolded note and no unfolded report
  | 'called_today' // a curator call was already made this Pacific day
  | 'same_failed_input' // same input as the last failed attempt
  | 'same_dismissed_input' // same input as the draft the owner last dismissed

export interface CronDecisionInput {
  // From closeUnfitPending: what the project's pending draft is now.
  pending: 'none' | 'fresh' | 'applying'
  project: {
    payload_pasted_at?: string | null
    last_maker_message_at?: string | null
    last_maker_email_at?: string | null
    last_email_at?: string | null
    notes_through_at?: string | null
    round_draft_calls_today?: { day: string; count: number } | null
    round_draft_failed_key?: string | null
    round_draft_dismissed_key?: string | null
  }
  // The prep's stamp: the live brief version, unfolded note ids, unfolded report ids.
  stamp: { brief_version: number; note_ids: string[]; report_ids: string[] }
}

// The spec's six conditions, then the dismissed one (issue #332), checked in
// the order of CronSkipReason.
export function cronDecision(
  input: CronDecisionInput,
  now: Date
): { draft: true } | { draft: false; reason: CronSkipReason } {
  const { project, stamp } = input

  // 1. No draft waiting. A stale or expired one was already closed by
  // closeUnfitPending and reads as 'none'.
  if (input.pending === 'fresh') return { draft: false, reason: 'pending_fresh' }
  if (input.pending === 'applying') return { draft: false, reason: 'approve_running' }

  // 2. The maker answered since the last import (any answer when there was none).
  // ISO timestamps in UTC compare correctly as strings.
  const answeredAt = makerAnsweredAt(project)
  const pastedAt = project.payload_pasted_at ?? null
  if (!answeredAt || (pastedAt && answeredAt <= pastedAt)) {
    return { draft: false, reason: 'maker_not_answered' }
  }

  // 3. The note writer has caught up with the later of the last chat message
  // and the last email.
  const chatAt = project.last_maker_message_at ?? null
  const emailAt = project.last_email_at ?? null
  const latest = chatAt && emailAt ? (chatAt > emailAt ? chatAt : emailAt) : (chatAt ?? emailAt)
  const notesThrough = project.notes_through_at ?? null
  if (latest && (!notesThrough || notesThrough < latest)) {
    return { draft: false, reason: 'notes_behind' }
  }

  // 4. Something is new: an unfolded note or an unfolded build report.
  if (stamp.note_ids.length === 0 && stamp.report_ids.length === 0) {
    return { draft: false, reason: 'nothing_new' }
  }

  // 5. No curator call yet this Pacific day, whatever triggered it.
  if (callsToday(project, now) > 0) return { draft: false, reason: 'called_today' }

  // 6. Not the same input as the last failed attempt.
  const key = failedInputKey({
    briefVersion: stamp.brief_version,
    noteIds: stamp.note_ids,
    reportIds: stamp.report_ids,
    makerAnsweredAt: answeredAt,
    payloadPastedAt: pastedAt,
  })
  if (project.round_draft_failed_key && project.round_draft_failed_key === key) {
    return { draft: false, reason: 'same_failed_input' }
  }

  // 7. Not the same input as the draft the owner last dismissed: a Dismiss is
  // final until something new arrives. A press of "Draft the round now" never
  // comes through here, so it still drafts.
  if (project.round_draft_dismissed_key && project.round_draft_dismissed_key === key) {
    return { draft: false, reason: 'same_dismissed_input' }
  }

  return { draft: true }
}
