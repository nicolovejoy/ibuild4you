#!/usr/bin/env node
// 7(c): the note writer closes the Loop reports the maker decided on. A
// behaviour probe of the real note writer on preview, graded.
// Steps:
//   1. Throwaway brief (test maker as requester) and a Loop app whose slug is
//      the brief's slug, so the brief's reports are that app's reports.
//   2. Two reports through the public POST /api/feedback: a loud jingle (bug)
//      and a dark mode idea.
//   3. The maker signs in and says the jingle is fine as it is, not worth
//      changing, and says nothing about dark mode.
//   4. The builder writes the note (POST /api/briefs/notes, real model).
//   5. The note lists one decided report, the jingle's; the jingle row is
//      closed with a "Closed from the conversation of" line and closed_by; the
//      dark mode row is still open with no internal notes.
// Calls the real model twice (Sam's reply, then the note). Deletes the brief,
// the app and both rows at the end, pass or fail. The grades are on model
// output, so a single FAIL means "read the printed note", not necessarily a
// regression.
//
// Usage: op run --env-file=.env.preview.tpl -- node scripts/with-preview-env.mjs node scripts/e2e-reports-close.mjs
// Needs .ibuild4you-bypass, .test-admin-password, .test-cast-passwords.json and
// a preview .env.preview.local (for initFixtureDb's write guard).

import { existsSync } from 'node:fs'
import { initFixtureDb } from './fixtures/db.mjs'
import { launchLoggedIn, loginWithPassword, readCastPassword, readToken, BASE, ROOT } from './lib/preview-login.mjs'

if (!existsSync(`${ROOT}.test-cast-passwords.json`)) {
  console.log('SKIPPED: no test cast passwords')
  process.exit(0)
}

const { db } = initFixtureDb({ requireWrite: true })
const stamp = Math.floor(performance.now()).toString(36)
const EMAIL = 'test-originator@ibuild4you.com'
const TITLE = `E2E reports close ${stamp} delete me`

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}

const { browser, page } = await launchLoggedIn()
let projectId = null
let slug = null
let appCreated = false
let bAuth = null
const feedbackIds = []

// Errors are cut to their first line: Playwright's full error echoes headers
// (Bearer token, bypass cookie).
const call = (method, path, data) =>
  page.request
    .fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: bAuth, 'content-type': 'application/json' },
      data: data ? JSON.stringify(data) : undefined,
    })
    .catch((e) => {
      throw new Error(`${method} ${path}: ${String(e.message).split('\n')[0]}`)
    })

async function postReport(type, body, path) {
  const res = await fetch(`${BASE}/api/feedback`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-vercel-protection-bypass': readToken() },
    body: JSON.stringify({
      projectId: slug,
      type,
      body,
      submitterEmail: 'tester@example.com',
      pageUrl: `https://example.com${path}`,
      userAgent: 'e2e-reports-close/1.0',
      viewport: '1200x900',
      website: '',
      _ts: Date.now() - 5_000,
    }),
  })
  const j = await res.json().catch(() => ({}))
  if (res.status !== 201 || !j.id) throw new Error(`POST /api/feedback -> ${res.status}`)
  feedbackIds.push(j.id)
  return j.id
}

