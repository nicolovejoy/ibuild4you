#!/usr/bin/env node
// Round drafts, slice 7: the daily check, run by hand on preview. Vercel does
// not schedule crons on preview, but the route is there and answers a request
// that carries the cron secret. This is the one run where the runner meets the
// real draftRound (the unit tests mock it). Graded:
//   1. Throwaway brief whose maker is a test-cast identity (the test admin
//      resolves to owner, and only a maker's message counts as an answer). The
//      maker sends one chat message; POST /api/briefs/notes writes one note
//      (one real model call).
//   2. The cron route without the secret -> 401. With it, before the switch is
//      on -> 200, and this brief is not drafted (no pending pointer).
//   3. The switch script, dry: prints the preview Firebase project, one active
//      owner, "Dry run". Then with --apply: "Written.".
//   4. The cron route again -> 200 with `checked` one higher and `drafted` 1.
//      This makes ONE real curator call (Opus, about $0.05). The stored draft
//      is `pending`, trigger `cron`, with its approval email stored and
//      `sent_at` null (preview suppresses the send) and the claim released.
//   5. The cron route a third time -> `drafted` 0 and the same pending draft
//      (the log line says `pending_fresh`; the answer carries counts only).
//   6. Dismiss the draft -> the project keeps `round_draft_dismissed_key`, the
//      key the daily check reads to leave a dismissed round alone.
//   7. The switch script `off --apply`, then the brief is deleted, pass or fail.
// The answer's counts cover every switched-on brief on preview, so they are
// graded against the count read in step 2, not against fixed numbers.
//
// Needs .ibuild4you-bypass, .test-admin-password, .test-cast-passwords.json,
// and in the environment the PREVIEW values of CRON_SECRET and
// FIREBASE_SERVICE_ACCOUNT (the switch script writes with it). Refuses to run
// against a Firebase project whose id does not contain "preview".
// Usage, from a checkout that has the preview env file:
//   node scripts/with-preview-env.mjs node scripts/e2e-round-cron.mjs
import { spawnSync } from 'node:child_process'
import {
  launchLoggedIn,
  loginWithPassword,
  readCastPassword,
  BASE,
  ROOT,
} from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)
const TITLE = `E2E round cron ${stamp} — delete me`
// The test-cast maker (scripts/fixtures/scenarios/multi-human-cast.mjs).
const MAKER = 'test-originator@ibuild4you.com'

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}

const secret = process.env.CRON_SECRET
const sa = process.env.FIREBASE_SERVICE_ACCOUNT
if (!secret || !sa) {
  // Names only, never a value.
  const missing = [!secret && 'CRON_SECRET', !sa && 'FIREBASE_SERVICE_ACCOUNT'].filter(Boolean)
  console.error(`Not set: ${missing.join(', ')}. Both are needed, with the preview values.`)
  process.exit(1)
}
// The project id is not a secret; nothing else from the key is read here.
const firebaseProject = JSON.parse(sa).project_id
if (!String(firebaseProject).includes('preview')) {
  console.error(`Refusing to run: the Firestore key is for ${firebaseProject}, not preview.`)
  process.exit(1)
}
if (!BASE.includes('preview')) {
  console.error(`Refusing to run against ${BASE}: this check is for preview only.`)
  process.exit(1)
}

// Runs the switch script with this process's environment. Returns its exit
// code and its output (ids, counts and the Firebase project id only).
const runSwitch = (slug, ...args) => {
  const res = spawnSync('node', [`${ROOT}scripts/set-round-autodraft.mjs`, slug, ...args], {
    encoding: 'utf8',
    env: process.env,
  })
  return { code: res.status, out: `${res.stdout}${res.stderr}`.trim() }
}

const { browser, page } = await launchLoggedIn()
let projectId = null
let slug = null
let auth = null
let switchedOn = false

// Errors are cut to their first line: Playwright's full error echoes headers.
const fetchAs = (authorization, method, path, data, timeout = 60000) =>
  page.request
    .fetch(`${BASE}${path}`, {
      method,
      headers: { ...(authorization ? { authorization } : {}), 'content-type': 'application/json' },
      data: data ? JSON.stringify(data) : undefined,
      timeout,
    })
    .catch((e) => {
      throw new Error(`${method} ${path}: ${String(e.message).split('\n')[0]}`)
    })
