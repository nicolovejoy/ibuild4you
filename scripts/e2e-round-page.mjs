#!/usr/bin/env node
// Preview check of the Review page (/rounds/<id>) against mocked drafts: the
// answer of GET /api/rounds/<id> is replaced in the browser, so nothing is
// written, no curator call is made and nothing is approved or dismissed.
//   1. A draft with curator reasons, opened on #removed-2: the short block
//      shows with the reasons heading, the linked item is in view, Approve and
//      Dismiss show once, every section starts closed, and a click opens one.
//      An open risk a folded note added that the brief leaves out shows under
//      its own heading in the same block.
//   2. The same draft opened on #concerns: that section is open, the others
//      are closed.
//   3. A draft stored before the short email (no removed_reasons, a long stored
//      email text): the block shows the first 12 words of the removed item and
//      the stored email text is nowhere on the page.
// Screenshots go to .playwright-mcp/round-page-*.png. Headless.
// Needs .ibuild4you-bypass + .test-admin-password.
// Usage: node scripts/e2e-round-page.mjs

import { launchLoggedIn, BASE, shotDir } from './lib/preview-login.mjs'

let failures = 0
const grade = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`)
  if (!ok) failures++
}

const LONG_RISK =
  'The fingering diagram might not match what the maker plays on the guitar at home every single day'
const NOTE_RISK = 'Who records the sounds for the ear training level?'
const OLD_EMAIL_MARK = 'OLD LONG EMAIL TEXT'

const newDraft = {
  id: 'mock-new',
  project_id: 'mock-project',
  state: 'pending',
  stamp: { brief_version: 78, note_ids: ['n1'], report_ids: ['r1'] },
  payload: JSON.stringify({
    welcome_message: 'Hi Pat.\n\nShould ear training include 7ths?',
    builder_directives: ['Ask about 7ths'],
  }),
  preview_lines: ['Changes: 1 decision revised · 2 risks added, 1 dropped · 1 queued item dropped'],
  asked_for: {
    revised_decisions: ['Tempo: was "a", now "b"'],
    new_risks: ['New one', 'New two'],
    risks_dropped: [LONG_RISK],
    queued_dropped: ['Add a metronome'],
    risks_settled: [],
    note_risks_missing: [NOTE_RISK],
  },
  removed_reasons: [
    { text: LONG_RISK, reason: 'Reworded as the <b>new</b> diagram risk.' },
    { text: 'Add a metronome', reason: 'Built on 12/15.' },
  ],
  contested_topics: [],
  curator_notes: {
    summary_for_builder: 'Pat wants 7ths in ear training.',
    concerns: ['The Notes game conflicts with 12/15.', 'Second concern.'],
  },
  memory_updates: [],
  memory_refused: [],
  next_step: { kind: 'start', conversation_number: 38 },
  cost_usd: 0.31,
  warnings: [],
  email: null,
}

const oldDraft = {
  ...newDraft,
  id: 'mock-old',
  asked_for: { queued_dropped: [], risks_settled: [LONG_RISK] },
  removed_reasons: undefined,
  contested_topics: undefined,
  email: {
    subject: 'Round ready: Mock, conversation 38 for Pat',
    text: `Approve imports this round. ${OLD_EMAIL_MARK}`,
    sent_at: null,
  },
}

const project = { slug: 'mock-slug', title: 'Mock brief', requester_first_name: 'Pat' }

const { browser, page } = await launchLoggedIn({ viewport: { width: 1200, height: 900 } })

try {
  for (const draft of [newDraft, oldDraft]) {
    await page.route(`**/api/rounds/${draft.id}`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ draft, project }) })
        : route.abort()
    )
  }

  // Every <details> on the page: its id and whether it is open.
  const sections = () =>
    page.evaluate(() => Array.from(document.querySelectorAll('details')).map((d) => ({ id: d.id, open: d.open })))
  const openTop = async (path) => {
    await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' })
    return page
      .getByTestId('round-top')
      .waitFor({ timeout: 30000 })
      .then(() => true)
      .catch(() => false)
  }

  // --- 1. A draft with reasons, opened on a removed item ---
  grade(await openTop('/rounds/mock-new#removed-2'), 'the page opens with the short block')
  const top = (await page.getByTestId('round-top').innerText()).replace(/\s+/g, ' ')
  grade(top.includes('Pat wants 7ths in ear training.'), 'the block has the summary')
  grade(top.includes('1 decision revised · 2 risks added, 1 removed · 1 queued item removed'), 'the counts line says removed')
  grade(top.includes("Removed from the brief (the curator's reason for each)"), 'the heading names the curator reasons')
  grade(top.includes('Reworded as the <b>new</b> diagram risk.'), 'a reason with markup shows as text')
  grade((await page.locator('[data-testid="round-top"] b').count()) === 0, 'no markup from a reason is rendered')
  grade(top.includes(`Open risk: ${LONG_RISK}`), 'the stored text is whole under its reason')
  grade(top.includes('Built on 12/15.') && top.includes('Queued item: Add a metronome'), 'the queued item has its reason')
  grade(top.includes('Open risks a note added, not in the brief'), 'the left-out note risks have their own heading')
  grade(top.includes(`Note risk: ${NOTE_RISK}`), 'the left-out note risk is named whole')
  grade(
    (await page.locator('[data-testid="round-top"] #missing').count()) === 1 &&
      (await page.locator('[data-testid="round-top"] #removed-3').count()) === 1,
    'the left-out note risk has its anchors (#missing, #removed-3)'
  )
  grade(top.includes('Concerns: 2. First: The Notes game conflicts with 12/15.'), 'the concerns line')
  grade(top.includes('Pat will be asked first: Should ear training include 7ths?'), 'the first question')
  await page.waitForTimeout(500)
  const inView = await page.locator('#removed-2').evaluate((el) => {
    const r = el.getBoundingClientRect()
    return r.top >= 0 && r.bottom <= window.innerHeight
  })
  grade(inView, 'the linked item #removed-2 is in view')
  grade((await page.getByRole('button', { name: 'Approve and send' }).count()) === 1, 'Approve shows once')
  grade((await page.getByRole('button', { name: 'Dismiss' }).count()) === 1, 'Dismiss shows once')
  grade(
    (await page.getByRole('link', { name: 'Open in the Brief tab to edit' }).getAttribute('href')) ===
      '/projects/mock-slug?tab=brief&draft=mock-new',
    'the Brief tab link is under the buttons'
  )
  let all = await sections()
  grade(all.length >= 5 && all.every((d) => !d.open), `every section starts closed (${all.map((d) => d.id).join(', ')})`)
  await page.locator('details#decisions > summary').click()
  all = await sections()
  grade(all.find((d) => d.id === 'decisions')?.open === true, 'a click opens the Decisions section')
  grade((await page.locator('details#decisions').innerText()).includes('Tempo: was "a", now "b"'), 'the section holds the decision')
  await page.screenshot({ path: `${shotDir}/round-page-new.png`, fullPage: true })

  // --- 2. The same draft, opened on a closed section ---
  // A fragment-only change does not reload, so leave the page first.
  await page.goto('about:blank')
  grade(await openTop('/rounds/mock-new#concerns'), 'the page opens on #concerns')
  await page.waitForTimeout(500)
  all = await sections()
  grade(all.find((d) => d.id === 'concerns')?.open === true, 'the #concerns link opened its section')
  grade(all.filter((d) => d.id !== 'concerns').every((d) => !d.open), 'the other sections stay closed')
  grade((await page.locator('details#concerns').innerText()).includes('Second concern.'), 'the section holds every concern')

  // --- 3. A draft stored before the short email ---
  await page.goto('about:blank')
  grade(await openTop('/rounds/mock-old'), 'an older draft opens with the short block')
  const oldTop = (await page.getByTestId('round-top').innerText()).replace(/\s+/g, ' ')
  grade(oldTop.includes('Removed from the brief') && !oldTop.includes("the curator's reason"), 'the plain heading, with no reasons')
  grade(
    oldTop.includes('The fingering diagram might not match what the maker plays on the…'),
    'the removed item shows its first 12 words'
  )
  grade(!oldTop.includes('Open risks a note added'), 'an older draft has no left-out note risk heading')
  const body = await page.locator('body').innerText()
  grade(!body.includes(OLD_EMAIL_MARK), 'the stored email text is not on the page')
  grade((await page.locator('details#risks').count()) === 0, 'the settled risks are not listed a second time')
  await page.screenshot({ path: `${shotDir}/round-page-old.png`, fullPage: true })
} catch (err) {
  // First line only: a Playwright error can echo request headers.
  console.log(`FAIL: the check threw: ${String(err?.message ?? err).split('\n')[0]}`)
  failures++
} finally {
  await browser.close()
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
