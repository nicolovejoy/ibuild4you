#!/usr/bin/env node
// Verify on preview that the Brief tab names, under the paste box and before
// the press, the queued items and open risks a paste takes out of the brief:
//  1. Stamped whole brief that leaves out one queued item, rewords one, moves
//     one to shipped, leaves out one open risk and changes the owner of
//     another: the queued line names the two that are gone (not the one that
//     moved to shipped), the risks line names the one that is gone (not the
//     one whose owner changed), and the button ends in "anyway". One press
//     runs through to Conversations without stopping, and the saved brief no
//     longer holds the named items.
//  2. Stamped brief_patch that drops a queued item and an open risk by name
//     and moves another queued item to shipped: both lines name the dropped
//     ones only. Not pressed.
//  3. Stamped brief_patch that only adds a feature: neither line shows and no
//     button reads "anyway". Not pressed.
// A risk settled by a folded note needs a note, which only the note writer
// (a model call) makes, so that case stays with lib/brief/__tests__/removed.test.ts.
// Creates a brief via Import JSON, drives, deletes. Headless, Edge, screenshots
// only. Needs .ibuild4you-bypass + .test-admin-password (read by the library).
//   node scripts/e2e-paste-removed.mjs

import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { loginPage, BASE, shotDir } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)

// Strings as in lib/copy.ts (brief.removesQueued, brief.removesRisks).
const queuedLine = (items) =>
  `Removes ${items.length} queued item${items.length === 1 ? '' : 's'} not found in shipped (a reworded one counts): ${items.map((t) => `"${t}"`).join(', ')}`
const risksLine = (items) =>
  `Removes ${items.length} open risk${items.length === 1 ? '' : 's'} that no folded note settles (a reworded one counts): ${items.map((t) => `"${t}"`).join(', ')}`
const STAY_HINT = 'Brief updated. Read the note above'

// All brief text is invented.
const Q_KEEP = 'Export orders to a spreadsheet'
const Q_SHIP = 'Dark mode for the order page'
const Q_GONE = 'Loyalty stamps'
const Q_REWORD = 'Gift cards'
const Q_REWORDED = 'Gift cards for regulars'
const R_KEEP = 'Who pays the card fees?'
const R_OWNER = 'Does the cafe have a tablet at the counter?'
const R_GONE = 'Is pickup time fixed or chosen by the customer?'

const base = {
  problem: 'Customers cannot order online.',
  target_users: 'Local cafe customers.',
  features: ['Online ordering'],
  constraints: '',
  additional_context: '',
}
const firstBrief = {
  ...base,
  queued: [Q_KEEP, Q_SHIP, Q_GONE, Q_REWORD],
  open_risks: [R_KEEP, { text: R_OWNER, owner: 'maker' }, R_GONE],
  shipped: [{ date: '2026-12-01', items: ['Menu page'] }],
}
const secondBrief = {
  ...base,
  queued: [Q_KEEP, Q_REWORDED],
  open_risks: [R_KEEP, { text: R_OWNER, owner: 'builder' }],
  shipped: [
    { date: '2026-12-01', items: ['Menu page'] },
    { date: '2026-12-10', items: [Q_SHIP] },
  ],
}

const payload = {
  _payload_type: 'new-project',
  title: `Paste removed e2e ${stamp}`,
  requester_email: `paste-removed-${stamp}@example.com`,
  requester_first_name: 'Mara',
  brief: firstBrief,
}

const fail = (msg) => { console.error(`FAIL: ${msg}`); process.exitCode = 1 }
const ok = (msg) => console.log(`${msg} ✓`)
const check = (cond, okMsg, failMsg) => (cond ? ok(okMsg) : fail(failMsg))

mkdirSync(shotDir, { recursive: true })
const browser = await chromium.launch({ channel: 'msedge' })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } })
const page = await ctx.newPage()
await loginPage(page)

let brief = null
let authHeader = null

const call = (method, path, data) =>
  page.request
    .fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: authHeader, 'content-type': 'application/json' },
      data: data ? JSON.stringify(data) : undefined,
    })
    .catch((e) => {
      // Cut to the first line: Playwright's full error echoes the Bearer token.
      throw new Error(`${method} ${path}: ${String(e.message).split('\n')[0]}`)
    })
const getLiveBrief = async () => (await call('GET', `/api/briefs?project_id=${brief.id}`)).json()
const mainText = () => page.locator('main').innerText().then((t) => t.replace(/\s+/g, ' '))
const lineText = async (testId) =>
  (await page.getByTestId(testId).count()) > 0 ? (await page.getByTestId(testId).first().innerText()).trim() : null
const shot = (name) => page.screenshot({ path: `${shotDir}/paste-removed-${name}.png`, fullPage: true })

