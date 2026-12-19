#!/usr/bin/env node
// Round drafts, slices 4 to 6: the server drafts a round, stores its approval
// email, and an owner approves or dismisses it. API walk-through plus the
// approval page, graded:
//   1. Throwaway brief with a small brief and a maker at an example.com address
//      (preview never sends to it), one user message through /api/chat, one note
//      written by POST /api/briefs/notes (one real model call). The chat message
//      is sent by the test-cast originator, who is on the brief as an apprentice,
//      so it counts as a maker answer. Not a maker row: preview really sends to
//      @ibuild4you.com addresses and an approve emails every maker. Not the test
//      admin: an owner's message is Builder guidance, and the note writer wrote
//      no note for it (`brief.note_empty`) twice in a row on 2026-12-04, which
//      failed three grades.
//   2. POST /api/rounds -> 200 with a draft: `pending`, or `failed` with one of
//      the six codes. This makes ONE real curator call (Opus, about $0.05;
//      $0.045 measured on preview).
//   3. GET /api/rounds/<id> -> the stored draft. A pending draft's payload
//      parses as a next-convo paste and its stamp names the live brief
//      version and the note. Its approval email is stored (subject, a text of
//      at most 240 words with the counts line, the approve link and the page
//      link, and no welcome) and printed; `sent_at` is null because preview
//      suppresses the send, and `send_claimed_at` is null or missing because
//      the claim was released.
//   3b. Open /rounds/<id>#provenance (no approve): the short block shows,
//      Approve sits under it, the provenance section is open from the
//      fragment and the others are closed, and a click opens one. Nothing is
//      pressed.
//   4. POST /api/rounds again -> the same pending draft, `reused: true`, with
//      no second model call. (Skipped when the first draft failed.)
//   5. GET /api/rounds/<unknown id> -> 404; POST without project_id -> 400.
//   6. Open /rounds/<id>?approve=1 in the logged-in page (the email's link):
//      the page says the brief is saved, the draft is `applied`, nothing failed,
//      the next step ran as `start` (conversation 2) or `none` and the maker
//      email was suppressed, the address bar lost `approve`, the project's
//      pending pointer is cleared and the note is folded. The opening is
//      answered by the speaker, so `start` with conversation 2 is the expected
//      next step; `none` still passes with a WARN and now means a real mismatch
//      to read.
//   7. Open the link again: the same result, no new conversation.
//   8. POST /api/rounds/<id>/approve directly: 200 with the stored result.
//   9. Stale: a further message and note, a second draft (a second curator
//      call), another message and note, then approve the second draft: 409
//      `stale`, the draft is `stale`, the brief version has not moved. The
//      messages come from the speaker too. SKIP when the note writer writes no
//      note (`brief.note_empty`) or the daily cap answers 429.
//  10. Dismiss: a third draft (the third curator call, the cap), dismiss -> 200,
//      then approve on it -> 409 `not_pending` with state `dismissed`. SKIP on 429.
//  11. A signed-in user who is not an owner of the brief (the test-cast reviewer)
//      gets 403 from GET /api/rounds/<id> and from POST .../approve. SKIP when
//      .test-cast-passwords.json is missing or that sign-in does not work.
// Steps 6 to 10 need a pending draft from step 2 and are skipped without one.
// The run makes three curator calls (Opus), about $0.15, plus the note writer,
// Sam's chat replies and, on approve, the small nudge-text call.
// Rerunning the same day works: every run creates its own brief, and the daily
// cap (3 curator calls per brief per Pacific day) counts per brief. A 429 can
// only come if one brief takes a fourth call, which this script never does; if
// one comes anyway, the affected step prints SKIP with that reason.
// The maker's email goes to an example.com address, which preview suppresses
// (`result.suppressed`); the run never emails a real maker.
// The throwaway brief is deleted at the end, pass or fail, which also runs the
// delete cascade over round_drafts.
// Needs .ibuild4you-bypass + .test-admin-password (the admin resolves to owner),
// and .test-cast-passwords.json for the whole run (the speaker signs in at
// step 1; step 11 still SKIPs when the outsider cannot sign in).
// Usage: node scripts/e2e-round-draft.mjs

