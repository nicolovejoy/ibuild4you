import { describe, it, expect } from 'vitest'
import {
  buildWhatsNewPrompt,
  buildNextConvoUserContent,
  whatsNewHeader,
} from '../next-convo-prompt'
import { BRIEF_CHAR_BUDGET, briefSizeChars } from '../brief-size'
import { BRIEF_CURATION_GUIDE } from '../curation-guide'
import type { BriefContent, BriefNote, BuildReport } from '@/lib/types'

// "Copy what's new": the short block for a comms conversation that already
// holds the full prep. Its notes, build status and stamp blocks must be the
// full prep's, byte for byte.

const brief: BriefContent = {
  problem: 'Customers cannot order online',
  target_users: 'Local cafe regulars',
  features: ['Online ordering'],
  constraints: 'Must work on mobile',
  additional_context: '',
  decisions: [{ topic: 'Payments', decision: 'Stripe only', locked: true }],
  open_risks: ['No plan yet for first 10 users'],
}

const note: BriefNote = {
  id: 'noteGift1',
  session_id: 'sess4',
  created_at: '2026-10-28T18:00:00.000Z',
  folded_at: null,
  text: 'Maker wants to sell gift cards online.',
  decisions: [{ topic: 'Gift cards', decision: 'Sell gift cards online' }],
  risks_added: [{ text: 'Gift-card fraud path undefined', owner: 'builder' }],
  risks_resolved: [],
  lock_reversals: [],
}

const report: BuildReport = {
  id: 'rep9',
  repo: 'nicolovejoy/cafe',
  brief_version_checked: 2,
  posted_at: '2026-11-15T19:05:00Z',
  folded_at: null,
  body_hash: 'h',
  live: [{ what: 'Calendar', checked: 'opened it' }],
  merged: [],
  proposed: [],
  questions: ['Weekly or monthly?'],
}

const input = {
  currentBrief: brief,
  notes: [note],
  stamp: { brief_version: 3, note_ids: ['noteGift1'], report_ids: ['rep9'] },
  reports: [report],
  latestReportAt: '2026-11-15T19:05:00Z',
  projectTitle: "Sam's Cafe",
}

// Where a block's "<tag" opens. A block opens at the start of a line; the
// header mentions <prep_stamp> in the middle of a line, which must not match.
const startOf = (text: string, tag: string) => {
  const m = new RegExp(`(^|\\n)<${tag}`).exec(text)
  return m ? m.index + m[1].length : -1
}

// From "<tag" through "</tag>".
const block = (text: string, tag: string) => {
  const start = startOf(text, tag)
  const end = text.indexOf(`</${tag}>`)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return text.slice(start, end + `</${tag}>`.length)
}

describe('buildWhatsNewPrompt', () => {
  it('opens with the header, which says it is only what is new, for a conversation with the full prep', () => {
    const text = buildWhatsNewPrompt(input)
    expect(text.startsWith(`${whatsNewHeader(3)}\n\n<project>`)).toBe(true)
    expect(text.startsWith("WHAT'S NEW SINCE THE LAST IMPORT")).toBe(true)
    expect(whatsNewHeader(3)).toContain('already has the full next-convo prep')
  })

  // The guard the button cannot give: an app-drafted round approved by one tap
  // moves the brief without this conversation. The agent checks the version
  // from what it holds and stops.
  it('tells the agent the version, how to check it from what it holds, and to stop and ask when it does not match', () => {
    const header = whatsNewHeader(7)
    expect(header).toContain('This block is for brief v7.')
    expect(header).toContain(
      'take the "brief_version" in the last <prep_stamp> you saw in this conversation'
    )
    expect(header).toContain(
      'add one only if the payload you gave me after that prep carried a "brief" or a "brief_patch" that changed something (one, however many drafts; an empty patch adds nothing)'
    )
    expect(header).toContain('If the result is not 7')
    expect(header).toContain('do not write a payload')
    expect(header).toContain('ask me for the full prep')
    // The version in the text is the stamp's, wherever it is used.
    expect(
      buildWhatsNewPrompt({ ...input, stamp: { ...input.stamp, brief_version: 12 } })
    ).toContain('This block is for brief v12.')
  })

  it('carries the title, the version, the size against the budget and the mode line', () => {
    const text = buildWhatsNewPrompt(input)
    expect(block(text, 'project')).toBe(`<project>\nTitle: Sam's Cafe\n</project>`)
    const size = briefSizeChars(brief).toLocaleString('en-US')
    expect(block(text, 'current_brief')).toBe(
      `<current_brief version="3">\n` +
        `Current size: ${size} characters (budget ${BRIEF_CHAR_BUDGET.toLocaleString('en-US')}).\n` +
        `Under budget: send "brief_patch".\n` +
        `The brief text is not repeated here.\n` +
        `</current_brief>`
    )
  })

  it("has the full prep's notes, build status and stamp blocks, byte for byte", () => {
    const text = buildWhatsNewPrompt(input)
    const full = buildNextConvoUserContent({ ...input, sessionCount: 4, language: 'en' })
    for (const tag of ['notes', 'build_status', 'prep_stamp']) {
      expect(block(text, tag)).toBe(block(full, tag))
    }
    expect(block(text, 'notes')).toContain('<note id="noteGift1"')
    expect(block(text, 'build_status')).toContain('<report id="rep9"')
    expect(block(text, 'prep_stamp')).toBe(
      '<prep_stamp>\n{"brief_version":3,"note_ids":["noteGift1"],"report_ids":["rep9"]}\n</prep_stamp>'
    )
  })

  it("puts the blocks in the prep's order and ends with the stamp", () => {
    const text = buildWhatsNewPrompt(input)
    const at = ['project', 'current_brief', 'notes', 'build_status', 'prep_stamp'].map((t) =>
      startOf(text, t)
    )
    expect(at.every((i, k) => i > -1 && (k === 0 || i > at[k - 1]))).toBe(true)
    expect(text.endsWith('</prep_stamp>')).toBe(true)
  })

  it('leaves out the instruction body, the curation guide, the brief JSON and the session and language lines', () => {
    const text = buildWhatsNewPrompt(input)
    expect(text).not.toContain('NEXT-CONVO PREP')
    expect(text).not.toContain('"_payload_type"')
    expect(text).not.toContain(BRIEF_CURATION_GUIDE.slice(0, 80))
    expect(text).not.toContain('Customers cannot order online')
    expect(text).not.toContain('Sessions so far')
    expect(text).not.toContain("Maker's language")
  })

  it('renders the none line when there are no reports, as the prep does', () => {
    const text = buildWhatsNewPrompt({ ...input, reports: undefined, latestReportAt: undefined })
    expect(block(text, 'build_status')).toBe(
      '<build_status>\nNo new build report since the brief was last curated.\n</build_status>'
    )
  })

  it("uses the prep's mode line for any size (the button decides when it can be pressed)", () => {
    const big = { ...brief, problem: 'x'.repeat(BRIEF_CHAR_BUDGET + 1) }
    expect(buildWhatsNewPrompt({ ...input, currentBrief: big })).toContain(
      'Over budget: this round, send the whole "brief", rewritten and trimmed to fit.'
    )
    expect(buildWhatsNewPrompt({ ...input, currentBrief: null })).toContain(
      'No brief yet: send the whole "brief".'
    )
  })
})
