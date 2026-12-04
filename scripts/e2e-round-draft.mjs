#!/usr/bin/env node
// Round drafts, slices 4 and 5: the server drafts a round and stores its
// approval email. API walk-through, graded:
//   1. Throwaway brief with a small brief, one user message through /api/chat,
//      one note written by POST /api/briefs/notes (one real model call).
//   2. POST /api/rounds -> 200 with a draft: `pending`, or `failed` with one of
//      the six codes. This makes ONE real curator call (Opus, about $0.05;
//      $0.045 measured on preview).
//   3. GET /api/rounds/<id> -> the stored draft. A pending draft's payload
//      parses as a next-convo paste and its stamp names the live brief
//      version and the note. Its approval email is stored (subject, text
//      with the welcome, the paste-box lines and both links) and printed;
//      `sent_at` is null because preview suppresses the send.
//   4. POST /api/rounds again -> the same pending draft, `reused: true`, with
//      no second model call. (Skipped when the first draft failed.)
//   5. GET /api/rounds/<unknown id> -> 404; POST without project_id -> 400.
// The throwaway brief is deleted at the end, pass or fail, which also runs the
// delete cascade over round_drafts.
// Needs .ibuild4you-bypass + .test-admin-password (the admin resolves to owner).
// Usage: node scripts/e2e-round-draft.mjs

import { launchLoggedIn, BASE } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)
const TITLE = `E2E round draft ${stamp} — delete me`
const FAIL_CODES = ['no_brief', 'over_budget', 'model_failed', 'invalid_payload', 'drop_unmatched', 'no_welcome']

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}

const { browser, page } = await launchLoggedIn()
let projectId = null
let auth = null

// Errors are cut to their first line: Playwright's full error echoes headers
// (Bearer token, bypass cookie). The curator call may take minutes, so the
// timeout is just under the route's own 300 s.
const call = (method, path, data) =>
  page.request
    .fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      data: data ? JSON.stringify(data) : undefined,
      timeout: 295000,
    })
    .catch((e) => {
      throw new Error(`${method} ${path}: ${String(e.message).split('\n')[0]}`)
    })

const BRIEF = {
  problem: 'Dog walkers cannot take bookings online',
  target_users: 'Local dog owners',
  features: ['Booking page'],
  constraints: 'Mobile first',
  additional_context: '',
  decisions: [{ topic: 'Payment', decision: 'Cash only' }],
  open_risks: [{ text: 'Who answers the phone on weekends?', owner: 'maker' }],
}

