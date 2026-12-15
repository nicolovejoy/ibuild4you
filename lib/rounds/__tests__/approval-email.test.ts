import { describe, it, expect, vi, beforeEach } from 'vitest'

import {
  approvalEmailHtml,
  approvalLinkLabels,
  approvalMakerName,
  approvalPageText,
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
  shipped_added: [],
  shipped_removed: [],
  fields_replaced: [],
}

const WELCOME = 'Hi Danny,\n\n- one\n- two\n\nSee https://example.com/x.'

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
    preview_lines: ['Changes: 1 decision added.'],
    asked_for: {
      ...emptyAskedFor,
      new_decisions: ['Sounds: Soft pop'],
      risks_settled: ['Will it work on a phone?'],
    },
    curator_notes: { summary_for_builder: 'He wants a timer.', concerns: ['The timer is not scoped.'] },
    memory_updates: [{ file: 'voice', text: 'Short sentences.' }],
    memory_refused: [{ file: 'notes', reason: 'unknown_file' }],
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
    project: {
      title: 'Shapes game',
      slug: 'shapes-game',
      makerFirstName: 'Danny',
      language: null,
      sessionMode: null,
    },
    contestedTopics: [],
    ...over,
  }
}

// A draft whose patch changes nothing and whose curator had nothing to add.
function emptyDraft(): RoundDraft {
  return draft({
    payload: JSON.stringify({ welcome_message: WELCOME }),
    asked_for: emptyAskedFor,
    preview_lines: [],
    curator_notes: { summary_for_builder: '', concerns: [] },
    memory_updates: [],
    memory_refused: [],
    warnings: [],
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
  })

  it('opens with what Approve does', () => {
    expect(buildApprovalEmail(input()).text.startsWith(approval.firstLine('start', 3, 'Danny'))).toBe(
      true
    )
    const remind = buildApprovalEmail(
      input({ draft: draft({ next_step: { kind: 'remind', conversation_number: 2 } }) })
    )
    expect(remind.text.startsWith(approval.firstLine('remind', 2, 'Danny'))).toBe(true)
    expect(approval.firstLine('start', 3, 'Danny')).not.toBe(approval.firstLine('remind', 3, 'Danny'))
  })

  it('lists what is new from asked_for, not from the summary', () => {
    const { text } = buildApprovalEmail(input())
    expect(text).toContain('- Sounds: Soft pop')
    expect(text).toContain('- Will it work on a phone?')
    expect(text.indexOf('New decisions')).toBeGreaterThan(-1)
    expect(text.indexOf('New decisions')).toBeLessThan(text.indexOf("The curator's summary:"))

    const nothing = buildApprovalEmail(input({ draft: draft({ asked_for: emptyAskedFor }) })).text
    expect(nothing).toContain(approval.nothingChanges)
    expect(nothing).not.toContain('New decisions')
    // The summary appears once, and only under its own label.
    expect(nothing.indexOf('He wants a timer.')).toBeGreaterThan(
      nothing.indexOf("The curator's summary:")
    )
    expect(nothing.split('He wants a timer.')).toHaveLength(2)
  })

  it('a draft that only adds a risk does not say nothing changes', () => {
    const { text } = buildApprovalEmail(
      input({ draft: draft({ asked_for: { ...emptyAskedFor, new_risks: ['Is the font readable?'] } }) })
    )
    expect(text).not.toContain(approval.nothingChanges)
    expect(text).toContain(`${approval.askedLabels.new_risks}\n\n- Is the font readable?`)
    expect(approval.askedLabels.new_risks).toBe('New risks')
  })

  it('shows the risk lists before the settled risks and the replaced fields last', () => {
    const { text } = buildApprovalEmail(
      input({
        draft: draft({
          asked_for: {
            ...emptyAskedFor,
            new_risks: ['r1'],
            risks_reassigned: ['r2'],
            risks_dropped: ['r4'],
            risks_settled: ['r3'],
            shipped_added: ['s1'],
            fields_replaced: ['Constraints'],
          },
        }),
      })
    )
    const at = (key: keyof AskedFor) => text.indexOf(approval.askedLabels[key])
    expect(at('new_risks')).toBeGreaterThan(-1)
    expect(at('new_risks')).toBeLessThan(at('risks_reassigned'))
    expect(at('risks_reassigned')).toBeLessThan(at('risks_dropped'))
    expect(at('risks_dropped')).toBeLessThan(at('risks_settled'))
    expect(at('risks_settled')).toBeLessThan(at('shipped_added'))
    expect(at('shipped_added')).toBeLessThan(at('fields_replaced'))
  })

  it('the heading over the lists ends with a colon', () => {
    expect(buildApprovalEmail(input()).text).toContain('\n\nNew from Danny:\n\n')
  })

  it('a concern with a newline in it stays one list', () => {
    const { text, html } = buildApprovalEmail(
      input({
        draft: draft({
          curator_notes: {
            summary_for_builder: '',
            concerns: ['The timer is not scoped.\nNeither is the score.', 'Second concern.'],
          },
        }),
      })
    )
    expect(text).toContain('- The timer is not scoped.\n  Neither is the score.\n- Second concern.')
    const list = html.split('<ul').find((part) => part.includes('The timer is not scoped.')) ?? ''
    const inList = list.slice(0, list.indexOf('</ul>'))
    expect(inList).toContain('The timer is not scoped.<br>Neither is the score.')
    expect(inList).toContain('Second concern.')
  })

  it('carries the welcome word for word', () => {
    expect(buildApprovalEmail(input()).text).toContain(WELCOME)
  })

  it('names the language when it is not English', () => {
    const withLanguage = (language: string | null) =>
      buildApprovalEmail(input({ project: { ...input().project, language } })).text
    expect(withLanguage('fr')).toContain('(in French)')
    expect(withLanguage(null)).not.toContain('(in ')
    expect(withLanguage('en')).not.toContain('(in ')
  })

  it('has the paste-box line, the other changes and the warnings', () => {
    const { text } = buildApprovalEmail(input())
    expect(text).toContain('Changes: 1 decision added.')
    expect(text).toContain('converge')
    expect(text).toContain('- Ask about sounds')
    expect(text).toContain('- w1')
  })

  it('has the concerns, the memory names, the refusal and a contested lock', () => {
    const { text } = buildApprovalEmail(input({ contestedTopics: ['Colours'] }))
    expect(text).toContain('- The timer is not scoped.')
    expect(text).toContain(approval.memoryRewritten(['voice']))
    expect(text).toContain(`- notes (${approval.memoryRefusalReason.unknown_file})`)
    expect(text).toContain(approval.contested(['Colours']))
    expect(text).toContain('Colours')

    const none = buildApprovalEmail(input({ contestedTopics: [] })).text
    expect(none).not.toContain(approval.contested([]).slice(0, 20))
  })

  it('both links carry the draft id and the base URL', () => {
    const { text, html } = buildApprovalEmail(input())
    expect(text).toContain('https://ibuild4you.com/rounds/d1?approve=1')
    expect(text).toContain('https://ibuild4you.com/projects/shapes-game?tab=brief&draft=d1')
    expect(html).toContain('>Approve and send to Danny</a>')
    expect(html).toContain('>Open in the Brief tab to edit</a>')
    expect(html).toContain('href="https://ibuild4you.com/rounds/d1?approve=1"')

    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://preview.ibuild4you.com')
    const preview = buildApprovalEmail(input()).text
    expect(preview).toContain('https://preview.ibuild4you.com/rounds/d1?approve=1')
    expect(preview).toContain('https://preview.ibuild4you.com/projects/shapes-game?tab=brief&draft=d1')
    expect(preview).not.toContain('https://ibuild4you.com/')
  })

  it('leaves out the session mode when it does not change', () => {
    const line = approval.sessionMode('converge')
    const withMode = (sessionMode: string | null) =>
      buildApprovalEmail(
        input({
          project: {
            title: 'Shapes game',
            slug: 'shapes-game',
            makerFirstName: 'Danny',
            language: null,
            sessionMode,
          },
        })
      ).text
    expect(withMode('converge')).not.toContain(line)
    expect(withMode('discover')).toContain(line)
    expect(withMode(null)).toContain(line)
  })

  it('the HTML shows each link label once', () => {
    const { text, html } = buildApprovalEmail(input())
    for (const label of [approval.approveLabel('Danny'), approval.editLabel]) {
      expect(html.split(label).length - 1).toBe(1)
      // The text still has the label line above its URL.
      expect(text).toContain(approval.linkLine(label))
    }
  })

  it('the footer says what it was made from', () => {
    const footer = approval.footer(4, 2, 1, 0.0512, 'd1')
    expect(buildApprovalEmail(input()).text.endsWith(footer)).toBe(true)
    for (const part of ['v4', '2 notes', '1 build report', '$0.05', 'd1']) {
      expect(footer).toContain(part)
    }
    expect(footer).not.toContain('1 build reports')
    expect(approval.footer(4, 1, 2, 0.0512, 'd1')).toContain('1 note and 2 build reports')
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

  it('an empty patch still builds', () => {
    const { text } = buildApprovalEmail(input({ draft: emptyDraft() }))
    expect(text).toContain(approval.nothingChanges)
    expect(text).toContain(WELCOME)
    for (const label of [
      approval.curatorSummary,
      approval.pasteBoxLine,
      approval.otherChanges,
      approval.importWarnings,
      approval.concerns,
      approval.memoryRewritten([]),
      approval.memoryRefused,
      approval.contested([]).slice(0, 20),
    ]) {
      expect(text).not.toContain(label)
    }
  })

  it('builds for a draft with no asked_for and no curator notes', () => {
    const { text } = buildApprovalEmail(
      input({ draft: { ...emptyDraft(), asked_for: null, curator_notes: null } })
    )
    expect(text).toContain(approval.nothingChanges)
  })

  it('reads a stored draft with an asked_for list missing as an empty list', () => {
    // A draft stored before a list existed: only one of the twelve keys.
    const partial = { new_decisions: ['Sounds: Soft pop'] } as unknown as AskedFor
    const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: partial }) }))
    expect(text).toContain('- Sounds: Soft pop')
    expect(text).not.toContain(approval.askedLabels.risks_settled)

    const none = buildApprovalEmail(input({ draft: draft({ asked_for: {} as AskedFor }) })).text
    expect(none).toContain(approval.nothingChanges)
  })

  it('names a dropped risk and a dropped queued item, and says so before the lists', () => {
    const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, risks_dropped: ['Builder picks: a, b'], queued_dropped: ['Add a timer', 'Bigger letters'] } }) }))
    const line = 'Approving takes out of the brief: 1 open risk that no note settles, 2 queued items not found in shipped. Listed below; an item that was only reworded is listed too.'
    expect(text).toContain(line)
    expect(text.indexOf(line)).toBeLessThan(text.indexOf(approval.newFrom('Danny')))
    expect(text).toContain(`${approval.askedLabels.risks_dropped}\n\n- Builder picks: a, b`)
    expect(text).toContain(`${approval.askedLabels.queued_dropped}\n\n- Add a timer\n- Bigger letters`)
    expect(text).toContain('Queued items dropped (not found in shipped)\n\n- Add a timer')
    expect(text).toContain('Open risks dropped (no note settles them)\n\n- Builder picks: a, b')
  })

  it('has no such line when nothing is dropped, and names only the kind that is', () => {
    expect(buildApprovalEmail(input()).text).not.toContain('Approving takes out of the brief')
    const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, queued_dropped: ['Add a timer'] } }) }))
    expect(text).toContain('Approving takes out of the brief: 1 queued item not found in shipped. Listed below; an item that was only reworded is listed too.')
  })

  it('caps each dropped list at ten and says how many more', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `Queued ${i + 1}`)
    const { text } = buildApprovalEmail(input({ draft: draft({ asked_for: { ...emptyAskedFor, queued_dropped: twelve } }) }))
    expect(text).toContain('- Queued 10\n- and 2 more, listed on the Review page')
    expect(text).not.toContain('Queued 11')
    expect(text).toContain('12 queued items not found in shipped')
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

  it('labels the two links of a built email and nothing else', () => {
    const { text } = buildApprovalEmail(input())
    expect(approvalLinkLabels(text, 'd1', 'Danny')).toEqual({
      'https://ibuild4you.com/rounds/d1?approve=1': 'Approve and send to Danny',
      'https://ibuild4you.com/projects/shapes-game?tab=brief&draft=d1':
        'Open in the Brief tab to edit',
    })
  })
})

