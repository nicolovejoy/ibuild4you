import { NextResponse } from 'next/server'
import { getAuthenticatedUser, getAdminDb } from '@/lib/api/firebase-server-helpers'
import { buildGithubIssue, createGithubIssue, parseGithubRepo } from '@/lib/feedback/github'
import { findAppBySlug } from '@/lib/api/apps'
import { requireFeedbackAccess } from '@/lib/api/feedback-access'
import { normalizeFeedbackStatus } from '@/lib/feedback/status'
import { copy } from '@/lib/copy'
import type { Feedback, ToGithubErrorCode } from '@/lib/types'

// Two calls at once (two tabs on the email link, a double click) must not both
// reach GitHub: claim the row in a transaction first. A claim younger than
// CLAIM_TTL_MS means another call is at GitHub; an older one is a call that
// died, and is taken over.
const CLAIM_TTL_MS = 60_000

type Claim =
  | { kind: 'claimed' }
  | { kind: 'exists'; data: Omit<Feedback, 'id'> }
  | { kind: 'busy' }
  | { kind: 'gone' }

function fail(status: number, error: string, code: ToGithubErrorCode) {
  return NextResponse.json({ error, code }, { status })
}

// POST /api/admin/feedback/[id]/to-github — admins and collaborators+ on the row's app.
//
// Creates a GitHub issue from the feedback in the app's `github_repo`,
// stores the issue URL on the feedback doc, and returns the updated feedback.
// Idempotent: if `github_issue_url` is already set, returns it without
// hitting GitHub a second time, and before checking the app or the token.
// Before calling GitHub the row is claimed (`github_issue_claim_at`) in a
// transaction, so a second call while the first is at GitHub answers 409.
// Errors carry a `code` (ToGithubErrorCode) beside the `error` text.
//
// No GET: the notification email's link opens a page, and that page makes this POST.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await getAuthenticatedUser(request)
  if (auth.error) return auth.error
  const { id } = await params
  if (!id) {
    return NextResponse.json({ error: 'id is required' }, { status: 400 })
  }

  const db = getAdminDb()
  const ref = db.collection('feedback').doc(id)
  const snap = await ref.get()
  if (!snap.exists) {
    return fail(404, 'Not found', 'not_found')
  }
  const data = snap.data() as Omit<Feedback, 'id'>
  // Stored rows from before #281 may carry an older status; answer the mapped one.
  const feedback = { id, ...data, status: normalizeFeedbackStatus(data.status) } as Feedback
  const denied = await requireFeedbackAccess(auth, feedback.project_id)
  if (denied) return denied

  // Idempotent: don't double-post.
  if (feedback.github_issue_url) {
    return NextResponse.json(feedback)
  }

  // feedback.project_id holds an app slug (canonical for new rows; older rows
  // may hold a legacy slug, which findAppBySlug also resolves).
  const app = await findAppBySlug(db, feedback.project_id)
  if (!app) {
    return fail(404, 'Unknown app', 'unknown_app')
  }

  if (!app.github_repo) {
    return fail(400, 'App has no github_repo set', 'no_repo')
  }
  const repo = parseGithubRepo(app.github_repo)
  if (!repo) {
    return fail(400, `Invalid github_repo: ${app.github_repo}`, 'bad_repo')
  }

  const token = process.env.GITHUB_TOKEN
  if (!token) {
    return fail(500, 'GITHUB_TOKEN is not configured on the server', 'no_token')
  }

  const claimedAt = new Date().toISOString()
  const claim = await db.runTransaction<Claim>(async (tx) => {
    const s = await tx.get(ref)
    if (!s.exists) return { kind: 'gone' }
    const d = s.data() as Omit<Feedback, 'id'>
    if (d.github_issue_url) return { kind: 'exists', data: d }
    const at = d.github_issue_claim_at ? Date.parse(d.github_issue_claim_at) : NaN
    if (!Number.isNaN(at) && Date.now() - at < CLAIM_TTL_MS) return { kind: 'busy' }
    tx.update(ref, { github_issue_claim_at: claimedAt })
    return { kind: 'claimed' }
  })
  if (claim.kind === 'gone') return fail(404, 'Not found', 'not_found')
  if (claim.kind === 'exists') {
    return NextResponse.json({
      id,
      ...claim.data,
      status: normalizeFeedbackStatus(claim.data.status),
    })
  }
  if (claim.kind === 'busy') {
    return fail(409, copy.adminFeedback.makeIssueInProgress, 'in_progress')
  }

  const issuePayload = buildGithubIssue({
    feedback,
    projectTitle: app.name || feedback.project_id,
  })

  let issue: { url: string; number: number }
  try {
    issue = await createGithubIssue({ repo, token, issue: issuePayload })
  } catch (err) {
    // A timeout (createGithubIssue cuts the call off at GITHUB_TIMEOUT_MS) does
    // not tell us GitHub did nothing: it may have made the issue. Keep the
    // claim, so a retry within the claim window is refused rather than
    // making a second issue.
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return fail(502, copy.adminFeedback.makeIssueTimeout, 'github_failed')
    }
    const message = err instanceof Error ? err.message : 'GitHub API error'
    try {
      // The claim is not compared with this call's claimedAt: the GitHub call
      // is cut off at GITHUB_TIMEOUT_MS, well inside CLAIM_TTL_MS, so a live
      // call's claim cannot have been taken over by another call.
      await ref.update({ github_issue_claim_at: null })
    } catch {
      console.error('[to-github] claim release failed', { id })
    }
    return fail(502, `GitHub: ${message}`, 'github_failed')
  }

  const updated_at = new Date().toISOString()
  // Same reasoning as the release above: the claim is not compared with this
  // call's claimedAt (GITHUB_TIMEOUT_MS is well inside CLAIM_TTL_MS).
  // The issue exists now, so losing the URL would leave an orphan issue: try
  // the store twice, and if both fail still answer with the URL so the
  // browser goes to the issue.
  const stored = { github_issue_url: issue.url, updated_at, github_issue_claim_at: null }
  try {
    await ref.update(stored)
  } catch {
    try {
      await ref.update(stored)
    } catch {
      console.error('[to-github] store failed', { id, url: issue.url })
    }
  }

  return NextResponse.json({
    ...feedback,
    github_issue_url: issue.url,
    updated_at,
    github_issue_claim_at: null,
  })
}
