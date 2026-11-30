'use client'

import { useEffect, useState } from 'react'
import { apiFetch } from '@/lib/firebase/api-fetch'
import { copy } from '@/lib/copy'
import {
  makeIssueOutcome,
  withoutMakeIssue,
  type MakeIssueOutcome,
} from '@/lib/feedback/issue-link'
import type { Feedback } from '@/lib/types'

// =============================================================================
// The notification email's "Make GitHub issue" link opens the inbox with
// ?id=<id>&make=issue (#281 PR 2). This makes the issue with one authenticated
// POST and goes to it on GitHub. The link itself creates nothing: mail scanners
// open links, but they have no session, so the page sends them to sign-in.
//
// One POST per page: React strict mode, a remount and the login page's double
// navigation all await the first call's promise (startMakeIssue). The effect's
// cleanup never cancels the request.
// =============================================================================

interface RequestOptions {
  busyDelayMs?: number
  busyRetries?: number
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * One POST that makes the issue (or returns the one that exists), mapped to an
 * outcome. While another call holds the item (409), waits and posts again, up
 * to `busyRetries` more times. Never throws.
 */
export async function requestMakeIssue(
  feedbackId: string,
  opts: RequestOptions = {}
): Promise<MakeIssueOutcome> {
  const { busyDelayMs = 2000, busyRetries = 10 } = opts
  let outcome: MakeIssueOutcome = { kind: 'busy' }
  for (let attempt = 0; attempt <= busyRetries; attempt++) {
    if (attempt > 0) await wait(busyDelayMs)
    try {
      const response = await apiFetch(`/api/admin/feedback/${feedbackId}/to-github`, {
        method: 'POST',
      })
      let body: unknown = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      outcome = makeIssueOutcome(response.status, body)
    } catch {
      return { kind: 'failed', message: copy.adminFeedback.makeIssueNetwork }
    }
    if (outcome.kind !== 'busy') return outcome
  }
  return outcome
}

// One call per feedback id for the life of the page.
const started = new Map<string, Promise<MakeIssueOutcome>>()

export function startMakeIssue(
  feedbackId: string,
  opts?: RequestOptions
): Promise<MakeIssueOutcome> {
  let promise = started.get(feedbackId)
  if (!promise) {
    promise = requestMakeIssue(feedbackId, opts)
    started.set(feedbackId, promise)
  }
  return promise
}

const BOX = 'bg-white rounded-lg border p-3 text-sm'
const BUTTON =
  'ml-3 px-3 py-1 text-sm border border-gray-200 rounded text-brand-charcoal hover:border-brand-navy hover:text-brand-navy'

export function MakeIssueOnArrival({
  feedbackId,
  onUpdated,
  navigate = (url) => window.location.assign(url),
  busyDelayMs,
}: {
  feedbackId: string
  onUpdated: (f: Feedback) => void
  navigate?: (url: string) => void
  busyDelayMs?: number
}) {
  // null means working
  const [outcome, setOutcome] = useState<MakeIssueOutcome | null>(null)

  useEffect(() => {
    const next = withoutMakeIssue(window.location.href)
    if (next !== null) window.history.replaceState(null, '', next)
    let live = true
    startMakeIssue(feedbackId, { busyDelayMs }).then((o) => {
      if (live) setOutcome(o)
    })
    return () => {
      live = false
    }
    // busyDelayMs only matters to the first call for this id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedbackId])

  useEffect(() => {
    if (outcome?.kind !== 'done') return
    onUpdated(outcome.feedback)
    navigate(outcome.url)
    // Run once per outcome, not when the parent's callbacks change identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcome])

  const retry = () => {
    setOutcome(null)
    // Store the retry's promise, so a remount shows the retry's outcome and
    // not the failure stored by the first call.
    const p = requestMakeIssue(feedbackId, { busyDelayMs })
    started.set(feedbackId, p)
    p.then(setOutcome)
  }

  const retryButton = (
    <button type="button" onClick={retry} className={BUTTON}>
      {copy.adminFeedback.makeIssueRetry}
    </button>
  )

  if (outcome === null) {
    return (
      <div role="status" className={`${BOX} border-gray-200 text-brand-charcoal`}>
        {copy.adminFeedback.makeIssueWorking}
      </div>
    )
  }

  if (outcome.kind === 'done') {
    return (
      <div role="status" className={`${BOX} border-gray-200 text-brand-charcoal`}>
        {copy.adminFeedback.makeIssueDone}{' '}
        <a href={outcome.url} className="underline">
          {copy.adminFeedback.makeIssueDoneLink}
        </a>
      </div>
    )
  }

  const alertClass = `${BOX} border-red-200 text-red-700`
  switch (outcome.kind) {
    case 'busy':
      return (
        <div role="alert" className={alertClass}>
          {copy.adminFeedback.makeIssueBusy}
          {retryButton}
        </div>
      )
    case 'forbidden':
      return (
        <div role="alert" className={alertClass}>
          {copy.adminFeedback.makeIssueForbidden}
        </div>
      )
    case 'not_found':
      return (
        <div role="alert" className={alertClass}>
          {copy.adminFeedback.makeIssueNotFound}
        </div>
      )
    case 'no_repo':
      return (
        <div role="alert" className={alertClass}>
          {copy.adminFeedback.makeIssueNoRepo}
        </div>
      )
    case 'failed':
      return (
        <div role="alert" className={alertClass}>
          {/* After a GitHub timeout an issue may exist, so the text must not
              open with "No issue was made." */}
          {outcome.message === copy.adminFeedback.makeIssueTimeout
            ? outcome.message
            : copy.adminFeedback.makeIssueFailed(outcome.message)}
          {retryButton}
        </div>
      )
  }
}
