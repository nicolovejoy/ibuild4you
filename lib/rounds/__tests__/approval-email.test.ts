import { describe, it, expect, vi, beforeEach } from 'vitest'

import {
  approvalEmailHtml,
  approvalLinkLabels,
  approvalMakerName,
  buildApprovalEmail,
  type ApprovalEmailInput,
} from '../approval-email'
import { copy } from '@/lib/copy'
import type { AskedFor, RoundDraft } from '../types'

const approval = copy.rounds.approval

const emptyAskedFor: AskedFor = {
  new_decisions: [],
  revised_decisions: [],
  decisions_dropped: [],
  new_queued: [],
  queued_dropped: [],
  new_features: [],
  features_dropped: [],
  new_risks: [],
  risks_reassigned: [],
  risks_dropped: [],
  risks_settled: [],
  note_risks_missing: [],
  shipped_added: [],
  shipped_removed: [],
  fields_replaced: [],
}

const WELCOME = 'Hi Danny,\n\n- one\n- two\n\nShould the timer beep?'

// A pending draft: start conversation 3, one new decision and one risk settled.
function draft(over: Partial<RoundDraft> = {}): RoundDraft {
  return {
    project_id: 'p1',
    state: 'pending',
    created_at: '2026-12-03T10:00:00.000Z',
    trigger: 'cron',
    stamp: { brief_version: 4, note_ids: ['n1', 'n2'], report_ids: ['r1'] },
    basis: { payload_pasted_at: null, maker_answered_at: null },
    payload: JSON.stringify({
      welcome_message: WELCOME,
      session_mode: 'converge',
      builder_directives: ['Ask about sounds'],
    }),
    preview_lines: ['Changes: 1 decision added'],
    asked_for: {
      ...emptyAskedFor,
      new_decisions: ['Sounds: Soft pop'],
      risks_settled: ['Will it work on a phone?'],
    },
    curator_notes: { summary_for_builder: 'He wants a timer.', concerns: ['The timer is not scoped.'] },
    memory_updates: [{ file: 'voice', text: 'Short sentences.' }],
    memory_refused: [{ file: 'notes', reason: 'unknown_file' }],
    removed_reasons: [],
    next_step: { kind: 'start', conversation_number: 3 },
    email: null,
    model: 'm',
    usage: { input_tokens: 1, output_tokens: 1 },
    cost_usd: 0.0512,
    warnings: ['w1'],
    locks_touched: [],
    result: null,
    error: null,
    ...over,
  }
}

function input(over: Partial<ApprovalEmailInput> = {}): ApprovalEmailInput {
  return {
    draftId: 'd1',
    draft: draft(),
    project: { title: 'Shapes game', makerFirstName: 'Danny' },
    ...over,
  }
}

function rewriteOf(): NonNullable<RoundDraft['rewrite']> {
  return {
    size_before: 20412,
    size_after: 14870,
    counts: {
      decisions: { before: 3, after: 2 },
      features: { before: 30, after: 22 },
      open_risks: { before: 1, after: 1 },
      queued: { before: 4, after: 4 },
      shipped_items: { before: 9, after: 5 },
    },
    locks_restored: ['Payment'],
  }
}