import { launchLoggedIn, loginWithPassword, readCastPassword, BASE } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)
const TITLE = `E2E round draft ${stamp} — delete me`
const FAIL_CODES = ['no_brief', 'over_budget', 'model_failed', 'invalid_payload', 'drop_unmatched', 'no_welcome', 'rewrite_over_budget']

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}
const skip = (label) => console.log(`SKIP: ${label}`)
// Not a failure, but worth a look when reading the run.
const warn = (label) => console.log(`WARN: ${label}`)

// The maker is an example.com address: preview sends only to @ibuild4you.com
// and one personal address, so a maker email to this one is suppressed.
const MAKER = `round-draft-${stamp}@example.com`
// An approve is cut off by the platform at 100 s and its claim holds 120 s.
const APPROVE_MS = 110000
// The text of copy.rounds.page.savedBrief(v) before the number.
const SAVED_BRIEF = 'The brief is saved as v'
// A test-cast identity that is on no part of the throwaway brief.
const OUTSIDER = 'test-reviewer@ibuild4you.com'
// The test-cast originator (scripts/fixtures/scenarios/multi-human-cast.mjs) sends
// the chat messages. It is on the brief as an apprentice, so its messages count as
// the maker's (countsAsMakerActivity), but no approve email goes to it: preview
// really sends to @ibuild4you.com addresses, and an approve emails every `maker` row.
const SPEAKER = 'test-originator@ibuild4you.com'

const { browser, page } = await launchLoggedIn()
let projectId = null
let auth = null
// Set in step 3 when the first draft is pending: steps 6 to 10 approve it.
let pendingId = null
// The signed-in SPEAKER ({ page, auth }), set in step 1.
let speaker = null

// Errors are cut to their first line: Playwright's full error echoes headers
// (Bearer token, bypass cookie). The curator call may take minutes, so the
// timeout is just under the route's own 300 s; an approve passes APPROVE_MS.
const call = (method, path, data, timeout = 295000) =>
  page.request
    .fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      data: data ? JSON.stringify(data) : undefined,
      timeout,
    })
    .catch((e) => {
      throw new Error(`${method} ${path}: ${String(e.message).split('\n')[0]}`)
    })

// Signs a test-cast identity in, in a browser context of its own, and takes
// the Bearer token from the dashboard's first API call. Returns { page, auth };
// auth is null when no API call was seen within 10 s. Throws when the identity
// has no password in .test-cast-passwords.json or the sign-in throws.
// A failure is rethrown with a cleaned message: a navigation error carries the
// URL with the bypass token, and a JSON parse error on the password file can
// quote a fragment of it. Only the first line is kept, the token is redacted,
// and a parse error is not quoted at all.
const signInAs = async (email) => {
  try {
    const castPage = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage()
    let token = null
    castPage.on('request', (r) => {
      const a = r.headers()['authorization']
      if (a && r.url().startsWith(`${BASE}/api/`)) token = a
    })
    await loginWithPassword(castPage, { email, password: readCastPassword(email) })
    for (let i = 0; i < 10 && !token; i++) await castPage.waitForTimeout(1000)
    return { page: castPage, auth: token }
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error(`sign-in as ${email}: the cast password file is not valid JSON`)
    const firstLine = String(e?.message).split('\n')[0]
    throw new Error(`sign-in as ${email}: ${firstLine.replace(/x-vercel-protection-bypass=[^&\s"]+/g, 'x-vercel-protection-bypass=[redacted]')}`)
  }
}