describe('approvalEmailHtml', () => {
  it('is what buildApprovalEmail returns as html', () => {
    const built = buildApprovalEmail(input())
    expect(approvalEmailHtml(built.text, 'd1', 'Danny')).toBe(built.html)
  })
})

describe('approvalPageText', () => {
  it('drops both links and keeps the rest', () => {
    const { text } = buildApprovalEmail(input())
    const page = approvalPageText(text, 'd1')
    expect(page).toContain(WELCOME)
    expect(page).toContain(approval.footer(4, 2, 1, 0.0512, 'd1'))
    expect(page).not.toContain('/rounds/d1?approve=1')
    expect(page).not.toContain('&draft=d1')
    expect(page).not.toContain(approval.editLabel)
    expect(page).not.toContain(approval.approveLabel('Danny'))
    // No gap is left where the links were.
    expect(page).not.toContain('\n\n\n')
  })

  it('with the drop counts, leaves out what the page box names and keeps the other lists', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `Queued ${i + 1}`)
    const { text } = buildApprovalEmail(
      input({
        draft: draft({
          asked_for: {
            ...emptyAskedFor,
            new_decisions: ['Sounds: Soft pop'],
            queued_dropped: twelve,
            risks_dropped: ['Is the font readable?'],
            risks_settled: ['Will it work on a phone?'],
          },
        }),
      })
    )
    expect(text).toContain(approval.dropsLine(1, 12))
    const page = approvalPageText(text, 'd1', { risks: 1, queued: 12 })
    expect(page).not.toContain(approval.dropsLine(1, 12))
    expect(page).not.toContain(approval.askedLabels.queued_dropped)
    expect(page).not.toContain(approval.askedLabels.risks_dropped)
    expect(page).not.toContain('Queued 1')
    expect(page).not.toContain(approval.dropsMore(2))
    expect(page).not.toContain('Is the font readable?')
    expect(page).toContain(`${approval.askedLabels.new_decisions}\n\n- Sounds: Soft pop`)
    expect(page).toContain(`${approval.askedLabels.risks_settled}\n\n- Will it work on a phone?`)
    expect(page).toContain(WELCOME)
    expect(page).not.toContain('\n\n\n')
    // Without the counts, or with none dropped, the text is whole.
    expect(approvalPageText(text, 'd1')).toContain(approval.dropsLine(1, 12))
    expect(approvalPageText(text, 'd1', { risks: 0, queued: 0 })).toContain('Queued 1')
  })
})

