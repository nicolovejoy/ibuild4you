#!/usr/bin/env node
// Verify on preview that the Brief tab shows the import's warnings under the
// paste box before the press, and that the one press then runs through them:
//  1. No warnings (conversation 1 unanswered, stamped whole brief): the button
//     reads "Import & remind Mara" with no "anyway", and neither the size nor
//     the unstamped line shows. One press lands on Conversations with
//     "Payload loaded." and no repeated warning.
//  2. Unstamped paste: the unstamped line shows, the button reads "Import &
//     remind Mara anyway". One press runs through to Conversations, the import
//     does not stop on "Brief updated. Read the note above", and the hand-over
//     repeats "so no notes were folded".
//  3. Stamped brief_patch that takes the brief over the 20,000 curation budget,
//     after a synthetic maker reply: the size line shows, the button reads
//     "Import & start conversation 2 anyway". One press imports, starts
//     conversation 2, opens no Start window, and the hand-over repeats the
//     over-budget warning.
// A surprise (a warning the preview did not show) cannot be staged from the
// browser, so it is covered by lib/builder/__tests__/import-warnings.test.ts
// and the component tests, not here.
// Creates a brief via Import JSON, drives, deletes. Headless, Edge, screenshots
// only. Needs .ibuild4you-bypass + .test-admin-password (read by the library).
//   node scripts/e2e-import-warnings.mjs

import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { loginPage, BASE, shotDir } from './lib/preview-login.mjs'

const stamp = Math.floor(performance.now()).toString(36)

// Strings as in lib/copy.ts (brief.previewUnstamped, brief.pasteNotFromPrep,
// brief.previewSizeOver / briefOverSizeLimit, nextRound.importStarted,
// importStayHint) and the button labels (brief.importAnd*).
const UNSTAMPED_LINE =
  'This paste was not made from a prep, so no notes will fold. They stay visible to Sam and in the next prep.'
const FOLDED_WARNING = 'so no notes were folded'
const SIZE_LINE_START = 'After this paste the brief will be'
const OVER_BUDGET = 'over the 20,000 curation budget'
const STAY_HINT = 'Brief updated. Read the note above'
// Budget as in lib/agent/brief-size.ts (BRIEF_CHAR_BUDGET).
const BUDGET = 20000

// All brief text is invented filler. A block of "Filler sentence NNN." text
// gives the live brief a body (about 2,400 characters), so a patch of features
// can take the merged brief past the budget while its own JSON stays under it.
const filler = Array.from({ length: 100 }, (_, i) => `Filler sentence ${String(i).padStart(3, '0')}.`).join(' ')
const wholeBrief = (problem) => ({
  problem,
  target_users: 'Local cafe customers.',
  features: ['Online ordering'],
  additional_context: filler,
})

const payload = {
  _payload_type: 'new-project',
  title: `Import warnings e2e ${stamp}`,
  requester_email: `import-warnings-${stamp}@example.com`,
  requester_first_name: 'Mara',
  brief: wholeBrief('Customers cannot order online.'),
}

