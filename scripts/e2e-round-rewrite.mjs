#!/usr/bin/env node
// Round drafts: a brief over its 30,000-character budget is drafted as a whole
// rewrite, not a failure. API walk-through plus the approval page, graded:
//   1. Throwaway brief by Import JSON: a maker at an example.com address (preview
//      never sends to it) and a whole brief built here, above 30,000 characters
//      as the app counts them (compact JSON without decision provenance,
//      `briefSizeChars`): about 140 invented filler features with near-duplicates,
//      eight dated shipped batches, six queued items, two unlocked decisions and
//      one locked one (`Payment`, "Stripe only"). Grade: the live brief from
//      GET /api/briefs is above 30,000.
//   2. One chat message from the test-cast originator (an apprentice on the brief,
//      so it counts as the maker's answer) asking for one new thing, then one
//      note by POST /api/briefs/notes. SKIP the rest when the note writer writes
//      no note (`brief.note_empty`): the run then prints that the rewrite was not
//      tested and exits non-zero, never ALL PASS. The message asks for something
//      the brief does not hold (no mute button anywhere in it), so the note writer
//      has something to write down.
//   3. POST /api/rounds -> 200, state `pending`. This makes ONE real curator call
//      (Opus, rewriting a whole brief: more output than a patch, so dearer and
//      slower than the round-draft check's calls; read the duration printed and
//      the `round.curate` row in `api_usage`, against the 240 s deadline; the
//      first run, 2026-12-09, took 24 s and cost $0.11). A
//      `failed` draft prints its code and message and FAILs.
//   4. GET /api/rounds/<id>: the payload parses, has a `brief` and no
//      `brief_patch`; `rewrite.size_before` is above 30,000 and `rewrite.size_after`
//      at or under it (WARN above 24,000, the size the curator aims under); the
//      payload's `Payment` decision is word for word and locked; the email's
//      subject starts "Round ready, brief rewritten:" and its text holds the
//      sizes ("characters before"). The email text and `rewrite` are printed.
//   5. Open /rounds/<id>?approve=1 in the logged-in page (the email's link): the
//      draft is `applied`, the live brief is one version up and at or under
//      30,000, the `Payment` lock is word for word and locked, the note is
//      folded, the next step ran as `start` (conversation 2; `none` passes with
//      a WARN and means a real mismatch to read) and the maker email was
//      suppressed.
//   6. Open the link again: the same result, no conversation 3.
//   7. Delete the brief (pass or fail).
// The run makes one curator call, plus the note writer, Sam's chat reply and, on
// approve, the small nudge-text call. Rerunning the same day works: every run
// creates its own brief. The maker's email goes to an example.com address, which
// preview suppresses (`result.suppressed`); the run never emails a real maker.
// The throwaway brief is deleted at the end, pass or fail, which also runs the
// delete cascade over round_drafts.
// Needs .ibuild4you-bypass + .test-admin-password (the admin resolves to owner),
// and .test-cast-passwords.json (the speaker signs in at step 2).
// Usage: node scripts/e2e-round-rewrite.mjs

import { launchLoggedIn, loginWithPassword, readCastPassword, BASE } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)
const TITLE = `E2E round rewrite ${stamp} — delete me`
const BUDGET = 30000
// The size the curator aims under (BRIEF_WARN_CHARS): more than this is a WARN.
const AIM = 24000

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}
const skip = (label) => console.log(`SKIP: ${label}`)
// Not a failure, but worth a look when reading the run.
const warn = (label) => console.log(`WARN: ${label}`)
// Set when the rewrite was never drafted, so the run cannot end on ALL PASS.
let untested = null

// The maker is an example.com address: preview sends only to @ibuild4you.com
// and one personal address, so a maker email to this one is suppressed.
const MAKER = `round-rewrite-${stamp}@example.com`
// An approve is cut off by the platform at 100 s and its claim holds 120 s.
const APPROVE_MS = 110000
// The text of copy.rounds.page.savedBrief(v) before the number.
const SAVED_BRIEF = 'The brief is saved as v'
// The test-cast originator (scripts/fixtures/scenarios/multi-human-cast.mjs) sends
// the chat message. It is on the brief as an apprentice, so its message counts as
// the maker's (countsAsMakerActivity), but no approve email goes to it: preview
// really sends to @ibuild4you.com addresses, and an approve emails every `maker` row.
const SPEAKER = 'test-originator@ibuild4you.com'
const LOCKED = { topic: 'Payment', decision: 'Stripe only', locked: true }

