#!/usr/bin/env node
// #281 verification: Loop feedback states (open / closed) in the admin inbox, on
// a real deploy. Preview's database still holds old stored values (new,
// acknowledged, done, wontfix, spam), so this sees the read-side mapping.
//
// Writes: creates ONE feedback item (body starts "e2e-281 test") through the
// public POST /api/feedback, flips its status, and leaves it closed and archived.
// No other item is changed. Headless Edge (falls back to Chromium), no video, no trace.
//
// Usage: node scripts/e2e-281-loop-states.mjs   (E2E_BASE overrides the target)
// Needs .ibuild4you-bypass and .test-admin-password beside scripts/ (gitignored).

import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { loginPage, BASE, readToken } from './lib/preview-login.mjs'

const SHOTS =
  process.env.E2E_SHOTS ||
  '/private/tmp/claude-501/-Users-nico-src-ibuild4you/ae0f4cfc-aa6a-4dac-8eda-b57500182226/scratchpad/e2e-281'
mkdirSync(SHOTS, { recursive: true })
const SLUG = process.env.E2E_APP || 'keytest'
const OLD_NAMES = ['New', 'Acknowledged', 'In progress', 'Done', 'Wontfix', 'Spam']

let failed = false
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}${detail ? ` (${detail})` : ''}`)
  if (!ok) failed = true
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })

// 0. Create the one test item.
const body = `e2e-281 test ${new Date().toISOString()} - safe to ignore`
const res = await fetch(`${BASE}/api/feedback`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-vercel-protection-bypass': readToken() },
  body: JSON.stringify({
    projectId: SLUG,
    type: 'other',
    body,
    submitterEmail: 'e2e-281@example.com',
    pageUrl: 'https://test-cafe.example.com/e2e-281',
    userAgent: 'e2e-281/1.0',
    viewport: '1200x900',
    website: '',
    _ts: Date.now() - 5_000,
  }),
})
const created = await res.json().catch(() => ({}))
if (res.status !== 201 || !created.id) {
  console.error(`FAIL: POST /api/feedback expected 201 with id, got ${res.status}`, created)
  process.exit(1)
}
const fbId = created.id
console.log(`created test item ${fbId}`)

let browser
try {
  browser = await chromium.launch({ channel: 'msedge' })
} catch {
  console.log('msedge unavailable, using bundled chromium')
  browser = await chromium.launch()
}
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } })
const page = await ctx.newPage()

const consoleErrors = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))

// 4xx/5xx responses by URL. The login page asks /api/users/me before sign-in and
// gets 401, and the browser logs that as a console error; that is expected.
const failedResponses = []
page.on('response', (r) => {
  if (r.status() >= 400) failedResponses.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`)
})

// Every GET /api/admin/feedback JSON body, for the status assertion.
const listBodies = []
page.on('response', async (r) => {
  const u = new URL(r.url())
  if (u.pathname === '/api/admin/feedback' && r.request().method() === 'GET') {
    try {
      listBodies.push({ query: u.search, status: r.status(), json: await r.json() })
    } catch {
      /* body not readable */
    }
  }
})

const statusFilter = () => page.getByLabel('Filter by status')
const badges = () => page.locator('span[title="Current saved status"]')
const waitList = (needle) =>
  page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/api/admin/feedback' &&
      r.request().method() === 'GET' &&
      (needle === '' ? !r.url().includes('status=') : r.url().includes(needle))
  )
