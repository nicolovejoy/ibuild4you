import { copy } from '@/lib/copy'
import type { RoundDraftState, RoundResult } from './types'

// =============================================================================
// The approval email's link opens /rounds/<id>?approve=1. Opening it changes
// nothing; the page, once the visitor is signed in, makes one Bearer POST to
// /api/rounds/<id>/approve (components/rounds/ApproveOnArrival.tsx). This file
// reads that POST's answer and strips the param from the address. Pure, no I/O,
// safe on the client.
// =============================================================================

export const APPROVE_PARAM = 'approve'

export type ApproveOutcome =
  | { kind: 'applied'; result: RoundResult }
  | { kind: 'busy' }
  | { kind: 'stale' }
  | { kind: 'closed'; state: RoundDraftState }
  | { kind: 'apply_failed'; code: string; message: string }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  | { kind: 'failed'; message: string }

const STATES: readonly RoundDraftState[] = [
  'pending',
  'applying',
  'applied',
  'apply_failed',
  'stale',
  'superseded',
  'dismissed',
  'expired',
  'failed',
]

const isState = (value: unknown): value is RoundDraftState =>
  typeof value === 'string' && (STATES as readonly string[]).includes(value)

/** Reads the status and JSON body of POST /api/rounds/[id]/approve. */
export function approveOutcome(status: number, body: unknown): ApproveOutcome {
  const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const error = typeof data.error === 'string' ? data.error : null

  if (status === 200) {
    if (data.result && typeof data.result === 'object') {
      return { kind: 'applied', result: data.result as RoundResult }
    }
    return { kind: 'failed', message: copy.rounds.page.http(status) }
  }
  if (status === 401 || status === 403) return { kind: 'forbidden' }
  if (status === 404) return { kind: 'not_found' }
  if (status === 409) {
    if (error === 'in_progress') return { kind: 'busy' }
    if (error === 'stale') return { kind: 'stale' }
    if (error === 'not_pending' && isState(data.state)) return { kind: 'closed', state: data.state }
    if (error === 'apply_failed') {
      return {
        kind: 'apply_failed',
        code: typeof data.code === 'string' ? data.code : '',
        message: typeof data.message === 'string' ? data.message : '',
      }
    }
  }
  return { kind: 'failed', message: error || copy.rounds.page.http(status) }
}

/**
 * The same address without the `approve` parameter (path, query and hash), for
 * replacing the address bar once the intent is taken. Null when there is no
 * `approve` parameter. `href` is an absolute URL or a path.
 */
export function withoutApprove(href: string): string | null {
  // The base only serves a bare path; an absolute href ignores it.
  const url = new URL(href, 'http://localhost')
  if (!url.searchParams.has(APPROVE_PARAM)) return null
  url.searchParams.delete(APPROVE_PARAM)
  return url.pathname + url.search + url.hash
}
