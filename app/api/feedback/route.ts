import { NextResponse } from 'next/server'
import { Resend } from 'resend'
import { getAdminAuth, getAdminDb } from '@/lib/firebase/admin'
import { feedbackRecipients } from '@/lib/feedback/recipients'
import { checkRateLimit, getClientIp } from '@/lib/api/rate-limit'
import { RATE_LIMIT_PER_HOUR } from '@/lib/feedback/limits'
import { buildFeedbackEmail } from '@/lib/feedback/notify-email'
import { parseGithubRepo } from '@/lib/feedback/github'
import { verifyIdentityAssertion } from '@/lib/feedback/identity'
import { normalizeEmail } from '@/lib/email/normalize'
import { copy } from '@/lib/copy'
import { findAppBySlug } from '@/lib/api/apps'
import type { FeedbackType } from '@/lib/types'

// Public endpoint: receives submissions from <FeedbackWidget> embedded on
// ibuild4you-hosted client sites. Anti-abuse via honeypot, render-time check,
// and per-IP rate limit. projectId must resolve to an app (`apps.slug`, or one
// of its `legacy_slugs`) — the widget can't write to arbitrary buckets. The
// row is always stored under the app's canonical slug. #149/#150: an optional
// host-signed identityAssertion can verify the submitter's email, bypassing
// the rate limit and satisfying an app's feedback_requires_identity gate.

const ALLOWED_TYPES: FeedbackType[] = ['bug', 'idea', 'other']
const MAX_BODY_CHARS = 5000
const ONE_HOUR_MS = 60 * 60 * 1000
// Honeypot timing: anything submitted faster than this is almost certainly a bot.
// 24h ceiling stops replays of stale forms.
const MIN_RENDER_AGE_MS = 2_000
const MAX_RENDER_AGE_MS = 24 * 60 * 60 * 1000

// #72: server-side caps for the optional structural capture. Mirror the
// widget-side constants in lib/feedback/capture.ts — the server is the
// enforcer, the widget just avoids sending bytes that would be sliced anyway.
const CAPTURE_ROUTE_MAX = 300
const CAPTURE_TITLE_MAX = 200
const CAPTURE_OUTLINE_MAX = 4000

interface ValidCapture {
  route: string
  title: string
  outline: string
}

// Shape-check the optional capture field. Anything malformed is dropped
// silently — the capture is a bonus, never a reason to fail the submission.
function parseCapture(raw: unknown): ValidCapture | null {
  if (typeof raw !== 'object' || raw === null) return null
  const c = raw as Record<string, unknown>
  if (c.v !== 1) return null
  if (typeof c.route !== 'string' || typeof c.title !== 'string' || typeof c.outline !== 'string') {
    return null
  }
  if (!c.route.trim() && !c.outline.trim()) return null
  return {
    route: c.route.slice(0, CAPTURE_ROUTE_MAX),
    title: c.title.slice(0, CAPTURE_TITLE_MAX),
    outline: c.outline.slice(0, CAPTURE_OUTLINE_MAX),
  }
}

function corsHeaders(): Record<string, string> {
  // Public endpoint — widget can post from any client site we host. Anti-abuse
  // lives in the honeypot + rate limit + slug check, not in the origin allowlist.
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    // Lets a widget on another origin read Retry-After on a 429 and say when
    // to try again (a browser hides non-safelisted headers otherwise).
    'Access-Control-Expose-Headers': 'Retry-After',
  }
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders() })
}

function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return NextResponse.json(body, {
    status: init.status ?? 200,
    headers: { ...corsHeaders(), ...(init.headers ?? {}) },
  })
}

