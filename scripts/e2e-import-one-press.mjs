#!/usr/bin/env node
// Verify on preview that the Brief tab's Import button also runs the next step:
//  1. Fresh brief (the maker has not answered the open conversation): the button
//     reads "Import & remind Mara". One press imports, emails the reminder
//     (suppressed on preview) and lands on Conversations with no window.
//  2. After a synthetic maker reply: the button reads "Import & start
//     conversation 2". One press imports, starts conversation 2, emails the
//     makers (suppressed) and lands on Conversations with no Start window.
// Creates a brief via Import JSON, drives, deletes.
//   node scripts/e2e-import-one-press.mjs [screenshot-dir]

import { launchLoggedIn, BASE } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)
const shotDir = process.argv[2] || null
const payload = {
  _payload_type: 'new-project',
  title: `One-press import e2e ${stamp}`,
  requester_email: `one-press-${stamp}@example.com`,
  requester_first_name: 'Mara',
  brief: {
    problem: 'Customers cannot order online.',
    target_users: 'Local cafe customers.',
    features: ['Online ordering'],
  },
}

const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exitCode = 1 }
const ok = (msg) => console.log(`${msg} ✓`)

const { browser, page } = await launchLoggedIn({ viewport: { width: 1400, height: 1000 } })

await page.getByRole('button', { name: 'New brief' }).first().click()
await page.waitForTimeout(400)
await page.locator('#project-json').fill(JSON.stringify(payload))
const createRespP = page
  .waitForResponse((r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'POST', { timeout: 15000 })
  .catch(() => null)
await page.getByRole('button', { name: 'Import & create' }).click()
const createResp = await createRespP
if (!createResp || createResp.status() !== 201) {
  fail(`create → ${createResp?.status()}`); await browser.close(); process.exit()
}
const brief = await createResp.json()
const authHeader = createResp.request().headers()['authorization']
console.log(`created brief ${brief.id} (${brief.slug})`)

const getSessions = async () =>
  (await page.request.get(`${BASE}/api/sessions?project_id=${brief.id}`, { headers: { authorization: authHeader } })).json()
const mainText = () => page.locator('main').innerText().then((t) => t.replace(/\s+/g, ' '))

// Paste on the Brief tab, wait for the named one-press button, read the line
// under the box, press, and wait for the hand-off to Conversations.
const pasteAndPress = async (payloadFields, buttonName, expectedLine) => {
  // Stamp the payload as a prep of the live brief would: an unstamped paste
  // warns, and a warning (by design) holds the next step for a second press.
  const live = await (
    await page.request.get(`${BASE}/api/briefs?project_id=${brief.id}`, { headers: { authorization: authHeader } })
  ).json()
  const json = { ...payloadFields, _prep_stamp: { brief_version: live?.version ?? 0, note_ids: [], report_ids: [] } }
  await page.goto(`${BASE}/projects/${brief.slug}?tab=brief`, { waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder(/prep chat/).fill(JSON.stringify(json))
  const button = page.getByRole('button', { name: buttonName, exact: true })
  try {
    await button.waitFor({ timeout: 15000 })
  } catch {
    fail(`button "${buttonName}" never showed`)
    return false
  }
  ok(`button reads "${buttonName}"`)
  const line = await page.getByTestId('paste-follow-up').innerText().catch(() => '')
  if (!expectedLine.test(line)) fail(`line under the box: "${line}"`)
  else ok(`line under the box: "${line}"`)
  if (shotDir) await page.screenshot({ path: `${shotDir}/before-${buttonName.replace(/\W+/g, '-')}.png` })
  await button.click()
  await page.waitForURL(/tab=conversations/, { timeout: 60000 }).catch(() => fail(`no hand-off to Conversations: ${page.url()}`))
  await page.waitForTimeout(2500)
  if (shotDir) await page.screenshot({ path: `${shotDir}/after-${buttonName.replace(/\W+/g, '-')}.png` })
  return true
}

// --- 1. Unanswered conversation: import and remind ---
if (
  await pasteAndPress(
    { _payload_type: 'next-convo', brief: { ...payload.brief, problem: `Remind paste ${stamp}` }, welcome_message: 'A new opening for round one.' },
    'Import & remind Mara',
    /^Goes into conversation 1, which Mara has not answered\. Then emails Mara a reminder\.$/
  )
) {
  const text = await mainText()
  if (await page.getByRole('dialog').count()) fail('a window opened after import and remind')
  else ok('no window after import and remind')
  if (!text.includes('Payload loaded.')) fail('"Payload loaded." line missing')
  else ok('"Payload loaded." line shows')
  if (!/would have emailed one-press-|Reminder emailed to one-press-/.test(text)) fail(`reminder line missing: "${text.slice(0, 300)}"`)
  else ok('reminder line shows (suppressed on preview)')
  const sessions = await getSessions()
  if (sessions.length !== 1) fail(`expected 1 conversation, found ${sessions.length}`)
  else ok('still one conversation')
}

// --- 2. Maker replied: import and start conversation 2 ---
const active = (await getSessions()).find((s) => s.status === 'active')
if (!active) { fail('no active session to reply into'); await browser.close(); process.exit() }
const synth = await page.request.post(`${BASE}/api/admin/sessions`, {
  headers: { authorization: authHeader, 'content-type': 'application/json' },
  data: JSON.stringify({
    project_id: brief.id,
    op: 'add_synthetic_message',
    session_id: active.id,
    role: 'user',
    content: 'Synthetic maker reply (e2e one-press import).',
  }),
})
if (synth.status() !== 200) { fail(`add_synthetic_message → ${synth.status()}`); await browser.close(); process.exit() }
ok('synthetic maker reply added')

if (
  await pasteAndPress(
    { _payload_type: 'next-convo', brief: { ...payload.brief, problem: `Start paste ${stamp}` }, welcome_message: 'Welcome to round two.' },
    'Import & start conversation 2',
    /^Then starts conversation 2 and emails \S+\.$/
  )
) {
  const text = await mainText()
  if (await page.getByRole('dialog').count()) fail('the Start window opened after a one-press start')
  else ok('no Start window after a one-press start')
  if (!text.includes('Payload loaded. Conversation 2 started.')) fail(`started line missing: "${text.slice(0, 300)}"`)
  else ok('"Payload loaded. Conversation 2 started." shows')
  const sessions = await getSessions()
  const nowActive = sessions.filter((s) => s.status === 'active')
  if (sessions.length !== 2) fail(`expected 2 conversations, found ${sessions.length}`)
  else if (nowActive.length !== 1 || nowActive[0].id === active.id) fail('conversation 2 is not the one open')
  else ok('conversation 2 exists and is the open one')
  // The header must settle on Nudge for the new, unanswered conversation.
  if (!(await page.getByRole('button', { name: /^Nudge/ }).count())) fail('header is not on Nudge after the start')
  else ok('header is on Nudge for conversation 2')
  if (!text.includes('Welcome to round two.')) fail('conversation 2 does not show the imported welcome')
  else ok('conversation 2 opens with the imported welcome')
}

const del = await page.request.delete(`${BASE}/api/projects?project_id=${brief.id}`, {
  headers: { authorization: authHeader },
})
console.log(`cleanup DELETE → ${del.status()}`)

await browser.close()
console.log(process.exitCode ? 'FAILED' : 'PASS: one-press import verified')