const { browser, page } = await launchLoggedIn()
let projectId = null
let auth = null
// The signed-in SPEAKER ({ page, auth }), set in step 2.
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

// The size as the app counts it (lib/agent/brief-size.ts, briefSizeChars): compact
// JSON of the content with the decision provenance stamps removed.
const PROVENANCE = ['decided_at', 'decided_in_session', 'revised_at', 'revised_in_session']
const briefSize = (content) => {
  const decisions = Array.isArray(content?.decisions)
    ? content.decisions.map((d) => {
        const rest = { ...d }
        for (const k of PROVENANCE) delete rest[k]
        return rest
      })
    : content?.decisions
  return JSON.stringify(decisions === undefined ? content : { ...content, decisions }).length
}

// An invented shapes game with filler features. Every other feature is a
// near-duplicate of the one before it, so a rewrite has something to merge.
// Built until it is well over the budget; the numbers printed at step 1 show it.
const SHAPES = ['circle', 'square', 'triangle', 'star', 'hexagon', 'diamond', 'oval', 'cross', 'heart', 'arrow']
const buildBrief = () => {
  const features = []
  for (let i = 0; i < 140; i++) {
    const shape = SHAPES[i % SHAPES.length]
    const level = Math.floor(i / 2) + 1
    const variant = i % 2 === 0 ? 'in the practice round' : 'in the practice rounds'
    features.push(
      `Level ${level}: the player finds the ${shape} among the other shapes ${variant}, the ${shape} glows softly when it is tapped, the score goes up by ${level} points, and the round ends after ${5 + (level % 6)} correct taps or a wrong tap.`
    )
  }
  const shipped = []
  for (let b = 0; b < 8; b++) {
    shipped.push({
      date: `2026-0${b + 1}-1${b}`,
      items: [0, 1, 2, 3].map((k) => `Batch ${b + 1} item ${k + 1}: the ${SHAPES[(b + k) % SHAPES.length]} board loads in under a second and shows the level number at the top.`),
    })
  }
  const queued = ['A sound volume slider', 'A pause screen', 'A score history page', 'A bigger font option', 'A dark colour theme', 'A short tutorial'].map(
    (t) => `${t} (not built yet, ${stamp})`
  )
  const brief = {
    problem: 'Young children have no simple game that teaches them to tell shapes apart',
    target_users: 'Children aged four to seven and their parents',
    features,
    constraints: 'Works on a phone. No sign-in. No ads.',
    additional_context: 'An invented test brief for a preview check; it describes no real project.',
    decisions: [
      { topic: 'Colour theme', decision: 'Soft pastel colours on a white board' },
      { topic: 'Sound', decision: 'A short chime on a right tap and none on a wrong tap' },
      LOCKED,
    ],
    open_risks: [{ text: 'Whether children under five can read the level number', owner: 'maker' }],
    shipped,
    queued,
  }
  return brief
}