const call = (method, path, data, timeout) => fetchAs(auth, method, path, data, timeout)
// The page's context holds the Vercel bypass cookie, so the cron route is
// reached; the Bearer here is the cron secret, not a user's token. A curator
// call may take minutes: the timeout is just under the route's own 300 s.
const cron = async (withSecret = true) => {
  const t0 = Date.now()
  const res = await fetchAs(
    withSecret ? `Bearer ${secret}` : null,
    'GET',
    '/api/cron/round-drafts',
    null,
    295000
  )
  const body = await res.json().catch(() => ({}))
  console.log(
    `cron took ${Math.round((Date.now() - t0) / 1000)} s -> ${res.status()} ${JSON.stringify(body)}`
  )
  return { status: res.status(), body }
}
const readProject = async () =>
  (await call('GET', `/api/projects?slug=${projectId}`)).json().catch(() => ({}))

try {
  // --- 1. Throwaway brief, a maker's message, one note ---
  await page.getByRole('button', { name: 'New brief' }).first().click()
  await page.waitForTimeout(400)
  await page.locator('#project-json').fill(
    JSON.stringify({
      _payload_type: 'new-project',
      title: TITLE,
      welcome_message: `Hello ${stamp}, tell me about your idea.`,
      requester_email: MAKER,
      requester_first_name: 'Mara',
      brief: {
        problem: 'Dog walkers cannot take bookings online',
        target_users: 'Local dog owners',
        features: ['Booking page'],
        constraints: 'Mobile first',
        additional_context: '',
        decisions: [{ topic: 'Payment', decision: 'Cash only' }],
        open_risks: [{ text: 'Who answers the phone on weekends?', owner: 'maker' }],
      },
    })
  )
  const respP = page
    .waitForResponse(
      (r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'POST',
      { timeout: 15000 }
    )
    .catch(() => null)
  await page.getByRole('button', { name: 'Import & create' }).click()
  const resp = await respP
  if (!resp || resp.status() !== 201) throw new Error(`create failed: ${resp?.status()}`)
  const proj = await resp.json()
  projectId = proj.id
  slug = proj.slug
  auth = resp.request().headers()['authorization']
  console.log(`created ${projectId} (${slug})`)

  const sessions = await (await call('GET', `/api/sessions?project_id=${projectId}`)).json()
  const sessionId = sessions[0]?.id
  if (!sessionId) throw new Error('no session on the new brief')

  // The maker signs in, in a context of their own, and answers.
  let makerAuth = null
  const makerPage = await (
    await browser.newContext({ viewport: { width: 1200, height: 900 } })
  ).newPage()
  makerPage.on('request', (r) => {
    const a = r.headers()['authorization']
    if (a && r.url().startsWith(`${BASE}/api/`)) makerAuth = a
  })
  await loginWithPassword(makerPage, { email: MAKER, password: readCastPassword(MAKER) })
  for (let i = 0; i < 10 && !makerAuth; i++) await makerPage.waitForTimeout(1000)
  if (!makerAuth) throw new Error('the maker page made no API call to take a token from')
  const chat = await makerPage.request.fetch(`${BASE}/api/chat`, {
    method: 'POST',
    headers: { authorization: makerAuth, 'content-type': 'application/json' },
    data: JSON.stringify({
      session_id: sessionId,
      content: `I also want customers to get a text reminder the day before a walk, and card payment is fine after all (${stamp}).`,
    }),
    timeout: 120000,
  })
  // The reply is streamed; reading it to the end lets the message settle.
  await chat.text().catch(() => '')
  grade(chat.status() === 200, `the maker's POST /api/chat -> ${chat.status()}`)
  grade(
    typeof (await readProject()).last_maker_message_at === 'string',
    'the message counts as a maker answer (last_maker_message_at is set)'
  )

  const noteRes = await call('POST', '/api/briefs/notes', { project_id: projectId }, 120000)
  grade(noteRes.status() === 200, `POST /api/briefs/notes -> ${noteRes.status()}`)
  const n = await (await call('GET', `/api/briefs/notes?project_id=${projectId}`)).json()
  grade(Array.isArray(n.notes) && n.notes.length === 1, `1 unfolded note (got ${n.notes?.length})`)

  // --- 2. The route: no secret, then the secret with the switch off ---
  grade((await cron(false)).status === 401, 'the cron route without the secret -> 401')
  const before = await cron()
  grade(before.status === 200, `the cron route with the secret -> ${before.status}`)
  grade(
    ((await readProject()).round_draft_pending_id ?? null) === null,
    'with the switch off this brief has no draft'
  )

  // --- 3. The switch script ---
  const dry = runSwitch(slug, 'on')
  console.log(dry.out)
  grade(dry.code === 0 && dry.out.includes('Dry run'), `switch on, dry -> exit ${dry.code}`)
  grade(dry.out.includes(`Firebase project: ${firebaseProject}`), 'it names the Firebase project')
  grade(dry.out.includes('active owners: 1'), 'it counts one active owner')
  grade((await readProject()).round_autodraft !== true, 'the dry run wrote nothing')
  const on = runSwitch(slug, 'on', '--apply')
  console.log(on.out)
  switchedOn = on.code === 0
  grade(on.code === 0 && on.out.includes('Written.'), `switch on --apply -> exit ${on.code}`)

  // --- 4. The daily check drafts this brief ---
  const first = await cron()
  grade(first.status === 200, `the cron route -> ${first.status}`)
  grade(
    first.body.checked === before.body.checked + 1,
    `checked went from ${before.body.checked} to ${first.body.checked}`
  )
  grade(
    first.body.drafted === 1 && first.body.errors === 0 && first.body.failed === 0,
    `drafted 1, failed 0, errors 0 (got ${first.body.drafted}, ${first.body.failed}, ${first.body.errors})`
  )
  const draftId = (await readProject()).round_draft_pending_id ?? null
  grade(typeof draftId === 'string', `the brief has a pending draft (${draftId})`)
  if (draftId) {
    const draft = (await (await call('GET', `/api/rounds/${draftId}`)).json()).draft || {}
    grade(draft.state === 'pending', `the draft is ${draft.state}`)
    grade(draft.trigger === 'cron', `trigger ${draft.trigger}`)
    console.log(`model ${draft.model}, cost $${draft.cost_usd}`)
    grade(
      typeof draft.email?.subject === 'string' && typeof draft.email?.text === 'string',
      'its approval email is stored'
    )
    grade(draft.email?.sent_at == null, 'sent_at is null (preview suppresses the send)')
    grade(draft.email?.send_claimed_at == null, 'the send claim was released')

    // --- 5. A second run the same day drafts nothing ---
    const second = await cron()
    grade(
      second.status === 200 && second.body.drafted === 0 && second.body.errors === 0,
      `a second run drafts nothing (drafted ${second.body.drafted}, errors ${second.body.errors})`
    )
    grade(second.body.skipped >= 1, `it skips this brief (skipped ${second.body.skipped})`)
    grade(
      (await readProject()).round_draft_pending_id === draftId,
      'the same draft is still the pending one'
    )

    // --- 6. Dismiss leaves the key the daily check reads ---
    const dismiss = await call('POST', `/api/rounds/${draftId}/dismiss`)
    grade(dismiss.status() === 200, `dismiss -> ${dismiss.status()}`)
    const after = await readProject()
    grade((after.round_draft_pending_id ?? null) === null, 'no pending draft after the dismiss')
    grade(
      /^[0-9a-f]{64}$/.test(after.round_draft_dismissed_key ?? ''),
      'the project keeps round_draft_dismissed_key'
    )
  }
} catch (e) {
  grade(false, `threw: ${e.message}`)
} finally {
  // --- 7. Switch off, then delete ---
  if (switchedOn) {
    const off = runSwitch(slug, 'off', '--apply')
    console.log(off.out)
    grade(off.code === 0, `switch off --apply -> exit ${off.code}`)
  }
  if (projectId && auth) {
    const del = await call('DELETE', `/api/projects?project_id=${projectId}`).catch((e) => ({
      status: () => e.message,
    }))
    console.log(`cleanup DELETE -> ${del.status()}`)
  }
  await browser.close()
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