const sentence = (i: number) => `Sentence ${i} has words in it for the test here.` // ten words
const wordCount = (text: string) =>
  text.split(/\s+/).filter((t) => !/^https?:\/\//.test(t) && /[\p{L}\p{N}]/u.test(t)).length

// A draft that removes one open risk and one queued item, the queued one with
// the curator's reason, and has two concerns.
function removingDraft(over: Partial<RoundDraft> = {}): RoundDraft {
  return draft({
    preview_lines: ['Changes: 1 decision added'],
    asked_for: {
      ...emptyAskedFor,
      risks_dropped: ['Will it work on a phone?'],
      queued_dropped: ['Add a timer'],
    },
    removed_reasons: [{ text: 'Add a timer', reason: 'Built on 12/15.' }],
    curator_notes: { summary_for_builder: 'He wants a timer.', concerns: ['First worry.', 'Second worry.'] },
    ...over,
  })
}

describe('buildApprovalEmail', () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
  })

  it('the subject names the title, the conversation and the maker', () => {
    expect(buildApprovalEmail(input()).subject).toBe(
      'Round ready: Shapes game, conversation 3 for Danny'
    )
    const rewrite = buildApprovalEmail(
      input({ draft: draft({ rewrite: rewriteOf() }) })
    )
    expect(rewrite.subject).toBe('Round ready, brief rewritten: Shapes game, conversation 3 for Danny')
  })

  it('has the summary, the counts, what is removed, the concerns, the question and two links, in that order', () => {
    const { text } = buildApprovalEmail(input({ draft: removingDraft() }))
    const order = [
      'He wants a timer.',
      '1 decision added',
      'Removed from the brief:',
      '- Will it work on a phone?',
      '- Add a timer: Built on 12/15.',
      'Concerns: 2. First:',
      'Danny will be asked first: Should the timer beep?',
      'Approve and send to Danny:',
      'See the whole round:',
    ]
    const at = order.map((part) => text.indexOf(part))
    for (const i of at) expect(i).toBeGreaterThan(-1)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('puts a link under each removed item, the concerns and the two buttons', () => {
    const { text } = buildApprovalEmail(input({ draft: removingDraft() }))
    expect(text).toContain('- Will it work on a phone?\n  https://ibuild4you.com/rounds/d1#removed-1')
    expect(text).toContain('- Add a timer: Built on 12/15.\n  https://ibuild4you.com/rounds/d1#removed-2')
    expect(text).toContain('First worry.\nhttps://ibuild4you.com/rounds/d1#concerns')
    expect(text).toContain('Approve and send to Danny:\nhttps://ibuild4you.com/rounds/d1?approve=1')
    expect(text).toContain('See the whole round:\nhttps://ibuild4you.com/rounds/d1')
    expect(text).toMatch(/^https:\/\/ibuild4you\.com\/rounds\/d1$/m)
    expect(text).not.toContain('&draft=')

    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://preview.ibuild4you.com')
    const preview = buildApprovalEmail(input({ draft: removingDraft() })).text
    expect(preview).toContain('https://preview.ibuild4you.com/rounds/d1#removed-1')
    expect(preview).toContain('https://preview.ibuild4you.com/rounds/d1?approve=1')
    expect(preview).not.toContain('https://ibuild4you.com/')
  })

  it('leaves out a section that has no content', () => {
    const blank = buildApprovalEmail(
      input({ draft: draft({ curator_notes: { summary_for_builder: '  ', concerns: [] } }) })
    ).text
    expect(blank).not.toContain('\n\n\n')
    expect(blank.startsWith('1 decision added')).toBe(true)

    const nothing = buildApprovalEmail(input()).text
    expect(nothing).not.toContain('Removed from the brief:')

    const noConcerns = buildApprovalEmail(
      input({ draft: draft({ curator_notes: { summary_for_builder: 'S.', concerns: [] } }) })
    ).text
    expect(noConcerns).not.toContain('Concern')

    const bye = buildApprovalEmail(
      input({ draft: draft({ payload: JSON.stringify({ welcome_message: 'Hi Danny,\n\nBye.' }) }) })
    ).text
    expect(bye).not.toContain('will be asked first')

    const remind = buildApprovalEmail(
      input({ draft: draft({ next_step: { kind: 'remind', conversation_number: 2 } }) })
    ).text
    expect(remind).not.toContain('will be asked first')

    const noCounts = buildApprovalEmail(input({ draft: draft({ preview_lines: [] }) })).text
    expect(noCounts).not.toContain('decision added')
  })

  it('does not carry the rest of the round', () => {
    const { text } = buildApprovalEmail(
      input({
        draft: removingDraft({
          asked_for: {
            ...emptyAskedFor,
            risks_dropped: ['Will it work on a phone?'],
            queued_dropped: ['Add a timer'],
            new_decisions: ['Sounds: Soft pop'],
          },
        }),
      })
    )
    for (const part of [
      '- one',
      'Ask about sounds',
      'voice',
      '$',
      'Draft d1',
      'New decisions',
      'Sounds: Soft pop',
      'A contested lock',
    ]) {
      expect(text).not.toContain(part)
    }
  })

  describe('caps', () => {
    it('shows five removed items and counts the rest', () => {
      const twelve = Array.from({ length: 12 }, (_, i) => `Risk ${i + 1}`)
      const { text } = buildApprovalEmail(
        input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: twelve } }) })
      )
      for (let n = 1; n <= 5; n++) expect(text).toContain(`#removed-${n}\n`)
      expect(text).toContain('- and 7 more\n  https://ibuild4you.com/rounds/d1#removed\n')
      expect(text).not.toContain('#removed-6')
    })

    it('lists a left-out note risk under its own heading, with a link to it', () => {
      const { text } = buildApprovalEmail(
        input({
          draft: draft({
            asked_for: { ...emptyAskedFor, risks_dropped: ['Old risk'], note_risks_missing: ['Rest of the colour question'] },
          }),
        })
      )
      expect(text).toContain(`${approval.removedHeading}\n\n- Old risk\n`)
      expect(text).toMatch(/Open risks a note added that the brief leaves out:\n\n- Rest of the colour question\n  \S+\/rounds\/\S+#removed-2/)
    })

    it('with only left-out note risks there is no "Removed from the brief:" heading', () => {
      const { text } = buildApprovalEmail(
        input({ draft: draft({ asked_for: { ...emptyAskedFor, note_risks_missing: ['Rest of the colour question'] } }) })
      )
      expect(text).not.toContain(approval.removedHeading)
      expect(text).toContain(approval.missingHeading)
    })

    it('a draft without note_risks_missing has no such heading', () => {
      const { text } = buildApprovalEmail(
        input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: ['Old risk'], note_risks_missing: undefined } as never }) })
      )
      expect(text).not.toContain(approval.missingHeading)
    })

    it('the cap counts both groups, and each group counts its own hidden lines', () => {
      const four = ['R1', 'R2', 'R3', 'R4']
      const { text } = buildApprovalEmail(
        input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: four, note_risks_missing: ['M1', 'M2', 'M3'] } }) })
      )
      expect(text).toContain('- M1\n')
      expect(text).not.toContain('- M2\n')
      expect(text).toMatch(/- and 2 more\n  \S+#missing/)
      expect(text).not.toMatch(/#removed(?=\s|$)/)
    })

    it('six taken out and two left out: the left-out heading still shows, with its count', () => {
      const six = ['R1', 'R2', 'R3', 'R4', 'R5', 'R6']
      const { text } = buildApprovalEmail(
        input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: six, note_risks_missing: ['M1', 'M2'] } }) })
      )
      expect(text).toMatch(/- and 1 more\n  \S+#removed(?=\s|$)/m)
      expect(text).toMatch(/Open risks a note added that the brief leaves out:\n\n- and 2 more\n  \S+#missing/)
    })

    it('cuts a removed item without a reason to twelve words', () => {
      const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i + 1}`).join(' ')
      const { text } = buildApprovalEmail(
        input({
          draft: draft({
            asked_for: { ...emptyAskedFor, risks_dropped: [words(12), words(20)] },
          }),
        })
      )
      expect(text).toContain(`- ${words(12)}\n`)
      expect(text).toContain(`- ${words(12)}…\n`)
      expect(text).not.toContain('w13')
    })

    it('cuts a long summary to whole sentences within ninety words', () => {
      const summary = Array.from({ length: 11 }, (_, i) => sentence(i + 1)).join(' ')
      const { text } = buildApprovalEmail(
        input({ draft: draft({ curator_notes: { summary_for_builder: summary, concerns: [] } }) })
      )
      expect(text).toContain(sentence(9))
      expect(text).not.toContain(sentence(10))
    })

    it('cuts a long first concern and a long question to twenty-five words', () => {
      const words = (prefix: string, n: number) =>
        Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`).join(' ')
      const { text } = buildApprovalEmail(
        input({
          draft: draft({
            curator_notes: { summary_for_builder: '', concerns: [words('c', 40)] },
            payload: JSON.stringify({ welcome_message: `Hi.\n\n${words('q', 39)} q40?` }),
          }),
        })
      )
      expect(text).toContain('c25…')
      expect(text).not.toContain('c26')
      expect(text).toContain('q25…')
      expect(text).not.toContain('q26')
    })

    it('the worst case is at most 240 words, and still names at least one removed item', () => {
      const summary = Array.from({ length: 15 }, (_, i) => sentence(i + 1)).join(' ')
      const twelve = Array.from({ length: 12 }, (_, i) => `Risk ${i + 1} ${'with many extra words in its stored text '.repeat(4)}`)
      const reasons = twelve.map((text) => ({ text, reason: 'Reworded into the new risk about the shapes that the maker drew on the paper sheet today.' }))
      const longCounts = 'Changes: 4 decisions revised, 2 added, 1 dropped · 7 risks added, 2 changed, 12 dropped · 3 features added, 1 dropped · 2 queued items added, 1 dropped · 4 shipped items added · Problem, Target users, Constraints, Additional context replaced'
      const question = `Would you ${'like to try the bigger letters and '.repeat(8)}tell me?`
      const { text } = buildApprovalEmail(input({ draft: draft({
        preview_lines: [longCounts],
        asked_for: { ...emptyAskedFor, risks_dropped: twelve },
        removed_reasons: reasons,
        curator_notes: { summary_for_builder: summary, concerns: Array.from({ length: 9 }, (_, i) => `Concern ${i + 1} ${'goes on and on '.repeat(10)}`) },
        payload: JSON.stringify({ welcome_message: `${'A long welcome line. '.repeat(60)}\n\n${question}` }),
      }) }))
      const words = text.split(/\s+/).filter((t) => !/^https?:\/\//.test(t) && /[\p{L}\p{N}]/u.test(t)).length
      expect(words).toBeLessThanOrEqual(240)
      expect(text).toContain('#removed-1')
      expect(text).toMatch(/- and \d+ more/)
    })

    it('the worst case with twelve long left-out note risks added is still at most 240 words', () => {
      const summary = Array.from({ length: 15 }, (_, i) => sentence(i + 1)).join(' ')
      const twelve = Array.from({ length: 12 }, (_, i) => `Risk ${i + 1} ${'with many extra words in its stored text '.repeat(4)}`)
      const reasons = twelve.map((text) => ({ text, reason: 'Reworded into the new risk about the shapes that the maker drew on the paper sheet today.' }))
      const missing = Array.from({ length: 12 }, (_, i) => `Note risk ${i + 1} ${Array.from({ length: 18 }, (_, j) => `m${j}`).join(' ')}`)
      const question = `Would you ${'like to try the bigger letters and '.repeat(8)}tell me?`
      const { text } = buildApprovalEmail(input({ draft: draft({
        preview_lines: ['Changes: 4 decisions revised, 2 added, 1 dropped · 7 risks added, 2 changed, 12 dropped'],
        asked_for: { ...emptyAskedFor, risks_dropped: twelve, note_risks_missing: missing },
        removed_reasons: reasons,
        curator_notes: { summary_for_builder: summary, concerns: Array.from({ length: 9 }, (_, i) => `Concern ${i + 1} ${'goes on and on '.repeat(10)}`) },
        payload: JSON.stringify({ welcome_message: `${'A long welcome line. '.repeat(60)}\n\n${question}` }),
      }) }))
      expect(wordCount(text)).toBeLessThanOrEqual(240)
      expect(text).toContain('#removed-1')
      // The guard cuts the list but the left-out group keeps its heading and its own "and N more" link.
      expect(text).toMatch(/leaves out:\n\n- and 12 more\n  \S+#missing/)
    })

    it('a normal round is not cut by the guard', () => {
      const { text } = buildApprovalEmail(input({ draft: removingDraft() }))
      expect(wordCount(text)).toBeLessThanOrEqual(240)
      expect(text).toContain('#removed-2')
      expect(text).not.toMatch(/and \d+ more/)
    })
  })

  describe('the HTML', () => {
    it('makes each removed item, the concerns and the buttons one link', () => {
      const { html } = buildApprovalEmail(input({ draft: removingDraft() }))
      expect(html).toContain('href="https://ibuild4you.com/rounds/d1#removed-2"')
      expect(html).toContain('>Add a timer: Built on 12/15.</a>')
      expect(html.split('Built on 12/15.').length - 1).toBe(1)
      expect(html).toContain('href="https://ibuild4you.com/rounds/d1#concerns"')
      expect(html).toContain('>Concerns: 2. First: First worry.</a>')
      for (const label of ['Approve and send to Danny', 'See the whole round']) {
        expect(html).toContain(`>${label}</a>`)
        expect(html.split(label).length - 1).toBe(1)
      }
    })

    it('shows a reason with markup as text', () => {
      const { html } = buildApprovalEmail(
        input({
          draft: removingDraft({
            removed_reasons: [{ text: 'Add a timer', reason: '<b>Built</b> on 12/15.' }],
          }),
        })
      )
      expect(html).toContain('&lt;b&gt;Built&lt;/b&gt;')
      expect(html).not.toContain('<b>')
    })

    it('is what approvalEmailHtml makes from the text', () => {
      const built = buildApprovalEmail(input({ draft: removingDraft() }))
      expect(approvalEmailHtml(built.text, 'd1', 'Danny')).toBe(built.html)
    })
  })

  it('a rewrite round gives its counts line and leaves the locks to the page', () => {
    const { text } = buildApprovalEmail(
      input({ draft: draft({ rewrite: rewriteOf() }) })
    )
    expect(text).toContain('Rewritten: 20,412 characters before, 14,870 after · decisions 3 to 2')
    expect(text).not.toContain('Payment')
  })

  it('a maker with no first name reads as the maker', () => {
    for (const makerFirstName of [null, '  ']) {
      const { subject, text, html } = buildApprovalEmail(
        input({ project: { ...input().project, makerFirstName } })
      )
      expect(subject.endsWith('for the maker')).toBe(true)
      expect(html).toContain('>Approve and send to the maker</a>')
      for (const part of [subject, text, html]) {
        expect(part).not.toContain('undefined')
        expect(part).not.toContain('null')
      }
    }
  })

  it('builds for a draft with no asked_for and no curator notes', () => {
    const { text } = buildApprovalEmail(
      input({ draft: draft({ asked_for: null, curator_notes: null }) })
    )
    expect(text).toContain('See the whole round:')
  })

  it('throws for a draft with no next step', () => {
    expect(() => buildApprovalEmail(input({ draft: draft({ next_step: null }) }))).toThrow()
  })

  it('throws for a payload that is not JSON', () => {
    expect(() => buildApprovalEmail(input({ draft: draft({ payload: '' }) }))).toThrow()
  })
})