// Posts a chat message as the speaker. The reply is streamed; reading it to the
// end lets the message settle. Errors are cut to their first line, as in `call`.
const speakerChat = async (sessionId, content) => {
  const res = await speaker.page.request
    .fetch(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { authorization: speaker.auth, 'content-type': 'application/json' },
      data: JSON.stringify({ session_id: sessionId, content }),
      timeout: 120000,
    })
    .catch((e) => {
      throw new Error(`POST /api/chat as ${SPEAKER}: ${String(e.message).split('\n')[0]}`)
    })
  await res.text().catch(() => '')
  return res.status()
}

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
      requester_email: MAKER,
      requester_first_name: 'Mara',
      // The only other member: POST /api/projects appends it after the requester.
      participants: [{ email: SPEAKER, first_name: 'Theo', role: 'apprentice' }],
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
  // The speaker signs in after the brief exists; without a token step 1 cannot go on.
  speaker = await signInAs(SPEAKER)
  if (!speaker.auth) throw new Error('the speaker page made no API call to take a token from')
  const chatStatus = await speakerChat(
    sessionId,
    `I also want customers to get a text reminder the day before a walk, and card payment is fine after all (${stamp}).`
  )
  grade(chatStatus === 200, `the speaker's POST /api/chat -> ${chatStatus}`)
  const afterChat = await (await call('GET', `/api/projects?slug=${projectId}`)).json().catch(() => ({}))
  grade(typeof afterChat.last_maker_message_at === 'string', 'the message counts as a maker answer (last_maker_message_at is set)')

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
      pendingId = body.draft_id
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
      const words = emailText.split(/\s+/).filter((t) => !/^https?:\/\//.test(t) && /[\p{L}\p{N}]/u.test(t)).length
      grade(words <= 240, `the email is ${words} words, at most 240`)
      grade(typeof payload?.welcome_message === 'string' && !emailText.includes(payload.welcome_message), 'the email does not carry the welcome')
      const previewLines = Array.isArray(draft.preview_lines) ? draft.preview_lines : []
      const changes = previewLines.find((line) => line.startsWith('Changes: ') && !line.startsWith('Changes: none') && !line.startsWith('Changes: not evaluated'))
      if (changes) grade(emailText.includes(changes.slice('Changes: '.length).replace(/\bdropped\b/g, 'removed')), 'the email carries the counts line')
      grade(emailText.includes(`/rounds/${body.draft_id}?approve=1`), 'the email has the approve link for this draft')
      grade(new RegExp(`/rounds/${body.draft_id}$`, 'm').test(emailText), 'the email has the page link for this draft')
      grade(!emailText.includes('&draft='), 'the email has no Brief tab link')
      grade(draft.email?.sent_at === null, `email.sent_at is null on preview (${draft.email?.sent_at})`)
      // Preview suppresses the send, so the send claim must have been released.
      grade(
        draft.email?.send_claimed_at == null,
        `email.send_claimed_at is null or missing on preview (${draft.email?.send_claimed_at})`
      )
      console.log(`curator summary: ${draft.curator_notes?.summary_for_builder}`)

      // --- 3b. The Review page, without approve: the short block, sections closed ---
      await page.goto(`${BASE}/rounds/${body.draft_id}#provenance`, { waitUntil: 'domcontentloaded' })
      const topShown = await page.getByTestId('round-top').waitFor({ timeout: 30000 }).then(() => true).catch(() => false)
      grade(topShown, 'the Review page opens with the short block')
      if (topShown) {
        grade(await page.getByRole('button', { name: 'Approve and send' }).isVisible(), 'Approve shows under the block')
        const provenance = page.locator('details#provenance')
        grade(await provenance.evaluate((d) => d.open).catch(() => false), 'the #provenance link opened its section')
        grade((await provenance.innerText().catch(() => '')).includes('Made from brief v'), 'the provenance section names the brief version')
        const others = page.locator('details:not(#provenance)')
        grade(await others.evaluateAll((ds) => ds.every((d) => !d.open)), 'every other section starts closed')
        if ((await others.count()) > 0) {
          await others.first().locator('summary').click()
          grade(await others.first().evaluate((d) => d.open), 'a click opens a section')
        }
      }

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

  // --- 6 to 10. Approve, stale and dismiss. They need the pending draft of step 2. ---
  const id1 = pendingId
  if (!id1) {
    skip('steps 6 to 10: the first draft was not pending')
  } else {
    const listSessions = async () => {
      const res = await call('GET', `/api/sessions?project_id=${projectId}`)
      const list = await res.json().catch(() => [])
      return Array.isArray(list) ? list : []
    }
    const readDraft = async (id) => ((await (await call('GET', `/api/rounds/${id}`)).json().catch(() => ({}))).draft) || {}
    const readNotes = async () => (await call('GET', `/api/briefs/notes?project_id=${projectId}`)).json().catch(() => ({}))
    // The project's pointer to its one pending draft (the lookup takes an id too),
    // with the lookup's status: a failed lookup must not read as "no pointer".
    const readPointer = async () => {
      const res = await call('GET', `/api/projects?slug=${projectId}`)
      const project = await res.json().catch(() => ({}))
      return { status: res.status(), pointer: project.round_draft_pending_id ?? null }
    }
    const noPointer = async (label) => {
      const { status, pointer } = await readPointer()
      grade(status === 200 && pointer === null, `${label} (lookup ${status}, pointer ${pointer})`)
    }
    const mainText = () => page.locator('main').innerText().then((t) => t.replace(/\s+/g, ' ').trim())
    // Sent by the speaker; speakerChat reads the streamed reply to the end.
    // Returns the chat status, or null when there is no conversation to post to.
    const sendChat = async (content) => {
      const sessions = await listSessions()
      const active = sessions.find((s) => s.status === 'active') || sessions[0]
      if (!active) return null
      return speakerChat(active.id, content)
    }
    const gradeChat = (status, which) =>
      grade(
        status === 200,
        status === null
          ? `step 9: the speaker's ${which || 'first message'} has no conversation to post to`
          : `step 9: the speaker's POST /api/chat${which ? ` (${which})` : ''} -> ${status}`
      )
    // note_id is null when the note writer found nothing worth a note (brief.note_empty).
    const writeNote = async () => {
      const res = await call('POST', '/api/briefs/notes', { project_id: projectId })
      const out = await res.json().catch(() => ({}))
      return { status: res.status(), noteId: out.note_id ?? null }
    }
    const openApprovalLink = async (id) => {
      await page.goto(`${BASE}/rounds/${id}?approve=1`, { waitUntil: 'domcontentloaded' })
      const saved = await page
        .getByText(SAVED_BRIEF)
        .first()
        .waitFor({ timeout: APPROVE_MS })
        .then(() => true)
        .catch(() => false)
      if (!saved) console.log(`page text: ${(await mainText().catch(() => '')).slice(0, 400)}`)
      return saved
    }

    // --- 6. The email's link approves the draft ---
    const sessionsBefore = await listSessions()
    const tA = Date.now()
    const saved1 = await openApprovalLink(id1)
    console.log(`the approve link took ${Math.round((Date.now() - tA) / 1000)} s`)
    grade(saved1, `the page says "${SAVED_BRIEF}<n>."`)
    const text1 = await mainText().catch(() => '')
    const d1 = await readDraft(id1)
    const r1 = d1.result || {}
    console.log(`result: ${JSON.stringify(r1)}`)
    grade(d1.state === 'applied', `GET /api/rounds/<id> state ${d1.state}`)
    grade(r1.failed_step === null, `no step failed after the brief was saved (${r1.failed_step}: ${r1.failed_message})`)
    grade(typeof r1.brief_version === 'number' && r1.brief_version > liveVersion, `the brief moved from v${liveVersion} to v${r1.brief_version}`)
    grade(
      (r1.step === 'start' && r1.session_number === 2) || r1.step === 'none',
      `the next step ran as ${r1.step}${r1.step === 'start' ? `, conversation ${r1.session_number}` : ''} (wanted start with conversation 2, or none)`
    )
    if (r1.step === 'none') warn('step none: the next step never ran, so no conversation was started and no one was emailed')
    if (r1.step !== 'none') grade(r1.suppressed === true, `the maker email was suppressed on preview (suppressed ${r1.suppressed})`)
    grade(
      Array.isArray(r1.emailed_to) && r1.emailed_to.every((a) => a === MAKER),
      `no address but the example.com maker was in the send list (${JSON.stringify(r1.emailed_to)})`
    )
    // An empty list passes the check above; a started conversation must have emailed the maker.
    if (r1.step === 'start') {
      grade(Array.isArray(r1.emailed_to) && r1.emailed_to.includes(MAKER), `the send list has the maker (${JSON.stringify(r1.emailed_to)})`)
    }
    grade(!page.url().includes('approve'), `the address bar lost approve (${page.url().replace(BASE, '')})`)
    await noPointer('the project has no pending draft any more')
    const afterApprove = await readNotes()
    grade(Array.isArray(afterApprove.notes) && afterApprove.notes.length === 0, `the note is folded (${afterApprove.notes?.length} unfolded)`)
    const sessionsApproved = await listSessions()
    grade(
      r1.step === 'start' ? sessionsApproved.length === sessionsBefore.length + 1 : sessionsApproved.length === sessionsBefore.length,
      `conversations ${sessionsBefore.length} -> ${sessionsApproved.length}`
    )

    if (d1.state !== 'applied') {
      // Both steps wait for the saved-brief text, which an unapplied draft never shows.
      skip(`steps 7 and 8: the draft did not reach applied in step 6 (state ${d1.state})`)
    } else {
      // --- 7. Opening the link again changes nothing ---
      const saved2 = await openApprovalLink(id1)
      const text2 = await mainText().catch(() => '')
      grade(saved2 && text2 === text1, 'the second visit shows the same result text')
      const sessionsAgain = await listSessions()
      grade(sessionsAgain.length === sessionsApproved.length, `the second visit started no conversation (${sessionsAgain.length})`)

      // --- 8. A direct POST returns the stored result ---
      const direct = await call('POST', `/api/rounds/${id1}/approve`, undefined, APPROVE_MS)
      const b8 = await direct.json().catch(() => ({}))
      grade(
        direct.status() === 200 && b8.state === 'applied' && JSON.stringify(b8.result) === JSON.stringify(r1),
        `POST approve on an applied draft -> ${direct.status()} with the stored result`
      )
    }

    // --- 9. Stale: the brief's notes move after a draft was made ---
    gradeChat(await sendChat(`One more thing: walkers should be able to mark a dog as nervous around other dogs (${stamp}-a).`), '')
    const noteA = await writeNote()
    if (noteA.status !== 200 || !noteA.noteId) {
      skip(`step 9: the note writer wrote no note for the speaker's first message (POST notes -> ${noteA.status}, note_id ${noteA.noteId}; brief.note_empty)`)
    } else {
      const t2 = Date.now()
      const second = await call('POST', '/api/rounds', { project_id: projectId })
      const b9 = await second.json().catch(() => ({}))
      console.log(`second POST /api/rounds took ${Math.round((Date.now() - t2) / 1000)} s -> ${JSON.stringify(b9).slice(0, 200)}`)
      if (second.status() === 429) {
        skip('step 9: the daily cap of three curator calls per brief answered 429')
      } else {
        grade(second.status() === 200 && b9.state === 'pending' && b9.reused === false, `the second draft is pending and new (${second.status()} ${JSON.stringify(b9).slice(0, 160)})`)
        const id2 = b9.state === 'pending' ? b9.draft_id : null
        if (id2) {
          gradeChat(await sendChat(`Also, a walker should see a dog's feeding notes before the walk (${stamp}-b).`), 'second message')
          const noteB = await writeNote()
          if (noteB.status !== 200 || !noteB.noteId) {
            skip(`step 9: the note writer wrote no note for the speaker's second message (POST notes -> ${noteB.status}, note_id ${noteB.noteId}; brief.note_empty)`)
          } else {
            const before = (await readNotes()).brief_version
            const stale = await call('POST', `/api/rounds/${id2}/approve`, undefined, APPROVE_MS)
            const b9s = await stale.json().catch(() => ({}))
            grade(stale.status() === 409 && b9s.error === 'stale', `approve on the outdated draft -> ${stale.status()} ${JSON.stringify(b9s)}`)
            grade((await readDraft(id2)).state === 'stale', 'the outdated draft is stale')
            const afterStale = (await readNotes()).brief_version
            grade(afterStale === before, `the brief did not move (v${before} -> v${afterStale})`)
          }
        }
      }
    }

    // --- 10. Dismiss ---
    const t3 = Date.now()
    const third = await call('POST', '/api/rounds', { project_id: projectId })
    const b10 = await third.json().catch(() => ({}))
    console.log(`third POST /api/rounds took ${Math.round((Date.now() - t3) / 1000)} s -> ${JSON.stringify(b10).slice(0, 200)}`)
    if (third.status() === 429) {
      skip('step 10: the daily cap of three curator calls per brief answered 429')
    } else {
      grade(third.status() === 200 && b10.state === 'pending', `a draft to dismiss is pending (${third.status()} ${JSON.stringify(b10).slice(0, 160)})`)
      if (b10.reused === true) console.log('step 9 left its draft pending (it was skipped), so this press reused it')
      const id3 = b10.state === 'pending' ? b10.draft_id : null
      if (id3) {
        const dismiss = await call('POST', `/api/rounds/${id3}/dismiss`)
        const b10d = await dismiss.json().catch(() => ({}))
        grade(dismiss.status() === 200 && b10d.state === 'dismissed', `dismiss -> ${dismiss.status()} ${JSON.stringify(b10d)}`)
        grade((await readDraft(id3)).state === 'dismissed', 'the draft is dismissed')
        await noPointer('the project has no pending draft after the dismiss')
        const after = await call('POST', `/api/rounds/${id3}/approve`, undefined, APPROVE_MS)
        const b10a = await after.json().catch(() => ({}))
        grade(after.status() === 409 && b10a.error === 'not_pending' && b10a.state === 'dismissed', `approve on a dismissed draft -> ${after.status()} ${JSON.stringify(b10a)}`)
      }
    }
  }

  // --- 11. Someone who is not an owner of the brief ---
  if (!body.draft_id) {
    skip('step 11: there is no draft to ask for')
  } else {
    let outsiderPage = null
    let outsiderAuth = null
    let signInFailed = false
    try {
      const signedIn = await signInAs(OUTSIDER)
      outsiderPage = signedIn.page
      outsiderAuth = signedIn.auth
    } catch (e) {
      signInFailed = true
      skip(`step 11: could not sign in as ${OUTSIDER} (${String(e.message).split('\n')[0]})`)
    }
    if (outsiderPage && outsiderAuth) {
      const askAs = (method, path) =>
        outsiderPage.request.fetch(`${BASE}${path}`, { method, headers: { authorization: outsiderAuth }, timeout: 30000 })
      const getAs = await askAs('GET', `/api/rounds/${body.draft_id}`)
      const getBody = await getAs.json().catch(() => ({}))
      grade(getAs.status() === 403 && !getBody.draft, `a non-owner GET /api/rounds/<id> -> ${getAs.status()}, no draft in the answer`)
      const postAs = await askAs('POST', `/api/rounds/${body.draft_id}/approve`)
      grade(postAs.status() === 403, `a non-owner POST .../approve -> ${postAs.status()}`)
    } else if (outsiderPage && !signInFailed) {
      skip('step 11: the signed-in page made no API call to take a token from')
    }
  }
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