const optionTexts = (loc) => loc.locator('option').allTextContents()
const settle = async () => {
  await page.getByText('Loading...').waitFor({ state: 'detached', timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(500)
}
const badgeTexts = async () => (await badges().allTextContents()).map((t) => t.trim())
const onlyStatuses = (json) => json.every((f) => f.status === 'open' || f.status === 'closed')

try {
  await loginPage(page, { path: '/admin/feedback' })
  if (!page.url().includes('/admin/feedback')) {
    await page.goto(`${BASE}/admin/feedback`, { waitUntil: 'domcontentloaded' })
  }
  await statusFilter().waitFor({ state: 'visible', timeout: 30000 })
  await settle()

  // 1. Page loads; filter offers all, Open, Closed; no old state name.
  const filterOpts = (await optionTexts(statusFilter())).map((t) => t.trim())
  check('1a filter offers exactly all / Open / Closed', JSON.stringify(filterOpts) === JSON.stringify(['all', 'Open', 'Closed']), filterOpts.join(' | '))
  const pageError = await page.getByText('Failed to load feedback').count()
  check('1b no load error on the page', pageError === 0)
  const initialBadges = await badgeTexts()
  const oldBadges = initialBadges.filter((t) => OLD_NAMES.includes(t))
  check('1c no old state name as a badge', oldBadges.length === 0, `${initialBadges.length} badges: ${[...new Set(initialBadges)].join(', ')}`)
  const allSelectOpts = await page.locator('select option').allTextContents()
  const oldOpts = allSelectOpts.map((t) => t.trim()).filter((t) => OLD_NAMES.includes(t))
  check('1d no old state name in any select option', oldOpts.length === 0)
  const countText = (await page.getByText(/^\d+ items?$/).first().textContent().catch(() => '')) || ''
  console.log(`default list: ${countText}`)
  await shot(page, '1-initial')

  // 2. Filter Open, then Closed.
  const counts = {}
  for (const [value, label] of [['open', 'Open'], ['closed', 'Closed']]) {
    const wait = waitList(`status=${value}`)
    await statusFilter().selectOption({ label })
    const r = await wait
    await settle()
    const texts = await badgeTexts()
    const apiJson = (await r.json().catch(() => [])) ?? []
    counts[value] = texts.length
    check(`2 filter ${label}: response ${r.status()} ok`, r.status() === 200)
    check(`2 filter ${label}: every badge reads ${label}`, texts.every((t) => t === label), `${texts.length} rows`)
    check(`2 filter ${label}: API statuses all ${value}`, apiJson.every((f) => f.status === value), `${apiJson.length} rows`)
    await shot(page, `2-filter-${value}`)
  }
  console.log(`counts: open=${counts.open} closed=${counts.closed}`)
  check('2 closed filter returns rows', counts.closed > 0)
  check('2 open filter returns rows', counts.open > 0)

  // Back to all, then 3. show archived.
  let w = waitList('')
  await statusFilter().selectOption({ label: 'all' })
  await w
  await settle()
  w = waitList('include_archived=1')
  await page.getByLabel('Show archived').check()
  const ar = await w
  await settle()
  const archJson = (await ar.json().catch(() => [])) ?? []
  const archBadges = await badgeTexts()
  check('3 show archived: loads ok', ar.status() === 200)
  check('3 show archived: API statuses only open/closed', onlyStatuses(archJson), `${archJson.length} rows`)
  check('3 show archived: badges only Open/Closed', archBadges.every((t) => t === 'Open' || t === 'Closed'), `${archBadges.length} badges`)
  console.log(`archived-included list: ${archBadges.length} rows, ${await page.getByText('Archived', { exact: true }).count()} archived badges`)
  await shot(page, '3-show-archived')
  w = waitList('')
  await page.getByLabel('Show archived').uncheck()
  await w
  await settle()

  // 4. The test item.
  const card = page.locator('div.rounded-lg', { hasText: body }).first()
  await card.waitFor({ state: 'visible', timeout: 15000 })
  const badge = card.locator('span[title="Current saved status"]')
  const sel = card.getByLabel('Status', { exact: true })
  check('4a test item appears as Open', (await badge.textContent()).trim() === 'Open')
  const itemOpts = (await optionTexts(sel)).map((t) => t.trim())
  check('4b per-item control offers exactly Open and Closed', JSON.stringify(itemOpts) === JSON.stringify(['Open', 'Closed']), itemOpts.join(' | '))
  await shot(page, '4a-test-item-open')

  const saveTo = async (label, value) => {
    await sel.selectOption({ label })
    const patch = page.waitForResponse(
      (r) => r.url().includes(`/api/admin/feedback/${fbId}`) && r.request().method() === 'PATCH'
    )
    await card.getByRole('button', { name: 'Save' }).click()
    const pr = await patch
    const j = await pr.json().catch(() => ({}))
    check(`4 set ${label}: PATCH 200 with status "${value}"`, pr.status() === 200 && j.status === value, `${pr.status()} ${j.status}`)
    await page.waitForTimeout(400)
    check(`4 set ${label}: badge reads ${label}`, (await badge.textContent()).trim() === label)
  }
  await saveTo('Closed', 'closed')
  await shot(page, '4b-test-item-closed')
  await saveTo('Open', 'open')
  await shot(page, '4c-test-item-reopened')
  await saveTo('Closed', 'closed')

  // Archive it (bulk bar), leaving it closed + archived.
  await card.getByLabel('Select', { exact: true }).check()
  const archPatch = page.waitForResponse(
    (r) => r.url().includes(`/api/admin/feedback/${fbId}`) && r.request().method() === 'PATCH'
  )
  await page.getByRole('button', { name: 'Archive selected' }).click()
  const apr = await archPatch
  check('4 archive: PATCH 200', apr.status() === 200, String(apr.status()))
  await settle()
  check('4 archived item gone from the default list', (await page.locator('div.rounded-lg', { hasText: body }).count()) === 0)
  await page.getByLabel('Show archived').check()
  await settle()
  const archivedCard = page.locator('div.rounded-lg', { hasText: body }).first()
  await archivedCard.waitFor({ state: 'visible', timeout: 15000 })
  const finalBadges = await archivedCard.locator('span').allTextContents()
  check('4 final: item shows Archived and Closed', finalBadges.some((t) => t.trim() === 'Archived') && finalBadges.some((t) => t.trim() === 'Closed'), finalBadges.map((t) => t.trim()).filter(Boolean).slice(0, 4).join(' | '))
  await shot(page, '4d-test-item-archived-closed')

  // 2b. Every GET list response seen during the run.
  const bad = listBodies.filter((b) => !onlyStatuses(b.json))
  check('2 network: every status in every /api/admin/feedback GET is open or closed', bad.length === 0, `${listBodies.length} responses, ${listBodies.reduce((n, b) => n + b.json.length, 0)} rows`)

  // 5. Console.
  const expected401 = (u) => u === '401 GET /api/users/me'
  const unexpected = failedResponses.filter((u) => !expected401(u))
  const otherConsole = consoleErrors.filter((e) => !/status of 401/.test(e))
  check('5 no console errors beyond the pre-login /api/users/me 401', otherConsole.length === 0 && unexpected.length === 0, `console errors: ${consoleErrors.length}, failed responses: ${failedResponses.join(', ') || 'none'}`)
  for (const e of consoleErrors) console.log(`  console error: ${e.slice(0, 300)}`)
} catch (e) {
  console.error('script error:', e)
  failed = true
  await shot(page, 'error').catch(() => {})
} finally {
  await browser.close()
  console.log(`test item ${fbId} (left closed and archived if the run completed)`)
  console.log(`screenshots: ${SHOTS}`)
}
process.exit(failed ? 1 : 0)
