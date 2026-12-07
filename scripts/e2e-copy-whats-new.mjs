#!/usr/bin/env node
// "Copy what's new" on the Brief tab, end to end on preview. Walk-through, graded:
//   1. Throwaway brief (Import JSON), github_repo set. Before any report the
//      button is off: first with "the brief changed outside the last import"
//      (the brief was never pasted), then, once payload_pasted_version is set
//      the way a real import sets it, with "Nothing new since the last import".
//      The "Prep copied" card says never.
//   2. Setup tab -> Advanced -> Mint; the key is read from its read-only field
//      (never printed), one good build report is posted in process with it, and
//      the key is revoked at once.
//   3. Brief tab: the button turns on. Click it; the copied text (clipboard
//      stubbed in the page) is the short prep: header with the version check,
//      title, the brief's version, <notes>, <build_status> with the report and
//      a stamp listing it. No instruction body, no brief JSON, under 4,000
//      characters.
//   4. The notice says the prep includes 1 build report, the "Prep copied"
//      card is no longer "never", and prep_copied_at is newer than the start.
//   5. PUT /api/briefs with that stamp folds the report. The brief is then v2
//      while the last import still says v1, so the button is off with the
//      brief-changed line; after payload_pasted_version moves to v2 it is off
//      with the nothing-new line.
//   6. Screenshots of the desk after step 3 and step 5.
// The throwaway brief is deleted and the key revoked at the end, pass or fail.
// Headless, Edge. Needs .ibuild4you-bypass + .test-admin-password (the test
// admin is a system admin, which minting needs).
// Usage: node scripts/e2e-copy-whats-new.mjs

import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { loginPage, BASE, shotDir } from './lib/preview-login.mjs'
import { bypassFor, goodReport, postReport } from './smoke-build-status.mjs'

const REPO = 'nicolovejoy/e2e-copy-whats-new'
const stamp = Math.floor(performance.now()).toString(36) + Date.now().toString(36).slice(-4)
const TITLE = `E2E copy what's new ${stamp} — delete me`
const startedAt = Date.now()

// Strings as in lib/copy.ts (brief.whatsNewBlocked, brief.copyPrepReports,
// brief.never) and lib/agent/next-convo-prompt.ts (whatsNewHeader).
const BLOCKED_MOVED = 'The brief changed outside the last import, so the comms conversation does not hold it: copy the full prep.'
const BLOCKED_NOTHING = 'Nothing new since the last import: no new notes or build reports.'
const NOTICE_REPORT = 'Includes 1 build report from Code.'
const HEADER_START = "WHAT'S NEW SINCE THE LAST IMPORT"

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}

const browser = await chromium.launch({ channel: 'msedge' })
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } })
const page = await ctx.newPage()
// The copy buttons write to the clipboard; capture the writes before any page script runs.
await page.addInitScript(() => {
  window.__clip = []
  const stub = { writeText: async (t) => { window.__clip.push(t) } }
  Object.defineProperty(navigator, 'clipboard', { value: stub, configurable: true })
})
await loginPage(page)
// Mint a new key and Revoke ask through window.confirm.
page.on('dialog', (d) => d.accept())

let projectId = null
let slug = null
let auth = null
let keyLive = false

// Errors are cut to their first line: Playwright's full error echoes headers
// (Bearer token, bypass cookie).
const call = (method, path, data) =>
  page.request
    .fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      data: data ? JSON.stringify(data) : undefined,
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
  decisions: [],
  open_risks: [],
}

// exact: the project title (it contains "copy what's new") is a rename button in the sidebar.
const btn = page.getByRole('button', { name: "Copy what's new", exact: true })
const blockedLine = page.getByTestId('whats-new-blocked')
const stampCopied = page.getByTestId('stamp-copied')

// Poll until fn() is true or the time is up. The Brief tab paints from a cache
// first and refetches, so a single read right after a reload can be stale.
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true
    await page.waitForTimeout(250)
  }
  return false
}
const lineText = () => blockedLine.textContent({ timeout: 500 }).then((t) => t?.trim() ?? null, () => null)
const buttonOff = () => btn.isDisabled({ timeout: 500 })
// The button is off and the line under it reads `text`.
const offWithLine = (text) => until(async () => (await buttonOff()) && (await lineText()) === text)

// One retry: preview now and then drops or stalls a page load (seen as a goto
// timeout or ERR_NETWORK_IO_SUSPENDED), which says nothing about the feature.
const goto = async (path) => {
  try {
    await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 45000 })
  } catch {
    await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded', timeout: 45000 })
  }
}