describe('buildApprovalEmail, a rewrite round', () => {
  // A pending rewrite draft: start conversation 2, title "Shapes".
  function rewriteInput(
    rewrite: Partial<NonNullable<RoundDraft['rewrite']>> = {},
    asked: Partial<AskedFor> = {}
  ): ApprovalEmailInput {
    const base = input()
    return {
      ...base,
      project: { ...base.project, title: 'Shapes' },
      draft: draft({
        payload: JSON.stringify({ welcome_message: WELCOME, brief: { problem: 'x' } }),
        asked_for: { ...emptyAskedFor, ...asked },
        next_step: { kind: 'start', conversation_number: 2 },
        rewrite: {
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
          ...rewrite,
        },
      }),
    }
  }

  it('says so in the subject and first line', () => {
    const { subject, text } = buildApprovalEmail(rewriteInput())
    expect(subject).toBe('Round ready, brief rewritten: Shapes, conversation 2 for Danny')
    expect(
      text.startsWith(
        'Approve replaces the whole brief with a shorter rewrite, starts conversation 2 and emails Danny the invitation.'
      )
    ).toBe(true)
  })

  it('gives the sizes, the counts and the heading, in that order, before the lists', () => {
    const { text } = buildApprovalEmail(rewriteInput({}, { new_decisions: ['Sounds: Soft pop'] }))
    const size = text.indexOf('rewrote all of it: 20,412 characters before, 14,870 after.')
    const counts = text.indexOf(
      'Entries before and after: decisions 3 to 2, features 30 to 22, open risks 1 to 1, queued items 4 to 4, shipped items 9 to 5.'
    )
    const heading = text.indexOf(
      'What the rewrite changes (a reworded entry shows as one dropped and one new):'
    )
    const list = text.indexOf('New decisions')
    expect(size).toBeGreaterThan(0)
    expect(counts).toBeGreaterThan(size)
    expect(heading).toBeGreaterThan(counts)
    expect(list).toBeGreaterThan(heading)
    expect(text).not.toContain('New from Danny:')
  })

  it('names the locks put back, and leaves the line out when there are none', () => {
    expect(buildApprovalEmail(rewriteInput()).text).toContain(
      'Locked decisions the rewrite left out or reworded, kept as they were: Payment'
    )
    expect(buildApprovalEmail(rewriteInput({ locks_restored: [] })).text).not.toContain(
      'kept as they were'
    )
  })

  it('lists shipped items removed', () => {
    const { text } = buildApprovalEmail(
      rewriteInput({}, { shipped_removed: ['2026-10-01: Old splash screen'] })
    )
    expect(text).toContain('Shipped items removed\n\n- 2026-10-01: Old splash screen')
  })

  it('a draft with no rewrite field reads as a patch round', () => {
    const patch = input()
    delete (patch.draft as { rewrite?: unknown }).rewrite
    delete (patch.draft.asked_for as { shipped_removed?: unknown }).shipped_removed
    const { subject, text } = buildApprovalEmail(patch)
    expect(subject.startsWith('Round ready: ')).toBe(true)
    expect(text).toContain('New from Danny:')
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