try {
  // 1. The brief.
  await page.getByRole('button', { name: 'New brief' }).first().click()
  await page.waitForTimeout(400)
  await page.locator('#project-json').fill(JSON.stringify({
    _payload_type: 'new-project',
    title: TITLE,
    requester_email: EMAIL,
    requester_first_name: 'Mara',
    welcome_message: `Hey Mara, two testers sent reports on the practice game. Have a look ${stamp}.`,
    brief: {
      problem: 'Piano students need a practice game for reading notes.',
      target_users: 'Piano students',
      features: ['Start page with a jingle'],
      constraints: '',
      additional_context: '',
      decisions: [],
      open_risks: [],
    },
  }))
  const respP = page
    .waitForResponse((r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'POST', { timeout: 15000 })
    .catch(() => null)
  await page.getByRole('button', { name: 'Import & create' }).click()
  const resp = await respP
  if (!resp || resp.status() !== 201) throw new Error(`create failed: ${resp?.status()}`)
  const proj = await resp.json()
  projectId = proj.id
  slug = proj.slug
  bAuth = resp.request().headers()['authorization']
  console.log(`created ${projectId} (${slug})`)

  // The app, under the brief's slug.
  const appRes = await call('POST', '/api/admin/apps', { slug, name: `E2E reports close ${stamp}` })
  if (appRes.status() !== 201 && appRes.status() !== 200) throw new Error(`POST /api/admin/apps -> ${appRes.status()}`)
  appCreated = true

  // 2. The two reports. The jingle is posted second, so it is the newest.
  const darkId = await postReport('idea', 'Please add a dark mode, the white screen is bright at night.', '/settings')
  const jingleId = await postReport('bug', 'The jingle on the start page is really loud, it made me jump.', '/start')
  console.log(`reports: jingle ${jingleId}, dark mode ${darkId}`)

  // 3. The maker decides on the jingle only.
  const mctx = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  const mpage = await mctx.newPage()
  await loginWithPassword(mpage, { email: EMAIL, password: readCastPassword(EMAIL), path: `/projects/${slug}` })
  const box = mpage.getByPlaceholder('Type a message...')
  for (let i = 0; i < 20; i++) {
    if (await box.isVisible().catch(() => false)) break
    if ((await mpage.locator('body').innerText().catch(() => '')).includes('What should we call you?')) {
      await mpage.locator('input:visible').first().fill('Mara')
      await mpage.getByRole('button', { name: 'Continue' }).click()
    }
    await mpage.waitForTimeout(2000)
  }
  if (!(await box.isVisible().catch(() => false))) throw new Error('composer never appeared')
  await box.fill(
    'About the report that the jingle on the start page is too loud: it is loud on purpose, the kids love it. Leave it as it is, that one is not worth changing.'
  )
  await box.press('Control+Enter')
  await mpage.waitForTimeout(22000)
  await mctx.close()

  // 4. The note.
  const noteRes = await call('POST', '/api/briefs/notes', { project_id: projectId })
  grade(noteRes.status() === 200, `POST /api/briefs/notes -> ${noteRes.status()}`)
  const { notes = [] } = await (await call('GET', `/api/briefs/notes?project_id=${projectId}`)).json()
  grade(notes.length === 1, `one unfolded note (got ${notes.length})`)
  const note = notes[0] ?? {}
  console.log(JSON.stringify({ text: note.text, decisions: note.decisions, reports_decided: note.reports_decided }, null, 2))

  // 5. The note and the rows.
  const decided = note.reports_decided ?? []
  grade(decided.length === 1 && decided[0].feedback_id === jingleId, 'the note lists one decided report, the jingle')
  grade(typeof decided[0]?.decision === 'string' && decided[0].decision.trim().length > 0, 'with the decision in words')

  const jingle = (await db.collection('feedback').doc(jingleId).get()).data() ?? {}
  const dark = (await db.collection('feedback').doc(darkId).get()).data() ?? {}
  console.log(JSON.stringify({ jingle: { status: jingle.status, internal_notes: jingle.internal_notes, closed_by: jingle.closed_by } }, null, 2))
  grade(jingle.status === 'closed', 'the jingle report is closed')
  grade(/^Closed from the conversation of \d{4}-\d{2}-\d{2}: /.test(jingle.internal_notes ?? ''), 'its internal notes carry the "Closed from the conversation of" line')
  grade(
    jingle.closed_by?.kind === 'note' && jingle.closed_by?.note_id === note.id,
    'closed_by names this note'
  )
  grade(dark.status === 'open', 'the dark mode report is still open')
  grade(!dark.internal_notes, 'and has no internal notes')
} catch (e) {
  console.error(`FAIL: ${e.message}`)
  failures++
} finally {
  if (projectId && bAuth) {
    const del = await call('DELETE', `/api/projects?project_id=${projectId}`).catch((e) => ({ status: () => e.message }))
    console.log(`cleanup DELETE brief -> ${del.status()}`)
  }
  for (const id of feedbackIds) await db.collection('feedback').doc(id).delete().catch(() => {})
  if (appCreated) await db.collection('apps').doc(slug).delete().catch(() => {})
  console.log(`cleanup: ${feedbackIds.length} report(s), app ${appCreated ? 'deleted' : 'not created'}`)
  await browser.close()
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