const openBrief = async () => {
  await goto(`/projects/${slug}?tab=brief`)
  await btn.waitFor({ timeout: 15000 })
}

const openAdvanced = async () => {
  await goto(`/projects/${slug}?tab=settings`)
  // Connections starts folded on the Settings tab.
  await page.getByRole('button', { name: /^Connections/ }).click()
  await page.getByRole('heading', { name: `Build status key for ${REPO}` }).waitFor({ timeout: 15000 })
}

const revokeKey = async () => {
  await openAdvanced()
  await page.getByRole('button', { name: 'Revoke', exact: true }).click()
  const revoked = await page.getByText('No key yet.').waitFor({ timeout: 15000 }).then(() => true, () => false)
  if (revoked) keyLive = false
  return revoked
}

// A block of the copied text, found only where its tag opens a line: the
// header mentions <prep_stamp> in the middle of a sentence.
const blockOf = (text, tag) =>
  new RegExp(`(?:^|\\n)<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(text)?.[1] ?? null
const hasOpenTag = (text, tag) => new RegExp(`(?:^|\\n)<${tag}>\\n`).test(text)

try {
  // Create through the Import JSON modal, which also captures the builder token.
  await page.getByRole('button', { name: 'New brief' }).first().click()
  await page.waitForTimeout(400)
  await page.locator('#project-json').fill(JSON.stringify({
    _payload_type: 'new-project',
    title: TITLE,
    requester_email: `whats-new-${stamp}@example.com`,
    brief: BRIEF,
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
  auth = resp.request().headers()['authorization']
  console.log(`created ${proj.id} (${proj.slug})`)

  const patchRepo = await call('PATCH', '/api/projects', { project_id: projectId, github_repo: REPO })
  grade(patchRepo.status() === 200, `PATCH github_repo -> ${patchRepo.status()}`)

  // 1. Before any report. The brief was never pasted, so the button is off
  // for "brief changed"; once the last import is set, for "nothing new".
  await openBrief()
  grade(await offWithLine(BLOCKED_MOVED), 'never pasted: button off, line says the brief changed outside the last import')

  const briefNow = await (await call('GET', `/api/briefs?project_id=${projectId}`)).json()
  const v = briefNow?.version
  grade(Number.isInteger(v), `brief version read (v${v})`)
  const setPasted = await call('PATCH', '/api/projects', { project_id: projectId, payload_pasted_version: v })
  grade(setPasted.status() === 200, `PATCH payload_pasted_version ${v} -> ${setPasted.status()}`)
  await openBrief()
  grade(await offWithLine(BLOCKED_NOTHING), 'after the last import: button off, line says nothing new')
  grade(((await stampCopied.textContent()) ?? '').includes('never'), '"Prep copied" card says never')

  // 2. Mint, post one report in process, revoke at once. A key left by an
  // earlier run shows "Mint a new key".
  await openAdvanced()
  await page.getByRole('button', { name: /^Mint/ }).click()
  // Set at once: the mint may land even if reading the field below fails, and
  // the cleanup must still revoke it.
  keyLive = true
  const keyField = page.locator(`#build-status-key-${projectId}`)
  await keyField.waitFor({ timeout: 15000 })
  const key = (await keyField.inputValue()).trim()
  grade(/^bsk_/.test(key), 'minted key shown in the read-only field (value not printed)')

  const posted = await postReport({
    base: BASE,
    bypass: bypassFor(BASE),
    key,
    body: goodReport({ repo: REPO, project: slug, tag: stamp }),
  })
  grade(posted.status === 201, `build report posted -> ${posted.status}`)
  grade(await revokeKey(), 'Revoke -> the panel says "No key yet."')

  const listed = await (await call('GET', `/api/build-status?project_id=${projectId}`)).json()
  grade(listed.reports?.length === 1, `GET /api/build-status lists 1 unfolded report (got ${listed.reports?.length})`)
  const reportId = listed.reports?.[0]?.id

  // 3. The button turns on; click it and read what it copied.
  await openBrief()
  await page.waitForFunction(
    () => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === "Copy what's new" && !b.disabled),
    null,
    { timeout: 15000 }
  )
  grade(!(await buttonOff()), 'with a build report: the button is on')
  await btn.click()
  await page.waitForFunction(() => window.__clip.length === 1, null, { timeout: 15000 })
  const text = await page.evaluate(() => window.__clip[0])

  grade(text.startsWith(HEADER_START), 'copied text starts with the what\'s-new header')
  grade(text.includes(`This block is for brief v${v}.`), `header carries the version check for v${v}`)
  grade(text.includes("Title: E2E copy what's new"), 'carries the project title')
  grade(text.includes(`<current_brief version="${v}">`), `carries <current_brief version="${v}">`)
  grade(hasOpenTag(text, 'notes'), 'carries a <notes> block')
  const statusBlock = blockOf(text, 'build_status') ?? ''
  grade(statusBlock.includes(`<report id="${reportId}"`), 'carries a <build_status> block with the report')
  const stampJson = blockOf(text, 'prep_stamp')
  const prepStamp = stampJson ? JSON.parse(stampJson) : null
  grade(
    JSON.stringify(prepStamp) === JSON.stringify({ brief_version: v, note_ids: [], report_ids: [reportId] }),
    `stamp is { brief_version: ${v}, note_ids: [], report_ids: [the report] }`
  )
  grade(!text.includes('NEXT-CONVO PREP'), 'no instruction body (no "NEXT-CONVO PREP")')
  grade(!text.includes('"_payload_type"'), 'no payload example (no "_payload_type")')
  grade(!text.includes(BRIEF.problem), 'the brief text is not repeated')
  grade(text.length < 4000, `short: ${text.length} characters (the full prep is over 18,000)`)
  mkdirSync(shotDir, { recursive: true })
  await page.screenshot({ path: `${shotDir}/whats-new-on.png`, fullPage: true })

  // 4. What the press did on the page and on the project.
  const noticeShown = await page.getByText(NOTICE_REPORT).waitFor({ timeout: 15000 }).then(() => true, () => false)
  grade(noticeShown, `notice "${NOTICE_REPORT}"`)
  grade(
    await until(async () => !((await stampCopied.textContent()) ?? '').includes('never'), 10000),
    '"Prep copied" card no longer says never'
  )
  const projNow = await (await call('GET', `/api/projects?slug=${encodeURIComponent(slug)}`)).json()
  const copiedAt = Date.parse(projNow.prep_copied_at ?? '')
  grade(copiedAt > startedAt, `prep_copied_at is newer than the start (${projNow.prep_copied_at ?? 'unset'})`)

  // 5. Fold with that stamp. The brief moves to v2 while the last import still
  // says v: off with the brief-changed line. Then the import catches up.
  if (!prepStamp) throw new Error('no stamp in the copied text, so nothing to fold')
  const put = await call('PUT', '/api/briefs', { project_id: projectId, content: BRIEF, source: 'paste', prep_stamp: prepStamp })
  const putBody = await put.json().catch(() => ({}))
  grade(put.status() === 200, `PUT /api/briefs with the stamp -> ${put.status()}`)
  grade(JSON.stringify(putBody.folded_reports) === JSON.stringify([reportId]), 'the paste folded the report')
  const v2 = putBody.version
  grade(Number.isInteger(v2) && v2 > v, `the brief is now v${v2}`)

  await openBrief()
  grade(await offWithLine(BLOCKED_MOVED), `brief v${v2}, last import v${v}: button off, line says the brief changed`)
  const setPasted2 = await call('PATCH', '/api/projects', { project_id: projectId, payload_pasted_version: v2 })
  grade(setPasted2.status() === 200, `PATCH payload_pasted_version ${v2} -> ${setPasted2.status()}`)
  await openBrief()
  grade(await offWithLine(BLOCKED_NOTHING), 'after the import catches up: button off, line says nothing new')
  await page.screenshot({ path: `${shotDir}/whats-new-off.png`, fullPage: true })
} catch (e) {
  console.error(`FAIL: ${String(e.message).split('\n')[0]}`)
  failures++
} finally {
  if (projectId && auth) {
    if (keyLive) {
      const delKey = () => call('DELETE', `/api/build-status/key?project_id=${projectId}`)
      const rv = await delKey().catch(() => delKey()).catch((e) => ({ status: () => e.message }))
      console.log(`cleanup key DELETE -> ${rv.status()}`)
    }
    const del = await call('DELETE', `/api/projects?project_id=${projectId}`).catch((e) => ({ status: () => e.message }))
    console.log(`cleanup DELETE -> ${del.status()}`)
  }
  await browser.close()
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
