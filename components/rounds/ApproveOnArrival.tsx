'use client'

import { useEffect, useState } from 'react'
import { apiFetch } from '@/lib/firebase/api-fetch'
import { copy } from '@/lib/copy'
import { approveOutcome, withoutApprove, type ApproveOutcome } from '@/lib/rounds/approve-outcome'
import { RoundResultSummary } from './RoundResultSummary'

// =============================================================================
// The approval email's link opens /rounds/<id>?approve=1. Opening it changes
// nothing (mail scanners open links, but they have no session, so the page
// sends them to sign-in). Once signed in, this approves the draft with one
// Bearer POST, with no confirm click. The Review page's Approve button mounts
// it too.
//
// One POST per page: React strict mode, a remount and the login page's double
// navigation all await the first call's promise (startApprove). The effect's
// cleanup never cancels the request. Same pattern as
// components/admin/MakeIssueOnArrival.tsx.
// =============================================================================

const t = copy.rounds.page

interface RequestOptions {
  busyDelayMs?: number
  busyRetries?: number
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * One POST that approves the draft, mapped to an outcome. While another
 * approve holds the draft (409 in_progress), waits and posts again, up to
 * `busyRetries` more times. Never throws.
 */
export async function requestApprove(
  draftId: string,
  opts: RequestOptions = {}
): Promise<ApproveOutcome> {
  const { busyDelayMs = 5000, busyRetries = 30 } = opts
  let outcome: ApproveOutcome = { kind: 'busy' }
  for (let attempt = 0; attempt <= busyRetries; attempt++) {
    if (attempt > 0) await wait(busyDelayMs)
    try {
      const response = await apiFetch(`/api/rounds/${draftId}/approve`, { method: 'POST' })
      let body: unknown = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      outcome = approveOutcome(response.status, body)
    } catch {
      return { kind: 'failed', message: t.network }
    }
    if (outcome.kind !== 'busy') return outcome
  }
  return outcome
}

// One approve per draft id for the life of the page.
const started = new Map<string, Promise<ApproveOutcome>>()

export function startApprove(draftId: string, opts?: RequestOptions): Promise<ApproveOutcome> {
  let promise = started.get(draftId)
  if (!promise) {
    promise = requestApprove(draftId, opts)
    started.set(draftId, promise)
  }
  return promise
}

// A stale draft was closed by the approve; the page asks for a new one.
type RebuildOutcome = { kind: 'ready'; draftId: string } | { kind: 'failed'; reason: string }

/** One POST /api/rounds for the draft's brief, mapped to an outcome. Never throws. */
async function requestRebuild(projectId: string): Promise<RebuildOutcome> {
  try {
    const response = await apiFetch('/api/rounds', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: projectId }),
    })
    const data = ((await response.json().catch(() => null)) ?? {}) as Record<string, unknown>
    if (response.status === 200 && data.state === 'pending' && typeof data.draft_id === 'string') {
      return { kind: 'ready', draftId: data.draft_id }
    }
    if (response.status === 200 && data.state === 'failed') {
      return { kind: 'failed', reason: String(data.message ?? '') }
    }
    if (response.status === 409) return { kind: 'failed', reason: t.rebuildBusy }
    if (response.status === 429) return { kind: 'failed', reason: t.rebuildDailyCap }
    return {
      kind: 'failed',
      reason: typeof data.error === 'string' ? data.error : t.http(response.status),
    }
  } catch {
    return { kind: 'failed', reason: t.network }
  }
}

// One rebuild per stale draft id for the life of the page: each one is a
// curator call, so a remount must not start a second.
const rebuilds = new Map<string, Promise<RebuildOutcome>>()

function startRebuild(draftId: string, projectId: string): Promise<RebuildOutcome> {
  let promise = rebuilds.get(draftId)
  if (!promise) {
    promise = requestRebuild(projectId)
    rebuilds.set(draftId, promise)
  }
  return promise
}

const BOX = 'bg-white rounded-lg border p-4 text-sm'
const BUTTON =
  'ml-3 px-3 py-1 text-sm border border-gray-200 rounded text-brand-charcoal hover:border-brand-navy hover:text-brand-navy'

