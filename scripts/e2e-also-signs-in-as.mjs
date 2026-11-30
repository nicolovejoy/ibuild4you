#!/usr/bin/env node
// Verify on preview that a member's second sign-in address merges a duplicate row (#306):
//  1. The roster shows one row for the person, with "Also signs in as alias-gmail@example.com".
//  2. The Gmail row is kept but removed (removed_at set), not deleted, and its merged_into
//     is the AOL row's id.
//  3. The AOL row now holds also_signs_in_as and the Gmail row's user_id.
// Seeds one brief with two maker rows (the AOL row unclaimed, the Gmail row claimed with a
// made-up user id), drives a headless browser as the test admin through People on the
// Settings tab (Add sign-in address, Save, the merge confirm), reads Firestore, then deletes
// everything it seeded. Needs the preview service account:
//   op run --env-file=.env.preview.tpl -- node scripts/with-preview-env.mjs node scripts/e2e-also-signs-in-as.mjs
// Screenshot path is argv[2] (optional).

import { initFixtureDb, cleanAll, makeProject, addMember, iso } from './fixtures/db.mjs'
import { launchLoggedIn, BASE } from './lib/preview-login.mjs'

const SCENARIO = 'also-signs-in-as'
const SLUG = 'test-also-signs-in-as'
const TITLE = 'Also Signs In As Test'
const AOL = 'alias-aol@example.com'
const GMAIL = 'alias-gmail@example.com'
const shot = process.argv[2] || null

const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exitCode = 1 }
const ok = (msg) => console.log(`${msg} ✓`)

const { db, adminAuth } = initFixtureDb({ requireWrite: true })
await cleanAll(db, { scenario: SCENARIO })

const ownerUid = (await adminAuth.getUserByEmail('test@ibuild4you.com')).uid
const projectId = await makeProject(
  db,
  {
    title: TITLE,
    slug: SLUG,
    requester_email: AOL,
    requester_first_name: 'Alex',
    requester_last_name: 'Test',
    shared_at: iso(24 * 3600 * 1000),
    session_count: 0,
  },
  SCENARIO,
)
await addMember(db, projectId, { user_id: ownerUid, email: 'test@ibuild4you.com', role: 'owner' }, SCENARIO)
await addMember(db, projectId, { user_id: '', email: AOL, role: 'maker', brief_role: 'originator' }, SCENARIO)
await addMember(db, projectId, { user_id: 'fake-uid', email: GMAIL, role: 'maker', brief_role: 'originator' }, SCENARIO)
console.log(`seeded ${SLUG} (${projectId})`)

// Launched inside the try, so a browser that fails to start still gets the seed cleaned up.
let browser
try {
  const launched = await launchLoggedIn({ viewport: { width: 1400, height: 1000 } })
  browser = launched.browser
  const page = launched.page
  // The tab is a URL parameter (resolveBuilderTab), so go straight to it.
  // Not networkidle: the builder view keeps live listeners open.
  await page.goto(`${BASE}/projects/${SLUG}?tab=settings`, { waitUntil: 'domcontentloaded' })

  // Two maker rows: each has an access-tier select (the owner's own row has none).
  const tierSelects = page.getByLabel('Access tier')
  await page.getByText(AOL, { exact: true }).first().waitFor({ timeout: 20000 }).catch(() => {})
  const before = await tierSelects.count()
  if (before === 2) ok('roster starts with two maker rows')
  else fail(`expected 2 maker rows before the change, found ${before}`)

  // Open the input on the AOL row (the row holds the unclaimed address).
  const aolRow = page.locator('li').filter({ hasText: AOL }).first()
  await aolRow.getByRole('button', { name: 'Add sign-in address' }).click()
  await aolRow.getByLabel('Second sign-in address').fill(GMAIL)
  await aolRow.getByRole('button', { name: 'Save', exact: true }).click()

  // The Gmail address is another active row's own email, so the merge confirm opens.
  const dialog = page.getByRole('dialog')
  if (await dialog.getByText(/has its own row on this brief/).waitFor({ timeout: 10000 }).then(() => true).catch(() => false)) {
    ok('merge confirm appeared')
  } else {
    fail('merge confirm did not appear')
  }
  if (shot) await page.screenshot({ path: shot.replace(/\.png$/, '-confirm.png'), fullPage: true })
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()

  // Check 1: one maker row, showing the second address.
  const shown = page.getByText(`Also signs in as ${GMAIL}`)
  if (await shown.first().waitFor({ timeout: 20000 }).then(() => true).catch(() => false)) {
    ok(`roster shows "Also signs in as ${GMAIL}"`)
  } else {
    fail(`roster does not show "Also signs in as ${GMAIL}"`)
  }
  const after = await tierSelects.count()
  if (after === 1) ok('roster shows one maker row')
  else fail(`expected 1 maker row after the merge, found ${after}`)
  if (shot) await page.screenshot({ path: shot, fullPage: true })

  // Checks 2 and 3: what Firestore holds.
  const rows = (await db.collection('project_members').where('project_id', '==', projectId).get()).docs.map((d) => ({ id: d.id, ...d.data() }))
  const gmailRow = rows.find((r) => r.email === GMAIL)
  if (gmailRow?.removed_at) ok('the Gmail row is kept with removed_at set')
  else fail(`the Gmail row is not removed: ${JSON.stringify(gmailRow)}`)
  const aolDoc = rows.find((r) => r.email === AOL)
  if (aolDoc && gmailRow?.merged_into === aolDoc.id) ok('the Gmail row\'s merged_into is the AOL row\'s id')
  else fail(`the Gmail row's merged_into is ${gmailRow?.merged_into}, expected ${aolDoc?.id}`)
  if (aolDoc?.also_signs_in_as === GMAIL && aolDoc?.user_id === 'fake-uid') {
    ok('the AOL row holds also_signs_in_as and the Gmail row\'s user_id')
  } else {
    fail(`the AOL row is wrong: also_signs_in_as=${aolDoc?.also_signs_in_as} user_id=${aolDoc?.user_id}`)
  }
} finally {
  await browser?.close()
  console.log('cleaned:', await cleanAll(db, { scenario: SCENARIO }))
}
