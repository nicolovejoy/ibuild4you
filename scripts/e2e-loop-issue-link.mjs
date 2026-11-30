#!/usr/bin/env node
// Loop "Make GitHub issue" email link (#281 PR 2), end to end on a real deploy,
// headless. The link is /admin/apps/<slug>?id=<id>&make=issue. This script opens
// it signed out (as a mail scanner would), signs in, and watches what the page
// does, on an app that has NO github_repo, so it can never make a real issue.
//
// Writes: ONE feedback item on E2E_APP (default keytest), body starting
// "e2e-issue-link test", created through the public POST /api/feedback. The same
// item gets a fake github_issue_url (https://github.com/nicolovejoy/e2e-no-such-repo/issues/1)
// for step 4. The item is deleted in a finally block. GitHub is never contacted:
// step 4 answers any github.com request with a stub page (page.route).
// The script refuses to run on an app that has a github_repo, and on an answer
// that does not name the app (it must not trust a missing github_repo then).
//
// The Bearer token and the bypass token are never printed. Errors are cut to
// their first line, and any x-vercel-protection-bypass value in them is
// replaced with REDACTED, so headers and tokens never reach the output.
//
// Usage: node scripts/e2e-loop-issue-link.mjs   (E2E_BASE overrides the target,
//        E2E_APP the app slug, E2E_SHOTS the screenshot folder)
// Needs .ibuild4you-bypass, .test-admin-password and `npm i --no-save playwright`.
// No `op run`: it writes through the public and admin routes only.
//
// What the preview e2e proves, in a real browser on a real deploy:
// 1. A visitor with no session (what a mail scanner is) opening the link reaches
//    the sign-in page and causes no to-github POST.
// 2. Sign-in returns to the same item with the intent intact, and the page makes
//    exactly one POST.
// 3. `make=issue` is gone from the address bar after it is acted on, and a reload
//    makes no second POST.
// 4. The page shows a clear message when no issue can be made (the no-repo case)
//    and the item stays on screen.
// 5. A second click on an item that already has an issue goes to that issue
//    (GitHub is stubbed by `page.route`, so it is never contacted).
// 6. The console holds no errors beyond the expected ones: the login page's 401,
//    the no-repo 400, and on preview the Admins panel's 503 (preview has no
//    Garm Loop key by rule, so GET /api/admin/apps/<slug>/admins answers 503).
//
// What it cannot prove, and what covers it instead:
// 1. The email itself: preview sets FEEDBACK_NOTIFY_SUPPRESS=on, so no
//    notification is sent. The unit tests on `buildFeedbackEmail` and
//    `POST /api/feedback` cover the line, its placement and its HTML link;
//    production is the first real look.
// 2. A real issue being made: Preview has no GITHUB_TOKEN (`vercel env ls`,
//    2026-11-29: Production only), so to-github answers 500 `no_token` on any app
//    with a repo. The script refuses an app with a repo, so it can never make an
//    issue in a real repository, even if preview gains a token later. Success is
//    covered by the route and component unit tests; production is the first real
//    issue.
// 3. Two tabs at once: on preview every call stops at the token check, before the
//    claim. Covered by the concurrent-POST unit test.
// 4. React strict mode double effects: production builds do not double them.
//    Covered by the StrictMode unit test.
// 5. A collaborator who is not a system admin: the test admin is a system admin.
//    The access rule is unchanged (`requireFeedbackAccess`), and its tests stand.
// 6. Google sign-in: Playwright cannot drive Google. It returns through the same
//    `redirectTo` state as the password form.

import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BASE, EMAIL, readToken, readPassword, launchLoggedIn } from './lib/preview-login.mjs'

const SLUG = process.env.E2E_APP || 'keytest'
const SHOTS = process.env.E2E_SHOTS || join(tmpdir(), 'e2e-loop-issue-link')
mkdirSync(SHOTS, { recursive: true })

// English text of copy.adminFeedback.makeIssueNoRepo (lib/copy.ts).
const NO_REPO_TEXT =
  'This app has no GitHub repo set, so no issue was made. An admin can set one in the app settings.'
const FAKE_ISSUE_URL = 'https://github.com/nicolovejoy/e2e-no-such-repo/issues/1'

let failed = false
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed = true
}
const redact = (text) => text.replace(/x-vercel-protection-bypass=[^&\s"]+/g, 'x-vercel-protection-bypass=REDACTED')
const firstLine = (e) => redact(String(e?.message ?? e).split('\n')[0])
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })

let browser
let auth = null
let fbId = null