// Open the Brief tab, fill the paste box with a stamped payload and wait for
// the named button (the settled signal: the tab paints from a cache first).
const pasteAndWait = async (payloadFields, buttonName) => {
  const live = await getLiveBrief()
  const json = { ...payloadFields, _prep_stamp: { brief_version: live?.version ?? 0, note_ids: [], report_ids: [] } }
  await page.goto(`${BASE}/projects/${brief.slug}?tab=brief`, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.getByPlaceholder(/prep chat/).fill(JSON.stringify(json))
  const button = page.getByRole('button', { name: buttonName, exact: true })
  try {
    await button.waitFor({ timeout: 15000 })
  } catch {
    const names = await page.getByRole('button', { name: /^Import/ }).allInnerTexts()
    fail(`button "${buttonName}" never showed; import buttons: ${JSON.stringify(names)}`)
    return null
  }
  ok(`button reads "${buttonName}"`)
  // The lines settle a moment after the button.
  await page.waitForTimeout(1000)
  return button
}

const checkLine = async (testId, want, label) => {
  const got = await lineText(testId)
  check(got === want, `${label} reads as expected`, `${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`)
  if (got !== null) {
    const amber = await page.getByTestId(testId).first().evaluate((el) => el.className.includes('text-amber-700'))
    check(amber, `${label} is amber`, `${label} is not in the warning colour`)
  }
}

try {
  // Create through the Import JSON modal, which also captures the builder token.
  await page.getByRole('button', { name: 'New brief' }).first().click()
  await page.waitForTimeout(400)
  await page.locator('#project-json').fill(JSON.stringify(payload))
  const respP = page
    .waitForResponse((r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'POST', { timeout: 15000 })
    .catch(() => null)
  await page.getByRole('button', { name: 'Import & create' }).click()
  const resp = await respP
  if (!resp || resp.status() !== 201) throw new Error(`create failed: ${resp?.status()}`)
  brief = await resp.json()
  authHeader = resp.request().headers()['authorization']
  console.log(`created brief ${brief.id} (${brief.slug})`)

  const seeded = (await getLiveBrief())?.content ?? {}
  if ((seeded.queued ?? []).length !== 4 || (seeded.open_risks ?? []).length !== 3) {
    throw new Error(`the seeded brief does not hold 4 queued and 3 risks: ${JSON.stringify({ queued: seeded.queued, open_risks: seeded.open_risks })}`)
  }
  ok('seeded brief holds 4 queued items and 3 open risks')

  // --- 1. Whole brief: left out, reworded, moved to shipped, owner changed ---
  {
    console.log('\n1. whole brief')
    const button = await pasteAndWait(
      { _payload_type: 'next-convo', brief: secondBrief, welcome_message: 'A new opening for round one.' },
      'Import & remind Mara anyway'
    )
    await shot('1-whole')
    if (button) {
      await checkLine('paste-removed-queued', queuedLine([Q_GONE, Q_REWORD]), 'queued line')
      await checkLine('paste-removed-risks', risksLine([R_GONE]), 'risks line')
      await button.click()
      const landed = await page.waitForURL(/tab=conversations/, { timeout: 60000 }).then(() => true, () => false)
      check(landed, 'one press landed on Conversations', `no hand-off to Conversations: ${page.url()}`)
      await page.waitForTimeout(2500)
      await shot('1-whole-after')
      const text = await mainText()
      check(!text.includes(STAY_HINT), 'the import did not stop on the stay hint', 'the import stopped after the save')
      console.log(`  repeated warnings on the hand-over: ${JSON.stringify(await page.getByTestId('import-passed-warning').allInnerTexts())}`)
      const saved = (await getLiveBrief())?.content ?? {}
      check(
        JSON.stringify(saved.queued) === JSON.stringify([Q_KEEP, Q_REWORDED]),
        'the saved brief holds the two queued items of the paste',
        `saved queued: ${JSON.stringify(saved.queued)}`
      )
      check((saved.open_risks ?? []).length === 2, 'the saved brief holds two open risks', `saved risks: ${JSON.stringify(saved.open_risks)}`)
    }
  }

  // --- 2. Patch: drops by name, one queued item moves to shipped ---
  {
    console.log('\n2. patch with drops')
    const button = await pasteAndWait(
      {
        _payload_type: 'next-convo',
        brief_patch: {
          drop: { queued: [Q_KEEP, Q_REWORDED], open_risks: [R_KEEP] },
          shipped: [{ date: '2026-12-14', items: [Q_REWORDED] }],
        },
      },
      'Import & remind Mara anyway'
    )
    await shot('2-patch')
    if (button) {
      await checkLine('paste-removed-queued', queuedLine([Q_KEEP]), 'queued line')
      await checkLine('paste-removed-risks', risksLine([R_KEEP]), 'risks line')
      console.log(`  changes line: ${JSON.stringify(await lineText('paste-changes'))}`)
    }
  }

  // --- 3. Patch that only adds: nothing named ---
  {
    console.log('\n3. patch that only adds')
    const button = await pasteAndWait(
      { _payload_type: 'next-convo', brief_patch: { features: ['Order history'] } },
      'Import & remind Mara'
    )
    await shot('3-quiet')
    if (button) {
      check((await page.getByTestId('paste-removed-queued').count()) === 0, 'no queued line', 'a queued line showed on a patch that removes nothing')
      check((await page.getByTestId('paste-removed-risks').count()) === 0, 'no risks line', 'a risks line showed on a patch that removes nothing')
      check((await page.getByRole('button', { name: /anyway/ }).count()) === 0, 'no "anyway" button', 'a button reads "anyway" with nothing to warn about')
    }
  }
} catch (e) {
  fail(String(e.message).split('\n')[0])
} finally {
  if (brief && authHeader) {
    const del = await call('DELETE', `/api/projects?project_id=${brief.id}`).catch((e) => ({ status: () => e.message }))
    console.log(`cleanup DELETE -> ${del.status()}`)
  }
  await browser.close()
}

console.log(process.exitCode ? 'FAILED' : 'PASS: removed queued items and open risks are named before the press')
