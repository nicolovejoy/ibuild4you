#!/usr/bin/env node
// Verify on preview that a maker's email counts as an answer:
//  1. The dashboard card says "<name> emailed …".
//  2. The card's turn badge says "Your turn" (builder side).
//  3. The Conversations tab's reminder strip says "paused (maker replied)".
//  4. The Brief tab's Import button offers "Import & start conversation 2"
//     (not a reminder), and pressing it starts conversation 2 and leaves the
//     welcome the maker answered by email in conversation 1.
// Seeds one brief whose active conversation started 2 hours ago, with no chat
// reply and a maker email 1 hour ago, drives a headless browser as the test
// admin, then deletes the brief. Needs the preview service account:
//   op run --env-file=.env.preview.tpl -- node scripts/with-preview-env.mjs node scripts/e2e-maker-email-answer.mjs
// Screenshot path is argv[2] (optional).

import { initFixtureDb, cleanAll, makeProject, addSession, addMessage, addMember, iso } from './fixtures/db.mjs'
import { launchLoggedIn, BASE } from './lib/preview-login.mjs'

const SCENARIO = 'maker-email-answer'
const SLUG = 'test-maker-email-answer'
const TITLE = 'Maker Email Answer Test'
const shot = process.argv[2] || null

const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exitCode = 1 }
const ok = (msg) => console.log(`${msg} ✓`)

const { db, adminAuth } = initFixtureDb({ requireWrite: true })
await cleanAll(db, { scenario: SCENARIO })

const ownerUid = (await adminAuth.getUserByEmail('test@ibuild4you.com')).uid
const HOUR = 3600 * 1000
const projectId = await makeProject(
  db,
  {
    title: TITLE,
    slug: SLUG,
    requester_email: 'emailer@example.com',
    requester_first_name: 'Robin',
    requester_last_name: 'Test',
    shared_at: iso(48 * HOUR),
    latest_session_created_at: iso(2 * HOUR),
    session_count: 1,
    auto_reminders_enabled: true,
    last_maker_email_at: iso(1 * HOUR),
  },
  SCENARIO,
)
await addMember(db, projectId, { user_id: ownerUid, email: 'test@ibuild4you.com', role: 'owner' }, SCENARIO)
await addMember(db, projectId, { user_id: '', email: 'emailer@example.com', role: 'maker', brief_role: 'originator' }, SCENARIO)
const s = await addSession(db, projectId, { status: 'active', created_at: iso(2 * HOUR) }, SCENARIO)
await addMessage(db, s, { role: 'agent', content: 'Welcome, tell me about your idea.', created_at: iso(2 * HOUR) }, SCENARIO)
console.log(`seeded ${SLUG} (${projectId})`)

const { browser, page } = await launchLoggedIn({ viewport: { width: 1400, height: 1000 } })
let authHeader = null
try {
  await page.goto(`${BASE}/dashboard`, { waitUntil: 'networkidle' })
  const card = page.locator('a, li, div').filter({ hasText: TITLE }).filter({ hasText: 'emailed' }).last()
  await card.waitFor({ timeout: 15000 }).catch(() => {})
  const cardText = (await card.textContent().catch(() => '')) || ''
  if (/Robin emailed/.test(cardText)) ok('card says "Robin emailed …"')
  else fail(`card has no "Robin emailed": ${cardText.slice(0, 300)}`)
  if (/Your turn/.test(cardText)) ok('card badge says Your turn')
  else fail(`card badge is not Your turn: ${cardText.slice(0, 300)}`)
  if (shot) await page.screenshot({ path: shot.replace(/\.png$/, '-dashboard.png'), fullPage: true })

  // The tab is a URL parameter (resolveBuilderTab), so go straight to it.
  // Not networkidle: the Conversations tab keeps a live listener open.
  await page.goto(`${BASE}/projects/${SLUG}?tab=conversations`, { waitUntil: 'domcontentloaded' })
  const strip = page.getByText('Reminders on · paused (maker replied)')
  if (await strip.first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false)) ok('reminder strip says paused (maker replied)')
  else fail('reminder strip does not say paused (maker replied)')
  if (shot) await page.screenshot({ path: shot, fullPage: true })

  // 4. The import treats the email as the answer to conversation 1.
  const authReqP = page.waitForRequest((r) => r.url().includes('/api/') && !!r.headers()['authorization'], { timeout: 20000 })
  await page.goto(`${BASE}/projects/${SLUG}?tab=brief`, { waitUntil: 'domcontentloaded' })
  authHeader = (await authReqP).headers()['authorization']
  const live = await (await page.request.get(`${BASE}/api/briefs?project_id=${projectId}`, { headers: { authorization: authHeader } })).json()
  // Stamped as a prep of the live brief would be: an unstamped paste warns and
  // holds the next step for a second press.
  const payload = {
    _payload_type: 'next-convo',
    brief: { problem: 'Email answer e2e paste' },
    welcome_message: 'Welcome to round two.',
    _prep_stamp: { brief_version: live?.version ?? 0, note_ids: [], report_ids: [] },
  }
  await page.getByPlaceholder(/prep chat/).fill(JSON.stringify(payload))
  const button = page.getByRole('button', { name: 'Import & start conversation 2', exact: true })
  if (!(await button.waitFor({ timeout: 15000 }).then(() => true).catch(() => false))) {
    const names = await page.getByRole('button', { name: /^Import/ }).allInnerTexts()
    fail(`button "Import & start conversation 2" never showed; import buttons: ${JSON.stringify(names)}`)
  } else {
    ok('button reads "Import & start conversation 2"')
    await button.click()
    await page.waitForURL(/tab=conversations/, { timeout: 60000 }).catch(() => fail(`no hand-off to Conversations: ${page.url()}`))
    await page.waitForTimeout(2500)
    if (shot) await page.screenshot({ path: shot.replace(/\.png$/, '-after-import.png'), fullPage: true })
    const sessions = await (await page.request.get(`${BASE}/api/sessions?project_id=${projectId}`, { headers: { authorization: authHeader } })).json()
    if (sessions.length !== 2) fail(`expected 2 conversations, found ${sessions.length}`)
    else ok('conversation 2 was started')
    const first = await db.collection('messages').where('session_id', '==', s).get()
    const kept = first.docs.map((d) => d.data().content)
    if (kept.length !== 1 || kept[0] !== 'Welcome, tell me about your idea.') fail(`conversation 1 changed: ${JSON.stringify(kept)}`)
    else ok('conversation 1 keeps the welcome the maker answered by email')
  }
} finally {
  // Conversation 2 and the imported brief carry no fixture tag, so the app's
  // own delete removes them with the project; cleanAll sweeps what is left.
  if (authHeader) {
    const del = await page.request.delete(`${BASE}/api/projects?project_id=${projectId}`, { headers: { authorization: authHeader } })
    console.log(`cleanup DELETE → ${del.status()}`)
  }
  await browser.close()
  console.log('cleaned:', await cleanAll(db, { scenario: SCENARIO }))
}
