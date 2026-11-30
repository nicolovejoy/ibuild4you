import { copy } from '@/lib/copy'
import type { Feedback, ToGithubErrorCode } from '@/lib/types'

// =============================================================================
// The "Make GitHub issue" link in the new-feedback email (#281 PR 2), and the
// reading of the server's answer to the POST that makes the issue.
//
// The link is a page, never a side effect: opening it only renders the inbox
// (a mail scanner that fetches it has no session and creates nothing). The page
// makes the POST once the visitor is signed in (components/admin/MakeIssueOnArrival.tsx).
// Pure functions, no I/O.
// =============================================================================

export const MAKE_ISSUE_PARAM = 'make'
export const MAKE_ISSUE_VALUE = 'issue'

export const REVIEW_BASE = 'https://ibuild4you.com/admin/apps/'

/** The link in the email. Slug and id are not URL-encoded, as the Review link is not. */
export function makeIssueLink(appSlug: string, feedbackId: string): string {
  return `${REVIEW_BASE}${appSlug}?id=${feedbackId}&${MAKE_ISSUE_PARAM}=${MAKE_ISSUE_VALUE}`
}

/**
 * The same address without the `make` parameter (path, query and hash), for
 * replacing the address bar once the intent is taken. Null when the URL has no
 * `make` parameter. `href` is an absolute URL.
 */
export function withoutMakeIssue(href: string): string | null {
  const url = new URL(href)
  if (!url.searchParams.has(MAKE_ISSUE_PARAM)) return null
  url.searchParams.delete(MAKE_ISSUE_PARAM)
  return url.pathname + url.search + url.hash
}

export type MakeIssueOutcome =
  | { kind: 'done'; feedback: Feedback; url: string }
  | { kind: 'busy' }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  | { kind: 'no_repo' }
  | { kind: 'failed'; message: string }

/** Reads the status and JSON body of POST /api/admin/feedback/[id]/to-github. */
export function makeIssueOutcome(status: number, body: unknown): MakeIssueOutcome {
  const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  // Typed, so tsc catches a renamed code on the route.
  const code = (typeof data.code === 'string' ? data.code : null) as ToGithubErrorCode | null

  if (status === 200) {
    const url = data.github_issue_url
    if (typeof url === 'string' && url.startsWith('https://github.com/')) {
      return { kind: 'done', feedback: data as unknown as Feedback, url }
    }
    return { kind: 'failed', message: copy.adminFeedback.makeIssueNoUrl }
  }
  if (status === 401 || status === 403) return { kind: 'forbidden' }
  // 404 unknown_app is not "the item is gone": it falls through to failed.
  if (status === 404 && code === 'not_found') return { kind: 'not_found' }
  if (status === 400 && (code === 'no_repo' || code === 'bad_repo')) return { kind: 'no_repo' }
  if (status === 409 && code === 'in_progress') return { kind: 'busy' }

  const message =
    typeof data.error === 'string' && data.error
      ? data.error
      : copy.adminFeedback.makeIssueHttp(status)
  return { kind: 'failed', message }
}
