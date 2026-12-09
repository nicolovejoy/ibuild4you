// Preview e2e — the conversation number strip on the builder Conversations tab.
// With many conversations the strip used to run off the right edge, oldest
// first, so the newest was out of sight. Seeds a brief with 33 conversations
// and checks the strip scrolls sideways, opens with the selected (newest)
// number in view, keeps a clicked number in view, and never widens the page.
//
// Run: node scripts/with-preview-env.mjs node scripts/e2e-conversation-strip.mjs
import { initFixtureDb, makeProject, addSession, cleanAll } from './fixtures/db.mjs'
import { launchLoggedIn, shotDir } from './lib/preview-login.mjs'

const SCENARIO = 'e2e-conversation-strip'
const COUNT = 33
const { db } = initFixtureDb({ requireWrite: true })

await cleanAll(db, { scenario: SCENARIO })
const projectId = await makeProject(
  db,
  { title: 'Strip Fixture', slug: `strip-fixture-${Date.now()}`, requester_email: 'test@ibuild4you.com' },
  SCENARIO
)
// Oldest first; the last one is the live conversation.
for (let i = 0; i < COUNT; i++) {
  await addSession(
    db,
    projectId,
    {
      status: i === COUNT - 1 ? 'active' : 'completed',
      created_at: new Date(Date.now() - (COUNT - i) * 3600000).toISOString(),
    },
    SCENARIO
  )
}
const slug = (await db.collection('projects').doc(projectId).get()).data().slug
console.log('seeded', { projectId, slug })

let pass = 0
let fail = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `✅ ${name}` : `❌ ${name} ${detail}`)
  ok ? pass++ : fail++
}

// What the strip looks like right now: does it overflow, and is the selected
// button (the navy one) wholly inside the part of the strip that shows?
const readStrip = (page) =>
  page.evaluate(() => {
    const strip = document.querySelector('[aria-label="Conversations"]')
    if (!strip) return null
    const selected = strip.querySelector('button.bg-brand-navy')
    const box = strip.getBoundingClientRect()
    const sel = selected?.getBoundingClientRect()
    return {
      buttons: strip.querySelectorAll('button').length,
      overflows: strip.scrollWidth > strip.clientWidth + 10,
      selectedNumber: selected?.textContent?.trim() || null,
      selectedInView: !!sel && sel.left >= box.left - 1 && sel.right <= box.right + 1,
      pageOverflows: document.documentElement.scrollWidth > window.innerWidth + 1,
    }
  })

for (const viewport of [
  { width: 1400, height: 1000 },
  { width: 390, height: 844 },
]) {
  const label = `${viewport.width}px`
  const { browser, page, BASE } = await launchLoggedIn({ viewport })
  await page.goto(`${BASE}/projects/${slug}?tab=conversations`, { waitUntil: 'domcontentloaded' })
  await page.locator('[aria-label="Conversations"]').waitFor({ timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(2000)

  const first = await readStrip(page)
  check(`${label} 1. strip present with ${COUNT} numbers`, first?.buttons === COUNT, JSON.stringify(first))
  check(`${label} 2. strip overflows and scrolls sideways`, !!first?.overflows)
  check(`${label} 3. opens on the newest conversation (${COUNT})`, first?.selectedNumber === String(COUNT), `got ${first?.selectedNumber}`)
  check(`${label} 4. the selected number is in view`, !!first?.selectedInView)
  check(`${label} 5. the page itself does not scroll sideways`, first?.pageOverflows === false)
  await page.screenshot({ path: `${shotDir}/conversation-strip-${viewport.width}.png` })

  // Scroll the strip back to its start and pick the oldest conversation.
  await page.evaluate(() => {
    document.querySelector('[aria-label="Conversations"]').scrollLeft = 0
  })
  await page.locator('[aria-label="Conversations"] button', { hasText: /^1$/ }).click()
  await page.waitForTimeout(1500)
  const afterClick = await readStrip(page)
  check(`${label} 6. clicking 1 selects it, in view`, afterClick?.selectedNumber === '1' && !!afterClick?.selectedInView, JSON.stringify(afterClick))

  await browser.close()
}

await cleanAll(db, { scenario: SCENARIO })
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
