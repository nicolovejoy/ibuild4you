#!/usr/bin/env node
// Verify on preview that the dashboard list is kept on the device:
//  1. After a first visit, a reload paints the brief card from the stored list
//     while the server's GET /api/projects is held for 8 seconds.
//  2. Signing out through the user menu removes the stored list
//     (localStorage keys starting with "ibuild4you-rq:").
// Seeds one brief (owner only, no session), drives a headless browser as the
// test admin, then deletes the brief. Needs the preview service account:
//   op run --env-file=.env.preview.tpl -- node scripts/with-preview-env.mjs node scripts/e2e-dashboard-on-device.mjs
// Screenshot path is argv[2] (optional).

import { initFixtureDb, cleanAll, makeProject, addMember, iso } from './fixtures/db.mjs'
import { launchLoggedIn, BASE, EMAIL } from './lib/preview-login.mjs'

const SCENARIO = 'dashboard-on-device'
const SLUG = 'test-dashboard-on-device'
const TITLE = 'Dashboard On Device Test'
const KEY_PREFIX = 'ibuild4you-rq:'
const shot = process.argv[2] || null

const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exitCode = 1 }
const ok = (msg) => console.log(`${msg} ✓`)

const { db, adminAuth } = initFixtureDb({ requireWrite: true })

// Count the stored-list keys in the page's localStorage.
const storedKeys = (page) =>
  page.evaluate((prefix) => Object.keys(window.localStorage).filter((k) => k.startsWith(prefix)), KEY_PREFIX)

let browser
try {
  await cleanAll(db, { scenario: SCENARIO })

  const ownerUid = (await adminAuth.getUserByEmail(EMAIL)).uid
  const projectId = await makeProject(
    db,
    {
      title: TITLE,
      slug: SLUG,
      requester_email: 'device@example.com',
      requester_first_name: 'Dana',
      requester_last_name: 'Test',
      shared_at: iso(48 * 3600 * 1000),
    },
    SCENARIO,
  )
  await addMember(db, projectId, { user_id: ownerUid, email: EMAIL, role: 'owner' }, SCENARIO)
  console.log(`seeded ${SLUG} (${projectId})`)

  const launched = await launchLoggedIn({ viewport: { width: 1400, height: 1000 } })
  browser = launched.browser
  const page = launched.page

  // 1. First visit: the card arrives from the server, then give the throttled save time to land.
  await page.goto(`${BASE}/dashboard`, { waitUntil: 'domcontentloaded' })
  const card = page.getByText(TITLE).first()
  await card.waitFor({ timeout: 20000 })
  await page.waitForTimeout(1500)

  // Age the stored list. useProjects has a 60 s staleTime, and a restored query keeps its
  // dataUpdatedAt, so a reload now would not refetch and the hold below would never be hit.
  // The stored shape is PersistedClient { timestamp, buster, clientState: { queries, mutations } },
  // each query { queryKey, queryHash, state: { data, dataUpdatedAt, ... } }.
  const aged = await page.evaluate((prefix) => {
    let changed = 0
    for (const key of Object.keys(window.localStorage).filter((k) => k.startsWith(prefix))) {
      const stored = JSON.parse(window.localStorage.getItem(key))
      for (const q of stored.clientState.queries) {
        if (q.queryKey[0] === 'projects') {
          q.state.dataUpdatedAt = Date.now() - 5 * 60 * 1000
          changed += 1
        }
      }
      window.localStorage.setItem(key, JSON.stringify(stored))
    }
    return changed
  }, KEY_PREFIX)
  if (aged === 0) fail('no stored projects query to age')

  // 2. Hold every later GET of the list for 8 seconds. Sub-paths such as
  // /api/projects/<id> and non-GET calls go straight through.
  let held = 0
  const hold = async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    held += 1
    await new Promise((resolve) => setTimeout(resolve, 8000))
    await route.continue().catch(() => {})
  }
  await page.route('**/api/projects', hold)

  // 3. Reload: the card must show within 4 seconds, long before the held answer.
  await page.reload({ waitUntil: 'domcontentloaded' })
  const reloadedAt = Date.now()
  const painted = await page
    .getByText(TITLE)
    .first()
    .waitFor({ timeout: 4000 })
    .then(() => true)
    .catch(() => false)
  if (shot) await page.screenshot({ path: shot, fullPage: true })
  if (held === 0) fail('the GET /api/projects hold was never hit, so the test proves nothing')
  if (painted) ok('card painted from the device before the server answered')
  else fail('card did not show within 4 s of the reload while the list request was held')

  // 4. Check the stored list exists, then sign out. The hold stays on, so the
  // held answer lands after sign-out, which is the moment a stored list could come back.
  const before = await storedKeys(page)
  if (before.length > 0) ok(`stored list present before sign-out (${before.length} key)`)
  else fail(`no localStorage key starting with ${KEY_PREFIX} before sign-out`)

  // The menu button has no aria-label; its title is the signed-in email.
  await page.locator(`button[title="${EMAIL}"]`).click()
  await page.getByRole('button', { name: 'Sign out' }).click()
  // Two pushes race on sign-out: the menu's push to home and the dashboard's push to login.
  await page.waitForURL((url) => url.pathname === '/' || url.pathname.startsWith('/auth/login'), { timeout: 15000 })

  // Wait until the held answer (8 s after the reload) has landed, then read.
  await page.waitForTimeout(Math.max(0, reloadedAt + 9000 - Date.now()))
  await page.unroute('**/api/projects', hold)
  const after = await storedKeys(page)
  if (after.length === 0) ok('sign-out cleared the stored list')
  else fail(`localStorage still holds after sign-out: ${after.join(', ')}`)
} finally {
  await browser?.close().catch(() => {})
  console.log('cleaned:', await cleanAll(db, { scenario: SCENARIO }))
}