try {
  // --- 1. Throwaway brief above the budget ---
  const BRIEF = buildBrief()
  const created = briefSize(BRIEF)
  console.log(`the brief as built: ${created} characters, ${BRIEF.features.length} features`)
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
    .waitForResponse((r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'POST', { timeout: 30000 })
    .catch(() => null)
  await page.getByRole('button', { name: 'Import & create' }).click()
  const resp = await respP
  if (!resp || resp.status() !== 201) throw new Error(`create failed: ${resp?.status()}`)
  const proj = await resp.json()
  projectId = proj.id
  auth = resp.request().headers()['authorization']
  console.log(`created ${proj.id} (${proj.slug})`)

  const liveBrief = async () => {
    const res = await call('GET', `/api/briefs?project_id=${projectId}`)
    return res.json().catch(() => null)
  }
  const live0 = await liveBrief()
  const size0 = briefSize(live0?.content)
  grade(size0 > BUDGET, `the live brief is over the budget: ${size0} characters (v${live0?.version})`)

  // --- 2. One message, one note ---
  const sessions = await (await call('GET', `/api/sessions?project_id=${projectId}`)).json()
  const sessionId = sessions[0]?.id
  if (!sessionId) throw new Error('no session on the new brief')
  // The speaker signs in after the brief exists; without a token step 2 cannot go on.
  speaker = await signInAs(SPEAKER)
  if (!speaker.auth) throw new Error('the speaker page made no API call to take a token from')
  const chatStatus = await speakerChat(sessionId, `Please add a mute button (${stamp}).`)
  grade(chatStatus === 200, `the speaker's POST /api/chat -> ${chatStatus}`)

  const noteRes = await call('POST', '/api/briefs/notes', { project_id: projectId })
  grade(noteRes.status() === 200, `POST /api/briefs/notes -> ${noteRes.status()}`)
  const n = await (await call('GET', `/api/briefs/notes?project_id=${projectId}`)).json().catch(() => ({}))
  const noteId = n.notes?.[0]?.id
  const liveVersion = n.brief_version
  if (!noteId) {
    skip(`steps 3 to 6: the note writer wrote no note for the speaker's message (brief.note_empty; ${n.notes?.length} unfolded)`)
    untested = 'no note was written, so the rewrite was not tested'
  } else {
    grade(true, `1 unfolded note, brief v${liveVersion}`)

    // --- 3. Draft the round ---
    const t0 = Date.now()
    const post = await call('POST', '/api/rounds', { project_id: projectId })
    const body = await post.json().catch(() => ({}))
    console.log(`POST /api/rounds took ${Math.round((Date.now() - t0) / 1000)} s -> ${JSON.stringify(body).slice(0, 300)}`)
    grade(post.status() === 200, `POST /api/rounds -> ${post.status()}`)
    grade(typeof body.draft_id === 'string' && body.draft_id.length > 0, 'the answer carries a draft_id')
    grade(body.state === 'pending', `state ${body.state}${body.code ? ` (${body.code})` : ''}`)

    // --- 4. Read it back ---
    let pendingId = null
    if (body.draft_id) {
      const get = await call('GET', `/api/rounds/${body.draft_id}`)
      grade(get.status() === 200, `GET /api/rounds/<id> -> ${get.status()}`)
      const draft = (await get.json().catch(() => ({}))).draft || {}
      console.log(`model ${draft.model}, cost $${draft.cost_usd}`)
      if (draft.state !== 'pending') {
        console.log(`failed draft: ${draft.error?.code}: ${draft.error?.message}`)
      } else {
        pendingId = body.draft_id
        let payload = null
        try {
          payload = JSON.parse(draft.payload)
        } catch {
          // graded below
        }
        grade(payload !== null && typeof payload === 'object', 'the payload parses')
        grade(
          payload?.brief !== null && typeof payload?.brief === 'object' && payload?.brief_patch === undefined,
          `the payload has a brief and no brief_patch (keys: ${Object.keys(payload || {}).join(', ')})`
        )
        const rewrite = draft.rewrite || {}
        console.log(`rewrite: ${JSON.stringify(rewrite)}`)
        grade(rewrite.size_before > BUDGET, `rewrite.size_before ${rewrite.size_before} is over ${BUDGET}`)
        grade(typeof rewrite.size_after === 'number' && rewrite.size_after <= BUDGET, `rewrite.size_after ${rewrite.size_after} is at or under ${BUDGET}`)
        if (rewrite.size_after > AIM && rewrite.size_after <= BUDGET) warn(`rewrite.size_after ${rewrite.size_after} is over ${AIM}, the size the curator aims under`)
        if (typeof payload?.brief === 'object') {
          grade(briefSize(payload.brief) === rewrite.size_after, `the payload's brief counts ${briefSize(payload.brief)} characters, as rewrite.size_after says`)
        }
        const payment = (payload?.brief?.decisions || []).find((d) => d.topic === LOCKED.topic)
        grade(payment?.decision === LOCKED.decision && payment?.locked === true, `the payload's Payment decision is "${payment?.decision}", locked ${payment?.locked}`)

        // The approval email, as stored. Preview suppresses the send.
        const email = draft.email || {}
        const emailText = typeof email.text === 'string' ? email.text : ''
        console.log(`--- approval email ---\nSubject: ${email.subject}\n\n${emailText}\n--- end of email ---`)
        grade(typeof email.subject === 'string' && email.subject.startsWith('Round ready, brief rewritten:'), `email subject: ${email.subject}`)
        grade(emailText.includes('characters before'), 'the email text holds the sizes ("characters before")')
        console.log(`curator summary: ${draft.curator_notes?.summary_for_builder}`)
      }
    }

    // --- 5. The email's link approves the draft ---
    if (!pendingId) {
      skip('steps 5 and 6: the draft was not pending')
      untested = 'no pending draft was read back, so the approve was not tested'
    } else {
      const listSessions = async () => {
        const res = await call('GET', `/api/sessions?project_id=${projectId}`)
        const list = await res.json().catch(() => [])
        return Array.isArray(list) ? list : []
      }
      const readDraft = async (id) => ((await (await call('GET', `/api/rounds/${id}`)).json().catch(() => ({}))).draft) || {}
      const mainText = () => page.locator('main').innerText().then((t) => t.replace(/\s+/g, ' ').trim())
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

      const sessionsBefore = await listSessions()
      const tA = Date.now()
      const saved1 = await openApprovalLink(pendingId)
      console.log(`the approve link took ${Math.round((Date.now() - tA) / 1000)} s`)
      grade(saved1, `the page says "${SAVED_BRIEF}<n>."`)
      const text1 = await mainText().catch(() => '')
      const d1 = await readDraft(pendingId)
      const r1 = d1.result || {}
      console.log(`result: ${JSON.stringify(r1)}`)
      grade(d1.state === 'applied', `GET /api/rounds/<id> state ${d1.state}`)
      grade(r1.failed_step === null, `no step failed after the brief was saved (${r1.failed_step}: ${r1.failed_message})`)
      const live1 = await liveBrief()
      grade(live1?.version === liveVersion + 1, `the brief moved from v${liveVersion} to v${live1?.version} (wanted one up)`)
      const size1 = briefSize(live1?.content)
      grade(size1 <= BUDGET, `the live brief is ${size1} characters, at or under ${BUDGET}`)
      const pay1 = (live1?.content?.decisions || []).find((d) => d.topic === LOCKED.topic)
      grade(pay1?.decision === LOCKED.decision && pay1?.locked === true, `the live Payment decision is "${pay1?.decision}", locked ${pay1?.locked}`)
      const afterApprove = await (await call('GET', `/api/briefs/notes?project_id=${projectId}`)).json().catch(() => ({}))
      grade(Array.isArray(afterApprove.notes) && afterApprove.notes.length === 0, `the note is folded (${afterApprove.notes?.length} unfolded)`)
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
      const sessionsApproved = await listSessions()
      grade(
        r1.step === 'start' ? sessionsApproved.length === sessionsBefore.length + 1 : sessionsApproved.length === sessionsBefore.length,
        `conversations ${sessionsBefore.length} -> ${sessionsApproved.length}`
      )

      // --- 6. Opening the link again changes nothing ---
      if (d1.state !== 'applied') {
        skip(`step 6: the draft did not reach applied in step 5 (state ${d1.state})`)
      } else {
        const saved2 = await openApprovalLink(pendingId)
        const text2 = await mainText().catch(() => '')
        grade(saved2 && text2 === text1, 'the second visit shows the same result text')
        const d2 = await readDraft(pendingId)
        grade(JSON.stringify(d2.result) === JSON.stringify(r1), 'the second visit left the stored result as it was')
        const sessionsAgain = await listSessions()
        grade(sessionsAgain.length === sessionsApproved.length, `the second visit started no conversation (${sessionsAgain.length}, none numbered 3)`)
      }
    }
  }
} catch (e) {
  grade(false, `threw: ${e.message}`)
} finally {
  // --- 7. Delete the brief ---
  if (projectId && auth) {
    const del = await call('DELETE', `/api/projects?project_id=${projectId}`).catch((e) => ({ status: () => e.message }))
    console.log(`cleanup DELETE -> ${del.status()}`)
  }
  await browser.close()
}

if (failures > 0) {
  console.log(`${failures} FAILED`)
  process.exit(1)
}
if (untested) {
  console.log(`SKIPPED: ${untested}. Not a pass.`)
  process.exit(1)
}
console.log('ALL PASS')
process.exit(0)