export function ApproveOnArrival({
  draftId,
  projectId,
  slug,
  busyDelayMs,
}: {
  draftId: string
  // The draft's own project, for asking for a new draft when this one is stale.
  projectId: string
  slug: string
  busyDelayMs?: number
}) {
  // null means working
  const [outcome, setOutcome] = useState<ApproveOutcome | null>(null)
  // null means not asked for, or still being made
  const [rebuild, setRebuild] = useState<RebuildOutcome | null>(null)

  useEffect(() => {
    const next = withoutApprove(window.location.href)
    if (next !== null) window.history.replaceState(null, '', next)
    let live = true
    startApprove(draftId, { busyDelayMs }).then((o) => {
      if (live) setOutcome(o)
    })
    return () => {
      live = false
    }
    // busyDelayMs only matters to the first call for this id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId])

  useEffect(() => {
    if (outcome?.kind !== 'stale') return
    let live = true
    startRebuild(draftId, projectId).then((r) => {
      if (live) setRebuild(r)
    })
    return () => {
      live = false
    }
  }, [outcome, draftId, projectId])

  const retry = () => {
    setOutcome(null)
    // Store the retry's promise, so a remount shows the retry's outcome and
    // not the failure stored by the first call.
    const p = requestApprove(draftId, { busyDelayMs })
    started.set(draftId, p)
    p.then(setOutcome)
  }

  const retryButton = (
    <button type="button" onClick={retry} className={BUTTON}>
      {t.retry}
    </button>
  )

  const statusClass = `${BOX} border-gray-200 text-brand-charcoal`
  const alertClass = `${BOX} border-red-200 text-red-700`

  if (outcome === null) {
    return (
      <div role="status" className={statusClass}>
        {t.working}
      </div>
    )
  }

  switch (outcome.kind) {
    case 'applied':
      return <RoundResultSummary result={outcome.result} slug={slug} />
    case 'busy':
      return (
        <div role="alert" className={alertClass}>
          {t.busy}
          {retryButton}
        </div>
      )
    case 'stale':
      return (
        <div role="status" className={`${statusClass} space-y-2`}>
          <p>{t.stale}</p>
          {rebuild?.kind === 'ready' && (
            <p>
              <span>{t.rebuilt}</span>{' '}
              <a href={`/rounds/${rebuild.draftId}`} className="underline text-brand-navy">
                {t.rebuiltLink}
              </a>
            </p>
          )}
          {rebuild?.kind === 'failed' && <p>{t.rebuildFailed(rebuild.reason)}</p>}
        </div>
      )
    case 'closed':
      return (
        <div role="status" className={statusClass}>
          {closedSentence(outcome.state)}
        </div>
      )
    case 'apply_failed':
      if (outcome.code === 'interrupted') {
        return (
          <div role="alert" className={alertClass}>
            {t.interrupted}
          </div>
        )
      }
      // A failed read saved nothing and put the draft back to pending, so a
      // second approve may work. Any other code closed the draft.
      return (
        <div role="alert" className={alertClass}>
          {t.applyFailed(outcome.message)}
          {outcome.code === 'read_failed' && retryButton}
        </div>
      )
    case 'forbidden':
      return (
        <div role="alert" className={alertClass}>
          {t.forbidden}
        </div>
      )
    case 'not_found':
      return (
        <div role="alert" className={alertClass}>
          {t.notFound}
        </div>
      )
    case 'failed':
      return (
        <div role="alert" className={alertClass}>
          {outcome.message}
          {retryButton}
        </div>
      )
  }
}

/**
 * The sentence for a draft that cannot be approved now, by its state. The page's
 * Review case uses it too; `applyErrorCode` is the draft's `apply_error.code`.
 */
export function closedSentence(state: string, applyErrorCode?: string | null): string {
  if (state === 'apply_failed' && applyErrorCode === 'interrupted') return t.interrupted
  // Not closed: another approve holds it right now.
  if (state === 'applying') return t.busy
  const closed: Record<string, string> = t.closed
  return closed[state] ?? t.closed.apply_failed
}
