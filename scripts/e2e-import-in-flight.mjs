#!/usr/bin/env node
// Verify on preview that the lines under the paste box (the version line, the
// "Changes: not evaluated" preview line and the follow-up line) are not drawn
// while an import runs. Before the fix, the import's brief save refetched the
// brief before the slow project PATCH answered, and a false amber line
// "Brief moved from vN to vN+1 since this prep" flashed until the box cleared.
//   1. Throwaway brief (example.com maker, so nothing real is mailed).
//   2. A stamped payload that ends the import on a warning (builder directives
//      in discover mode), so the import stays on the Brief tab.
//   3. The project PATCH is held for 4 seconds (other requests go through), and
//      a MutationObserver (and a poll) samples the text of the paste-version /
//      paste-not-evaluated lines, so a text change in place is seen.
//   4. Graded: the desk moved to the new version during the hold (so the check
//      cannot pass vacuously); no recorded text starts "Brief moved from" or
//      holds "Changes: not evaluated"; the warning and the stay line show after
//      the import, and still show 10 seconds later, after a window focus.
// The throwaway brief is deleted at the end, pass or fail. Headless.
// Needs .ibuild4you-bypass + .test-admin-password.
// Usage: node scripts/e2e-import-in-flight.mjs

import { launchLoggedIn, BASE } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)
const TITLE = `E2E import in flight ${stamp} — delete me`
const HOLD_MS = 4000
const STAY_LINE = 'Brief updated. Read the note above, then continue.'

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
      requester_email: `in-flight-${stamp}@example.com`,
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

  // --- 2. A stamped payload that ends on a warning ---
  const live = await (await call('GET', `/api/briefs?project_id=${projectId}`)).json()
  const v0 = live.version
  const v1 = v0 + 1
  const payload = JSON.stringify({
    _payload_type: 'next-convo',
    _prep_stamp: { brief_version: v0, note_ids: [], report_ids: [] },
    brief: { ...BRIEF, problem: `Customers cannot order online, revised (${stamp}).` },
    session_mode: 'discover',
    builder_directives: ['x'],
  })

  // Open the brief's page, Brief tab, and wait for the live version on the desk.
  await page.goto(`${BASE}/projects/${proj.slug}?tab=brief`, { waitUntil: 'domcontentloaded' })
  const box = page.getByPlaceholder(/prep chat/)
  await box.waitFor({ timeout: 15000 })
  const versionLine = page.getByTestId('brief-version')
  await versionLine.filter({ hasText: `v${v0}` }).waitFor({ timeout: 15000 })

  // --- 3. Hold the project PATCH; record the lines that appear ---
  let patchSeen = 0
  await page.route('**/api/projects', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    patchSeen++
    await new Promise((r) => setTimeout(r, HOLD_MS))
    await route.continue().catch(() => {})
  })
  // Sample, not track additions: the paste-version line is already on the page
  // once the box is filled, and when the brief moves React changes its text and
  // class in place. So each mutation batch (and the script's own polling during
  // the hold) reads the current text of both lines and keeps each new text.
  await page.evaluate(() => {
    window.__seen = []
    const sel = '[data-testid="paste-version"], [data-testid="paste-not-evaluated"]'
    window.__sample = () => {
      document.querySelectorAll(sel).forEach((n) => {
        const text = n.textContent || ''
        if (!window.__seen.includes(text)) window.__seen.push(text)
      })
    }
    new MutationObserver(() => window.__sample()).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    })
    window.__sample()
  })

  // --- 4. Press Import and watch the hold ---
  await box.fill(payload)
  const patchReq = page
    .waitForRequest((r) => /\/api\/projects$/.test(r.url()) && r.method() === 'PATCH', {
      timeout: 20000,
    })
    .catch(() => null)
  await page.getByRole('button', { name: /^Import JSON$|^Import without/ }).click()
  const req = await patchReq
  grade(!!req, 'the import sent a project PATCH (held)')

  // While the PATCH is held (about HOLD_MS), sample the two lines every 250 ms,
  // independent of the observer, and watch the desk move to the new version:
  // the brief save has landed and the brief refetched, the moment the false
  // line used to appear.
  let moved = false
  const holdEnds = Date.now() + HOLD_MS - 500
  while (Date.now() < holdEnds) {
    await page.evaluate(() => window.__sample())
    if (!moved) {
      moved = ((await versionLine.textContent().catch(() => '')) || '').includes(`v${v1}`)
    }
    await page.waitForTimeout(250)
  }
  grade(moved, `the desk moved to v${v1} while the PATCH was held`)

  // --- 5. The import ends on its warning and stays on the Brief tab ---
  const stayLine = page.getByText(STAY_LINE)
  const warning = page.getByText(/builder directives.*discover mode/i)
  const stayed = await stayLine
    .waitFor({ timeout: 30000 })
    .then(() => true)
    .catch(() => false)
  const seen = await page.evaluate(() => window.__seen)
  console.log(`recorded paste lines: ${JSON.stringify(seen)}`)
  grade(
    !seen.some((t) => t.startsWith('Brief moved from')),
    'no "Brief moved from" line was drawn during the import'
  )
  grade(
    !seen.some((t) => t.includes('Changes: not evaluated')),
    'no "Changes: not evaluated" line was drawn during the import'
  )
  grade(patchSeen === 1, `one held PATCH (saw ${patchSeen})`)
  grade(stayed && (await warning.count()) > 0, 'the warning shows after the import')
  grade(stayed, `"${STAY_LINE}" shows after the import`)

  // --- 6. Ten seconds later, after a focus refetch, still there ---
  await page.waitForTimeout(10000)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.waitForTimeout(2000)
  grade((await warning.count()) > 0, 'the warning still shows 10 seconds later, after a focus')
  grade((await stayLine.count()) > 0, 'the stay line still shows 10 seconds later, after a focus')
  const seenLater = await page.evaluate(() => window.__seen)
  grade(
    !seenLater.some(
      (t) => t.startsWith('Brief moved from') || t.includes('Changes: not evaluated')
    ),
    'still no false line recorded after the focus'
  )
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