try {
  // --- 1. Throwaway brief, one message, one note ---
  await page.getByRole('button', { name: 'New brief' }).first().click()
  await page.waitForTimeout(400)
  await page.locator('#project-json').fill(
    JSON.stringify({
      _payload_type: 'new-project',
      title: TITLE,
      welcome_message: `Hello ${stamp}, tell me about your idea.`,
      brief: BRIEF,
    })
  )
  const respP = page
    .waitForResponse((r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'POST', { timeout: 15000 })
    .catch(() => null)
  await page.getByRole('button', { name: 'Import & create' }).click()
  const resp = await respP
  if (!resp || resp.status() !== 201) throw new Error(`create failed: ${resp?.status()}`)
  const proj = await resp.json()
  projectId = proj.id
  auth = resp.request().headers()['authorization']
  console.log(`created ${proj.id} (${proj.slug})`)

  const sessions = await (await call('GET', `/api/sessions?project_id=${projectId}`)).json()
  const sessionId = sessions[0]?.id
  if (!sessionId) throw new Error('no session on the new brief')
  const chat = await call('POST', '/api/chat', {
    session_id: sessionId,
    content: `I also want customers to get a text reminder the day before a walk, and card payment is fine after all (${stamp}).`,
  })
  await chat.text().catch(() => '')
  grade(chat.status() === 200, `POST /api/chat -> ${chat.status()}`)

  const noteRes = await call('POST', '/api/briefs/notes', { project_id: projectId })
  grade(noteRes.status() === 200, `POST /api/briefs/notes -> ${noteRes.status()}`)
  const n = await (await call('GET', `/api/briefs/notes?project_id=${projectId}`)).json()
  grade(Array.isArray(n.notes) && n.notes.length === 1, `1 unfolded note (got ${n.notes?.length})`)
  const noteId = n.notes?.[0]?.id
  const liveVersion = n.brief_version

  // --- 2. Draft the round ---
  const t0 = Date.now()
  const post = await call('POST', '/api/rounds', { project_id: projectId })
  const body = await post.json().catch(() => ({}))
  console.log(`POST /api/rounds took ${Math.round((Date.now() - t0) / 1000)} s -> ${JSON.stringify(body).slice(0, 300)}`)
  grade(post.status() === 200, `POST /api/rounds -> ${post.status()}`)
  grade(typeof body.draft_id === 'string' && body.draft_id.length > 0, 'the answer carries a draft_id')
  grade(body.state === 'pending' || (body.state === 'failed' && FAIL_CODES.includes(body.code)), `state ${body.state}${body.code ? ` (${body.code})` : ''}`)
  grade(body.state === 'pending', 'the draft is pending (a failed draft is a valid answer but not the one wanted here)')

  // --- 3. Read it back ---
  if (body.draft_id) {
    const get = await call('GET', `/api/rounds/${body.draft_id}`)
    grade(get.status() === 200, `GET /api/rounds/<id> -> ${get.status()}`)
    const draft = (await get.json().catch(() => ({}))).draft || {}
    grade(draft.id === body.draft_id && draft.project_id === projectId, 'the stored draft is this one, on this brief')
    grade(draft.trigger === 'manual', `trigger ${draft.trigger}`)
    console.log(`model ${draft.model}, cost $${draft.cost_usd}`)
    if (draft.state === 'pending') {
      let payload = null
      try {
        payload = JSON.parse(draft.payload)
      } catch {
        // graded below
      }
      grade(payload?._payload_type === 'next-convo', `payload parses as a next-convo paste (${payload?._payload_type})`)
      grade(typeof payload?.welcome_message === 'string' && payload.welcome_message.trim().length > 0, 'the payload has a welcome message')
      grade(draft.stamp?.brief_version === liveVersion, `stamp version ${draft.stamp?.brief_version} is the live version ${liveVersion}`)
      grade(Array.isArray(draft.stamp?.note_ids) && draft.stamp.note_ids.includes(noteId), 'the stamp lists the note')
      grade(JSON.stringify(payload?._prep_stamp) === JSON.stringify(draft.stamp), 'the payload carries the same stamp')
      grade(draft.result === null, 'no result yet')
      grade(Array.isArray(draft.preview_lines) && draft.preview_lines.length > 0, `preview lines: ${JSON.stringify(draft.preview_lines)}`)

      // The approval email, as stored. Preview suppresses the send.
      const email = draft.email || {}
      const emailText = typeof email.text === 'string' ? email.text : ''
      console.log(`--- approval email ---\nSubject: ${email.subject}\n\n${emailText}\n--- end of email ---`)
      grade(typeof email.subject === 'string' && email.subject.startsWith('Round ready: '), `email subject: ${email.subject}`)
      grade(typeof payload?.welcome_message === 'string' && emailText.includes(payload.welcome_message), 'the email carries the welcome word for word')
      const previewLines = Array.isArray(draft.preview_lines) ? draft.preview_lines : []
      grade(previewLines.every((line) => emailText.includes(line)), 'the email carries each preview line')
      grade(emailText.includes(`/rounds/${body.draft_id}?approve=1`), 'the email has the approve link for this draft')
      grade(emailText.includes(`&draft=${body.draft_id}`), 'the email has the Brief tab link for this draft')
      grade(draft.email?.sent_at === null, `email.sent_at is null on preview (${draft.email?.sent_at})`)
      console.log(`curator summary: ${draft.curator_notes?.summary_for_builder}`)

      // --- 4. A second press returns the same draft, with no model call ---
      const t1 = Date.now()
      const again = await call('POST', '/api/rounds', { project_id: projectId })
      const b2 = await again.json().catch(() => ({}))
      grade(again.status() === 200 && b2.reused === true && b2.draft_id === body.draft_id, `second press reuses the draft (${JSON.stringify(b2)})`)
      grade(Date.now() - t1 < 15000, `the second press was quick (${Date.now() - t1} ms)`)
    } else {
      console.log(`failed draft error: ${JSON.stringify(draft.error)}`)
    }
  }

  // --- 5. The refusals ---
  const missing = await call('GET', '/api/rounds/no-such-draft-id')
  grade(missing.status() === 404, `GET an unknown draft -> ${missing.status()}`)
  const bad = await call('POST', '/api/rounds', {})
  grade(bad.status() === 400, `POST without project_id -> ${bad.status()}`)
} catch (e) {
  grade(false, `threw: ${e.message}`)
} finally {
  if (projectId && auth) {
    const del = await call('DELETE', `/api/projects?project_id=${projectId}`).catch((e) => ({ status: () => e.message }))
    console.log(`cleanup DELETE -> ${del.status()}`)
  }
  await browser.close()
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
