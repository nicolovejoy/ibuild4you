import { createHash } from 'node:crypto'

// Curator calls per project per Pacific day, every trigger counted.
export const ROUND_DAILY_CALL_CAP = 3

// How long a call in flight blocks a second one. Longer than the route's 300 s.
export const RUNNING_LOCK_MS = 5 * 60 * 1000

const pacificDayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

// YYYY-MM-DD on the Pacific calendar (en-CA formats as ISO order).
export function pacificDay(d: Date): string {
  return pacificDayFormat.format(d)
}

// Calls spent today. The stored count belongs to the day it was written, so a
// different day reads as zero.
export function callsToday(
  project: { round_draft_calls_today?: { day: string; count: number } | null },
  now: Date
): number {
  const stored = project.round_draft_calls_today
  if (!stored || stored.day !== pacificDay(now)) return 0
  return stored.count
}

// A fingerprint of what a failed draft read. The cron skips a project whose
// input is the same as the last failure, so a broken input is not retried daily.
export function failedInputKey(input: {
  briefVersion: number
  noteIds: string[]
  reportIds: string[]
  makerAnsweredAt: string | null
  payloadPastedAt: string | null
}): string {
  const parts = [
    input.briefVersion,
    [...input.noteIds].sort(),
    [...input.reportIds].sort(),
    input.makerAnsweredAt,
    input.payloadPastedAt,
  ]
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