describe('approvalLinkLabels', () => {
  beforeEach(() => {
    vi.unstubAllEnvs()
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
  })

  it('labels the approve and page links of a new email and nothing else', () => {
    const { text } = buildApprovalEmail(input({ draft: removingDraft() }))
    expect(approvalLinkLabels(text, 'd1', 'Danny')).toEqual({
      'https://ibuild4you.com/rounds/d1?approve=1': 'Approve and send to Danny',
      'https://ibuild4you.com/rounds/d1': 'See the whole round',
    })
  })

  it('still labels the edit link of an old stored text', () => {
    const old =
      'T\n\nApprove and send to Danny:\nhttps://ibuild4you.com/rounds/d1?approve=1\n\nOpen in the Brief tab to edit:\nhttps://ibuild4you.com/projects/s?tab=brief&draft=d1'
    expect(approvalLinkLabels(old, 'd1', 'Danny')).toEqual({
      'https://ibuild4you.com/rounds/d1?approve=1': 'Approve and send to Danny',
      'https://ibuild4you.com/projects/s?tab=brief&draft=d1': 'Open in the Brief tab to edit',
    })
    expect(approvalEmailHtml(old, 'd1', 'Danny')).toContain('>Open in the Brief tab to edit</a>')
  })
})

describe('approvalMakerName', () => {
  it('is the trimmed first name, or the fallback words', () => {
    expect(approvalMakerName(' Danny ')).toBe('Danny')
    for (const none of [null, undefined, '', '  ']) {
      expect(approvalMakerName(none)).toBe(approval.makerFallback)
    }
  })
})
