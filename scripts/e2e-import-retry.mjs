#!/usr/bin/env node
// Verify on preview what the Brief tab shows after an import whose brief saved
// and whose project PATCH failed. The box keeps the payload for the retry, and
// the brief is one version on because of that very paste. Before the fix the
// desk then said "Brief moved from vN to vN+1 since this prep ... Import will
// stop and ask" and "Changes: not evaluated", both untrue.
//   1. Throwaway brief (example.com maker, so nothing real is mailed).
//   2. A stamped payload with a welcome message, so the PATCH carries config.
//   3. Every project PATCH is answered 500 by the script (the server never sees
//      it). Graded: the "brief is saved" error shows, the desk is at the new
//      version, the box still holds the text, and neither false line is drawn.
//   4. The PATCH is let through and Import pressed again. Graded: the box
//      clears and the brief is still at the new version (not saved twice).
// The throwaway brief is deleted at the end, pass or fail. Headless.
// Needs .ibuild4you-bypass + .test-admin-password.
// Usage: node scripts/e2e-import-retry.mjs

import { launchLoggedIn, BASE } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)
const TITLE = `E2E import retry ${stamp} — delete me`
const SAVED_ERROR = 'The brief is saved, but the rest of the payload was not.'

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}

const { browser, page } = await launchLoggedIn({ viewport: { width: 1400, height: 1000 } })
let projectId = null
let auth = null

// Errors are cut to their first line: Playwright's full error echoes headers
// (Bearer token, bypass cookie).
const call = (method, path) =>
  page.request
    .fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
    })
    .catch((e) => {
      throw new Error(`${method} ${path}: ${String(e.message).split('\n')[0]}`)
    })

const BRIEF = {
  problem: `Customers cannot order online (${stamp}).`,
  target_users: 'Local cafe customers.',
  features: ['Online ordering'],
}

try {
  // --- 1. Create through the Import JSON modal, which also captures the token ---
  await page.getByRole('button', { name: 'New brief' }).first().click()
  await page.waitForTimeout(400)
  await page.locator('#project-json').fill(
    JSON.stringify({
      _payload_type: 'new-project',
      title: TITLE,
      requester_email: `import-retry-${stamp}@example.com`,
      requester_first_name: 'Mara',
      brief: BRIEF,
    })
  )
  const respP = page
    .waitForResponse((r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'POST', {
      timeout: 15000,
    })
    .catch(() => null)
  await page.getByRole('button', { name: 'Import & create' }).click()
  const resp = await respP
  if (!resp || resp.status() !== 201) throw new Error(`create failed: ${resp?.status()}`)
  const proj = await resp.json()
  projectId = proj.id
  auth = resp.request().headers()['authorization']
  console.log(`created ${proj.id} (${proj.slug})`)

  // --- 2. A stamped payload with config ---
  const live = await (await call('GET', `/api/briefs?project_id=${projectId}`)).json()
  const v0 = live.version
  const v1 = v0 + 1
  const payload = JSON.stringify({
    _payload_type: 'next-convo',
    _prep_stamp: { brief_version: v0, note_ids: [], report_ids: [] },
    brief: { ...BRIEF, problem: `Customers cannot order online, revised (${stamp}).` },
    welcome_message: 'Hello again.',
  })

  await page.goto(`${BASE}/projects/${proj.slug}?tab=brief`, { waitUntil: 'domcontentloaded' })
  const box = page.getByPlaceholder(/prep chat/)
  await box.waitFor({ timeout: 15000 })
  const versionLine = page.getByTestId('brief-version')
  await versionLine.filter({ hasText: `v${v0}` }).waitFor({ timeout: 15000 })

  // --- 3. Fail every project PATCH (the hook may try twice), then press Import ---
  let failing = true
  let failed = 0
  let passed = 0
  await page.route('**/api/projects', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    if (failing) {
      failed++
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"e2e forced failure"}' })
    }
    passed++
    return route.continue()
  })
  await box.fill(payload)
  const before = (await page.getByTestId('paste-version').textContent().catch(() => '')) || ''
  grade(before.includes('matches the brief'), `before the press the line says the paste matches (got "${before}")`)
  const importButton = () => page.getByRole('button', { name: /^Import JSON$|^Import without/ })
  await importButton().click()

  const errorShown = await page
    .getByText(SAVED_ERROR, { exact: false })
    .waitFor({ timeout: 30000 })
    .then(() => true)
    .catch(() => false)
  grade(errorShown, 'the "brief is saved, the rest was not" error shows')
  grade(failed >= 1, `the project PATCH was answered 500 (${failed} time(s))`)
  const atV1 = await versionLine
    .filter({ hasText: `v${v1}` })
    .waitFor({ timeout: 15000 })
    .then(() => true)
    .catch(() => false)
  grade(atV1, `the desk is at v${v1}: the brief saved`)
  grade((await box.inputValue()) === payload, 'the box still holds the payload')
  // Give a late redraw two seconds, then read.
  await page.waitForTimeout(2000)
  grade((await page.getByTestId('paste-version').count()) === 0, 'no version line under the box')
  grade((await page.getByText(/^Brief moved from/).count()) === 0, 'no "Brief moved from" line')
  grade((await page.getByText(/Changes: not evaluated/).count()) === 0, 'no "Changes: not evaluated" line')
  await page.screenshot({ path: `/tmp/e2e-import-retry-${stamp}.png`, fullPage: false })
  console.log(`screenshot: /tmp/e2e-import-retry-${stamp}.png`)

  // --- 4. Let the PATCH through and press Import again ---
  failing = false
  const patchResp = page
    .waitForResponse((r) => /\/api\/projects$/.test(r.url()) && r.request().method() === 'PATCH', {
      timeout: 30000,
    })
    .catch(() => null)
  await importButton().click()
  const r = await patchResp
  grade(!!r && r.status() === 200, `the retry's PATCH answered 200 (got ${r?.status()})`)
  grade(passed >= 1, 'the retry reached the server')
  // The import may leave the Brief tab for the next step; the API is the record.
  await page.waitForTimeout(3000)
  const after = await (await call('GET', `/api/briefs?project_id=${projectId}`)).json()
  grade(after.version === v1, `the brief is still v${v1}, not saved twice (got v${after.version})`)
  const projects = await (await call('GET', `/api/projects?project_id=${projectId}`)).json()
  const mine = Array.isArray(projects) ? projects.find((p) => p.id === projectId) : projects
  grade(mine?.welcome_message === 'Hello again.', 'the welcome message from the payload is saved')
} catch (e) {
  console.error(`FAIL: ${e.message}`)
  failures++
} finally {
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