export async function POST(request: Request) {
  // Per-IP rate limit — checked first, but NOT returned early: a verified
  // submission (valid identityAssertion or Bearer) bypasses it, and we can't
  // know verified-ness until after a couple of DB reads below. Capture the
  // verdict now (this call still advances the counter) and act on it once we
  // know whether this submission is verified.
  const ip = getClientIp(request)
  const limit = checkRateLimit(`feedback:${ip}`, RATE_LIMIT_PER_HOUR, ONE_HOUR_MS)

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Honeypot: real users never fill the `website` field.
  if (typeof body.website === 'string' && body.website.length > 0) {
    // Silently 200 so bots don't learn they were caught.
    return json({ ok: true })
  }

  // Render-time check: reject submissions that are suspiciously fast or stale.
  const renderedAt = Number(body._ts)
  if (!Number.isFinite(renderedAt)) {
    return json({ error: 'Invalid submission' }, { status: 400 })
  }
  const age = Date.now() - renderedAt
  if (age < MIN_RENDER_AGE_MS || age > MAX_RENDER_AGE_MS) {
    return json({ error: 'Invalid submission' }, { status: 400 })
  }

  // Required fields.
  const projectIdRaw = body.projectId
  const typeRaw = body.type
  const bodyRaw = body.body
  if (typeof projectIdRaw !== 'string' || !projectIdRaw.trim()) {
    return json({ error: 'projectId is required' }, { status: 400 })
  }
  if (typeof typeRaw !== 'string' || !ALLOWED_TYPES.includes(typeRaw as FeedbackType)) {
    return json({ error: 'type must be bug, idea, or other' }, { status: 400 })
  }
  if (typeof bodyRaw !== 'string' || !bodyRaw.trim()) {
    return json({ error: 'body is required' }, { status: 400 })
  }
  if (bodyRaw.length > MAX_BODY_CHARS) {
    return json({ error: `body too long (max ${MAX_BODY_CHARS} chars)` }, { status: 400 })
  }

  const projectId = projectIdRaw.trim()
  const type = typeRaw as FeedbackType
  let submitterEmail =
    typeof body.submitterEmail === 'string' && body.submitterEmail.trim()
      ? normalizeEmail(body.submitterEmail)
      : null
  const pageUrl = typeof body.pageUrl === 'string' ? body.pageUrl.slice(0, 2000) : ''
  const userAgent = typeof body.userAgent === 'string' ? body.userAgent.slice(0, 500) : ''
  const viewport = typeof body.viewport === 'string' ? body.viewport.slice(0, 50) : ''
  const identityAssertion = typeof body.identityAssertion === 'string' ? body.identityAssertion : null

  // Optional signed-in user: try the Bearer token, ignore failures. A valid
  // Bearer counts as "verified" alongside a valid identityAssertion (both the
  // rate-limit bypass and #150's gate treat them the same).
  let submitterUid: string | null = null
  const authHeader = request.headers.get('Authorization')
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
  if (token) {
    try {
      const decoded = await getAdminAuth().verifyIdToken(token)
      submitterUid = decoded.uid
    } catch {
      // Anonymous submission is allowed; swallow the auth error.
    }
  }

  // Rate-limited with no assertion to even try verifying → reject now, zero
  // DB reads. (A Bearer-only bypass still needs the assertion-verification
  // path below to be skipped, which it naturally is — verifiedByBearer is
  // already known at this point.)
  if (!limit.ok && !identityAssertion && !submitterUid) {
    return json(
      { error: 'Too many submissions, please try again later' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } }
    )
  }

  const db = getAdminDb()

  // Resolve projectId to an app (canonical slug, else a legacy slug). Reject
  // otherwise so the widget can't write feedback into a slug we don't own.
  // From here on `slug` is the canonical one, whatever the widget sent.
  const app = await findAppBySlug(db, projectId)
  if (!app) {
    return json({ error: 'Unknown project' }, { status: 404 })
  }
  const slug = app.slug
  const projectTitle = app.name || slug
  const requiresIdentity = app.feedback_requires_identity === true

  // #149: verify the identity assertion, if present. A failure of any kind
  // (bad signature, expired, wrong project, unknown kid, malformed) is
  // treated exactly like an absent assertion — the submission proceeds as
  // typed-email-or-anonymous, UNLESS the project requires identity, in which
  // case the #150 check below rejects it for not being verified.
  let verifiedByAssertion = false
  if (identityAssertion) {
    try {
      const secretDoc = await db.collection('loop_signing_secrets').doc(slug).get()
      if (secretDoc.exists) {
        const secretData = secretDoc.data() as { keys?: Record<string, string>; active_kid?: string }
        const keys = secretData.keys ?? {}
        const activeKid = secretData.active_kid ?? ''
        if (Object.keys(keys).length > 0 && activeKid) {
          const nowSeconds = Math.floor(Date.now() / 1000)
          const result = verifyIdentityAssertion(identityAssertion, keys, activeKid, nowSeconds)
          if (result.ok && [app.slug, ...(app.legacy_slugs ?? [])].includes(result.project)) {
            submitterEmail = result.email
            verifiedByAssertion = true
          }
        }
      }
    } catch (err) {
      // Verification infra failure never fails the submission — falls back
      // to unverified, same as a bad token.
      console.error('[feedback] identity assertion verification failed:', err)
    }
  }

  const verified = verifiedByAssertion || submitterUid !== null

  // Now-known-verified submissions bypass the rate limit even if the earlier
  // presence check let them through only provisionally.
  if (!limit.ok && !verified) {
    return json(
      { error: 'Too many submissions, please try again later' },
      { status: 429, headers: { 'Retry-After': String(limit.retryAfterSeconds) } }
    )
  }

  // #150: reject fully-anonymous (unverified) submissions when the project
  // opted in. A merely-typed email never satisfies this.
  if (requiresIdentity && !verified) {
    return json({ error: copy.feedback.requiresIdentity }, { status: 403 })
  }

  // #143 burst counter: how many notes has this project gotten in the last 15
  // minutes? Single-field query (no composite index), in-memory time filter.
  // We count BEFORE writing this note, so the count is the number of *prior*
  // notes and burstIndex = prior + 1 (deterministic, no read-after-write race).
  // Any failure must never block the notification.
  let burstIndex = 1
  try {
    const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString()
    const recent = await db.collection('feedback').where('project_id', '==', slug).get()
    const priorInWindow = recent.docs.filter(
      (d) => ((d.data().created_at as string) ?? '') > cutoff
    ).length
    burstIndex = priorInWindow + 1
  } catch (err) {
    console.error('[feedback] burst count failed:', err)
    burstIndex = 1
  }

  // #72: optional structural page capture. Stored in its own agent-facing
  // collection (prototype_context), NOT on the feedback row — feedback drives
  // the admin inbox, captures feed the agent's system prompt and expire.
  const capture = parseCapture(body.capture)

  const now = new Date().toISOString()
  const docRef = await db.collection('feedback').add({
    project_id: slug,
    type,
    body: bodyRaw.trim(),
    submitter_email: submitterEmail,
    submitter_uid: submitterUid,
    page_url: pageUrl,
    user_agent: userAgent,
    viewport,
    status: 'open',
    internal_notes: null,
    github_issue_url: null,
    created_at: now,
    updated_at: now,
    ...(capture ? { has_capture: true } : {}),
    ...(verifiedByAssertion ? { submitter_email_verified: true } : {}),
  })

  if (capture) {
    try {
      await db.collection('prototype_context').add({
        project_id: slug,
        feedback_id: docRef.id,
        source: 'loop-widget',
        capture_version: 1,
        route: capture.route,
        title: capture.title,
        outline: capture.outline,
        viewport,
        user_agent: userAgent,
        submitter_uid: submitterUid,
        status: 'active',
        created_at: now,
        updated_at: now,
      })
    } catch (err) {
      // The feedback row is already in — losing the capture is acceptable.
      console.error('[feedback] prototype_context write failed:', err)
    }
  }

  // Notify admins — non-blocking; submission succeeds even if email fails.
  // FEEDBACK_NOTIFY_SUPPRESS must be exactly 'on' to silence the send — set on
  // preview while e2e scripts POST real submissions (each POST otherwise emails
  // NOTIFICATION_EMAILS). Default off; prod behavior unchanged.
  try {
    if (process.env.FEEDBACK_NOTIFY_SUPPRESS !== 'on') {
      const resend = new Resend(process.env.RESEND_API_KEY)
      const { subject, text, html } = buildFeedbackEmail({
        type,
        projectTitle,
        body: bodyRaw,
        submitterEmail,
        pageUrl,
        viewport,
        userAgent,
        appSlug: app.slug,
        feedbackId: docRef.id,
        burstIndex,
        canMakeIssue: parseGithubRepo(app.github_repo ?? '') !== null,
      })
      await resend.emails.send({
        from: 'iBuild4you <noreply@ibuild4you.com>',
        to: await feedbackRecipients(app.slug),
        subject,
        text,
        html,
      })
    }
  } catch (err) {
    console.error('[feedback] admin notification failed:', err)
  }

  return json({ id: docRef.id }, { status: 201 })
}