// Admin API call with the captured Bearer, through the logged-in context.
const admin = async (method, path, data) => {
  try {
    const res = await browser.contexts()[0].request.fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      data: data ? JSON.stringify(data) : undefined,
    })
    const body = await res.json().catch(() => ({}))
    return { status: res.status(), body }
  } catch (e) {
    throw new Error(`${method} ${path}: ${firstLine(e)}`)
  }
}

try {
  const token = readToken()

  // 0. Setup, admin context. Refuse an app with a repo before creating anything.
  const launched = await launchLoggedIn({ path: '/admin/apps' })
  browser = launched.browser
  const adminPage = launched.page
  const reqP = adminPage.waitForRequest(
    (r) => r.url().includes('/api/admin/apps') && !!r.headers()['authorization'],
    { timeout: 20_000 }
  )
  await adminPage.goto(`${BASE}/admin/apps`, { waitUntil: 'networkidle' })
  auth = (await reqP.catch(() => null))?.headers()['authorization'] ?? null
  if (!auth) throw new Error('could not capture the admin Bearer token')

  const app = await admin('GET', `/api/admin/apps/${SLUG}`)
  if (app.status !== 200) {
    throw new Error(`GET /api/admin/apps/${SLUG} answered ${app.status}; pick an existing app with E2E_APP`)
  }
  // Fail closed: only an answer that names the app can show that it has no repo.
  if (!app.body?.app?.id) {
    console.error(`STOP: GET /api/admin/apps/${SLUG} did not return the app, so its github_repo cannot be checked. Nothing was created.`)
    await browser.close().catch(() => {})
    process.exit(1)
  }
  if (app.body.app.github_repo) {
    console.error(
      `STOP: ${SLUG} has a github_repo, so this script could make a real issue if preview had a GITHUB_TOKEN. Use an app without one (E2E_APP).`
    )
    await browser.close().catch(() => {})
    process.exit(1)
  }

  const body = `e2e-issue-link test ${new Date().toISOString()} - safe to ignore`
  const res = await fetch(`${BASE}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-vercel-protection-bypass': token },
    body: JSON.stringify({
      projectId: SLUG,
      type: 'other',
      body,
      submitterEmail: 'e2e-issue-link@example.com',
      pageUrl: 'https://test-cafe.example.com/e2e-issue-link',
      userAgent: 'e2e-issue-link/1.0',
      viewport: '1200x900',
      website: '',
      _ts: Date.now() - 5_000,
    }),
  })
  const created = await res.json().catch(() => ({}))
  if (res.status !== 201 || !created.id) {
    throw new Error(`POST /api/feedback expected 201 with id, got ${res.status}`)
  }
  fbId = created.id
  console.log(`created test item ${fbId} on ${SLUG}`)

  const linkPath = `/admin/apps/${SLUG}?id=${fbId}&make=issue`
  const toGithubPath = `/api/admin/feedback/${fbId}/to-github`

  // 1. Signed out, as a mail scanner would be: a new context, no session.
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } })
  const page = await ctx.newPage()

  const consoleErrors = []
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text())
  })
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))
  const failedResponses = []
  page.on('response', (r) => {
    if (r.status() >= 400) failedResponses.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`)
  })
  let toGithubPosts = 0
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === toGithubPath) toGithubPosts++
  })
  const isToGithubPost = (r) =>
    r.request().method() === 'POST' && new URL(r.url()).pathname === toGithubPath

  await page.goto(`${BASE}/?x-vercel-protection-bypass=${token}&x-vercel-set-bypass-cookie=true`, {
    waitUntil: 'domcontentloaded',
  })
  await page.goto(`${BASE}${linkPath}`, { waitUntil: 'domcontentloaded' })
  await page.waitForURL(/\/auth\/login/, { timeout: 20_000 })
  await page.waitForTimeout(1500)
  const redirectTo = new URL(page.url()).searchParams.get('redirectTo')
  check('1a signed out: sign-in page keeps the link as redirectTo', redirectTo === linkPath, String(redirectTo))
  check('1b signed out: no to-github POST', toGithubPosts === 0, `${toGithubPosts} POSTs`)
  await shot(page, '1-signed-out-login')

  // 2. Sign in with the password form; the login page returns to the link.
  await page.locator('#pw-email').fill(EMAIL)
  await page.locator('#password').fill(readPassword())
  const firstPost = page.waitForResponse(isToGithubPost, { timeout: 60_000 })
  await page.getByRole('button', { name: 'Sign in with password' }).click()
  const post1 = await firstPost
  const post1Body = await post1.json().catch(() => ({}))
  const alert = page.getByRole('alert').filter({ hasText: NO_REPO_TEXT })
  await alert.first().waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {})
  await page.waitForTimeout(1000)
  check('2a signed in: the page is /admin/apps/<slug>', new URL(page.url()).pathname === `/admin/apps/${SLUG}`, page.url())
  check('2b signed in: exactly 1 to-github POST', toGithubPosts === 1, `${toGithubPosts} POSTs`)
  check('2c the POST answered 400 no_repo', post1.status() === 400 && post1Body.code === 'no_repo', `${post1.status()} ${post1Body.code}`)
  check('2d an alert shows the no-repo text', (await alert.count()) > 0)
  const search = await page.evaluate(() => window.location.search)
  check('2e make=issue is gone from the address bar', search === `?id=${fbId}`, search)
  const itemShown = await page
    .getByText(body)
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false)
  check('2f the item is still on the page', itemShown)
  await shot(page, '2-signed-in-no-repo')

  // 3. Reload: make=issue is gone, so nothing is posted and no alert shows.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(4000)
  check('3a reload: still 1 to-github POST', toGithubPosts === 1, `${toGithubPosts} POSTs`)
  check('3b reload: no alert box', (await page.getByRole('alert').filter({ hasText: NO_REPO_TEXT }).count()) === 0)
  const itemShownAfterReload = await page
    .getByText(body)
    .first()
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => true)
    .catch(() => false)
  check('3c reload: the item body text is visible', itemShownAfterReload)
  await shot(page, '3-reload')

  // 4. A second click goes to the existing issue. GitHub is stubbed, never contacted.
  const patched = await admin('PATCH', `/api/admin/feedback/${fbId}`, { github_issue_url: FAKE_ISSUE_URL })
  check('4 setup: PATCH github_issue_url answered 200', patched.status === 200, String(patched.status))
  await page.route('https://github.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/html', body: '<title>e2e github stub</title>' })
  )
  const secondPost = page.waitForResponse(isToGithubPost, { timeout: 60_000 })
  await page.goto(`${BASE}${linkPath}`, { waitUntil: 'domcontentloaded' })
  const post2 = await secondPost
  const post2Body = await post2.json().catch(() => ({}))
  check(
    '4a second click: one more POST (2 in all), answered 200 with the stored issue URL',
    toGithubPosts === 2 && post2.status() === 200 && post2Body.github_issue_url === FAKE_ISSUE_URL,
    `${toGithubPosts} POSTs, ${post2.status()}`
  )
  await page.waitForURL((u) => u.hostname === 'github.com', { timeout: 20_000 }).catch(() => {})
  await page.waitForTimeout(500)
  check(
    '4b second click: the page ends on the issue URL (stubbed)',
    page.url() === FAKE_ISSUE_URL && (await page.title()) === 'e2e github stub',
    page.url()
  )
  await shot(page, '4-second-click-stub')

  // 5. Console. The login page's 401 on /api/users/me and the no-repo 400 are
  //    expected, and the browser logs both as console errors. So is the Admins
  //    panel's 503: preview has no Garm Loop key by rule, so
  //    GET /api/admin/apps/<slug>/admins answers 503 there. A console line
  //    carries no URL ("... the server responded with a status of 503 ()"), so a
  //    503 console line is allowed only when every 503 response seen was on that
  //    path (and at least one was).
  const adminsPath = `503 GET /api/admin/apps/${SLUG}/admins`
  const expected = (u) =>
    u === '401 GET /api/users/me' || u === `400 POST ${toGithubPath}` || u === adminsPath
  const unexpected = failedResponses.filter((u) => !expected(u))
  const all503 = failedResponses.filter((u) => u.startsWith('503 '))
  const only503OnAdmins = all503.length > 0 && all503.every((u) => u === adminsPath)
  const otherConsole = consoleErrors.filter((e) => {
    if (/status of (401|400)/.test(e)) return false
    if (/status of 503/.test(e)) return !only503OnAdmins
    return true
  })
  check(
    '5 no pageerror and no console error beyond the expected 401, no-repo 400 and preview Admins 503',
    otherConsole.length === 0 && unexpected.length === 0,
    `console errors: ${consoleErrors.length}, failed responses: ${failedResponses.join(', ') || 'none'}`
  )
  for (const e of consoleErrors) console.log(`  console error: ${redact(e).slice(0, 300)}`)
} catch (e) {
  check('script ran to completion', false, firstLine(e))
} finally {
  if (fbId && auth && browser) {
    try {
      const del = await admin('DELETE', `/api/admin/feedback/${fbId}`)
      if (del.status === 200) console.log('cleaned up 1 feedback item')
      else check('cleanup: DELETE the test item', false, `answered ${del.status}, item ${fbId} is still there`)
    } catch (e) {
      check('cleanup: DELETE the test item', false, `${firstLine(e)}, item ${fbId} may still be there`)
    }
  }
  if (browser) await browser.close().catch(() => {})
  console.log(`screenshots: ${SHOTS}`)
}

process.exit(failed ? 1 : 0)