// The size the app checks (briefSizeChars): compact JSON without the four
// decision provenance fields.
const sizeOf = (content) => {
  const strip = (d) => {
    const rest = { ...d }
    for (const k of ['decided_in_session', 'decided_at', 'revised_in_session', 'revised_at']) delete rest[k]
    return rest
  }
  const c = Array.isArray(content.decisions) ? { ...content, decisions: content.decisions.map(strip) } : content
  return JSON.stringify(c).length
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
const getSessions = async () => (await call('GET', `/api/sessions?project_id=${brief.id}`)).json()
const getLiveBrief = async () => (await call('GET', `/api/briefs?project_id=${brief.id}`)).json()
const mainText = () => page.locator('main').innerText().then((t) => t.replace(/\s+/g, ' '))
const visible = (testId, ms = 15000) =>
  page.getByTestId(testId).first().waitFor({ timeout: ms }).then(() => true, () => false)

// Open the Brief tab, fill the paste box and wait for the named button. The
// button is the settled signal: the Brief tab paints from a cache first, so
// the lines under the box can be those of an older brief until it refetches.
const pasteAndWait = async (payloadFields, buttonName, { stamped }) => {
  const live = await getLiveBrief()
  const json = stamped
    ? { ...payloadFields, _prep_stamp: { brief_version: live?.version ?? 0, note_ids: [], report_ids: [] } }
    : payloadFields
  await page.goto(`${BASE}/projects/${brief.slug}?tab=brief`, { waitUntil: 'domcontentloaded', timeout: 45000 })
  await page.getByPlaceholder(/prep chat/).fill(JSON.stringify(json))
  const button = page.getByRole('button', { name: buttonName, exact: true })
  try {
    await button.waitFor({ timeout: 15000 })
  } catch {
    fail(`button "${buttonName}" never showed`)
    return null
  }
  ok(`button reads "${buttonName}"`)
  return button
}

// Press, wait for the hand-off to Conversations, let the page settle.
const press = async (button, shotName) => {
  await button.click()
  const landed = await page.waitForURL(/tab=conversations/, { timeout: 60000 }).then(() => true, () => false)
  check(landed, 'landed on Conversations', `no hand-off to Conversations: ${page.url()}`)
  await page.waitForTimeout(2500)
  await page.screenshot({ path: `${shotDir}/import-warnings-${shotName}.png` })
  return landed
}

const passedWarnings = () => page.getByTestId('import-passed-warning').allInnerTexts()

// A reminder ran when its line shows: "Reminder emailed to ..." on production,
// "Dev: would have emailed ..." on preview, where email is suppressed.
const checkReminderRan = async () => {
  const shown = await visible('import-dispatched')
  const line = shown ? (await page.getByTestId('import-dispatched').innerText()).trim() : ''
  check(
    /^(Reminder emailed to|Dev: would have emailed) /.test(line),
    'the reminder ran',
    `no reminder line on the hand-over: "${line}"`
  )
  check((await page.getByTestId('import-dispatch-failed').count()) === 0, 'the reminder did not fail', 'the reminder failed')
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

  // --- 1. No warnings: stamped whole brief, conversation 1 unanswered ---
  {
    const button = await pasteAndWait(
      { _payload_type: 'next-convo', brief: wholeBrief(`Quiet paste ${stamp}`), welcome_message: 'A new opening for round one.' },
      'Import & remind Mara',
      { stamped: true }
    )
    if (button) {
      // The lines settle a moment after the button: look again before grading absence.
      await page.waitForTimeout(1000)
      check((await page.getByTestId('paste-size').count()) === 0, 'no size line', 'a size line showed on a small brief')
      check((await page.getByTestId('paste-unstamped').count()) === 0, 'no unstamped line', 'an unstamped line showed on a stamped paste')
      check(
        (await page.getByRole('button', { name: /anyway/ }).count()) === 0,
        'no "anyway" button',
        'a button reads "anyway" with no warning'
      )
      if (await press(button, 'quiet')) {
        const text = await mainText()
        check(text.includes('Payload loaded.'), '"Payload loaded." shows', `"Payload loaded." missing: "${text.slice(0, 300)}"`)
        check((await passedWarnings()).length === 0, 'no repeated warning on the hand-over', 'the hand-over repeats a warning nobody showed')
        await checkReminderRan()
        check((await getSessions()).length === 1, 'still one conversation', 'the quiet press changed the conversation count')
      }
    }
  }

  // --- 2. Unstamped: the line shows before, the press runs through ---
  {
    const button = await pasteAndWait(
      { _payload_type: 'next-convo', brief: wholeBrief(`Unstamped paste ${stamp}`), welcome_message: 'A new opening for round one.' },
      'Import & remind Mara anyway',
      { stamped: false }
    )
    if (button) {
      const shown = await visible('paste-unstamped')
      const line = shown ? ((await page.getByTestId('paste-unstamped').innerText()).trim()) : ''
      check(line === UNSTAMPED_LINE, 'unstamped line reads as the copy says', `unstamped line: "${line}"`)
      if (await press(button, 'unstamped')) {
        const text = await mainText()
        check(!text.includes(STAY_HINT), 'the import did not stop on the stay hint', `the import stopped: "${STAY_HINT}" is on the page`)
        check(await visible('import-passed-warning'), 'the hand-over repeats a warning', 'no repeated warning on the hand-over')
        const warnings = await passedWarnings()
        check(
          warnings.some((w) => w.includes(FOLDED_WARNING)),
          `a repeated warning says "${FOLDED_WARNING}"`,
          `no repeated warning says "${FOLDED_WARNING}": ${JSON.stringify(warnings)}`
        )
        await checkReminderRan()
      }
    }
  }

  // --- 3. Over budget, stamped patch, after a maker reply: start ---
  {
    const active = (await getSessions()).find((s) => s.status === 'active')
    if (!active) throw new Error('no active session to reply into')
    const synth = await call('POST', '/api/admin/sessions', {
      project_id: brief.id,
      op: 'add_synthetic_message',
      session_id: active.id,
      role: 'user',
      content: 'Synthetic maker reply (e2e import warnings).',
    })
    if (synth.status() !== 200) throw new Error(`add_synthetic_message -> ${synth.status()}`)
    ok('synthetic maker reply added')

    // Features that take the merged brief a little past the budget, measured as
    // the app measures it, while the patch's own JSON stays under the budget.
    const live = await getLiveBrief()
    const merged = { ...live.content, features: [...(live.content.features ?? [])] }
    const features = []
    while (sizeOf(merged) <= BUDGET + 300) {
      const f = `Feature ${String(features.length + 1).padStart(3, '0')} filler text to pad the brief past its budget for this check`
      features.push(f)
      merged.features.push(f)
    }
    const patchPayload = { _payload_type: 'next-convo', brief_patch: { features } }
    const patchJsonLength = JSON.stringify({ ...patchPayload, _prep_stamp: { brief_version: live.version, note_ids: [], report_ids: [] } }).length
    console.log(`merged brief ${sizeOf(merged)} characters, patch JSON ${patchJsonLength} (budget ${BUDGET})`)
    if (!(sizeOf(merged) > BUDGET && patchJsonLength < BUDGET)) {
      throw new Error('the staged patch is not over budget as a brief and under budget as JSON')
    }

    const button = await pasteAndWait(patchPayload, 'Import & start conversation 2 anyway', { stamped: true })
    if (button) {
      const shown = await visible('paste-size')
      const line = shown ? ((await page.getByTestId('paste-size').innerText()).trim()) : ''
      check(
        line.startsWith(SIZE_LINE_START) && line.includes(OVER_BUDGET),
        'size line says the brief will be over the budget',
        `size line: "${line}"`
      )
      if (await press(button, 'over-budget')) {
        const text = await mainText()
        check(
          text.includes('Payload loaded. Conversation 2 started.'),
          '"Payload loaded. Conversation 2 started." shows',
          `started line missing: "${text.slice(0, 300)}"`
        )
        check((await page.getByRole('dialog').count()) === 0, 'no Start window', 'the Start window opened after a one-press start')
        check(await visible('import-passed-warning'), 'the hand-over repeats a warning', 'no repeated warning on the hand-over')
        const warnings = await passedWarnings()
        check(
          warnings.some((w) => w.includes(OVER_BUDGET)),
          `a repeated warning says "${OVER_BUDGET}"`,
          `no repeated warning says "${OVER_BUDGET}": ${JSON.stringify(warnings)}`
        )
        const sessions = await getSessions()
        const nowActive = sessions.filter((s) => s.status === 'active')
        check(
          sessions.length === 2 && nowActive.length === 1 && nowActive[0].id !== active.id,
          'two conversations, conversation 2 is the open one',
          `sessions: ${sessions.length}, active: ${nowActive.length}`
        )
      }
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

console.log(process.exitCode ? 'FAILED' : 'PASS: import warnings verified')
