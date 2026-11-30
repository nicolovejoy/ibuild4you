import { describe, it, expect } from 'vitest'
import {
  summarizePrototypeFeedback,
  renderPrototypeFeedbackBlock,
  ITEMS_BUDGET_CHARS,
} from '../prototype-feedback'

// #72 slice A — Loop feedback rows feed the agent system prompt so Sam grounds
// the conversation in the real prototype instead of confabulating. Since
// 2026-11-30 Sam is given every open report under a size limit, with its sender
// (docs/superpowers/specs/2026-11-30-sam-open-feedback-design.md).

const NOW = new Date('2026-06-18T12:00:00Z').getTime()

const row = (over: Record<string, unknown> = {}) => ({
  type: 'bug',
  body: 'Footer link 404s',
  page_url: 'https://app.example.com/about?ref=email',
  status: 'new',
  created_at: '2026-06-18T09:00:00Z',
  ...over,
})

describe('summarizePrototypeFeedback', () => {
  it('normalizes a row: type, body, path-only, age, created time, sender', () => {
    const { items } = summarizePrototypeFeedback([row()], NOW)
    expect(items).toEqual([
      {
        type: 'bug',
        body: 'Footer link 404s',
        path: '/about',
        ageLabel: 'today',
        createdAt: '2026-06-18T09:00:00Z',
        sender: null,
      },
    ])
  })

  it('drops rows with empty or missing body', () => {
    const { items } = summarizePrototypeFeedback(
      [row({ body: '   ' }), row({ body: undefined }), row({ body: 'real' })],
      NOW,
    )
    expect(items).toHaveLength(1)
    expect(items[0].body).toBe('real')
  })

  it('lists every open report, more than the old limit of 8, in input (newest-first) order', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row({ body: `note ${i}` }))
    const out = summarizePrototypeFeedback(rows, NOW)
    expect(out.items).toHaveLength(12)
    expect(out.items[0].body).toBe('note 0')
    expect(out.items[11].body).toBe('note 11')
    expect(out.notShownCount).toBe(0)
  })

  it('truncates long bodies at 500 characters with an ellipsis', () => {
    const { items } = summarizePrototypeFeedback([row({ body: 'x'.repeat(900) })], NOW)
    expect(items[0].body.length).toBe(500)
    expect(items[0].body.endsWith('…')).toBe(true)
    expect(summarizePrototypeFeedback([row({ body: 'y'.repeat(400) })], NOW).items[0].body).toBe('y'.repeat(400))
  })

  it('lists open reports only and counts the closed ones, old values included', () => {
    const out = summarizePrototypeFeedback(
      [
        row({ status: 'closed', body: 'c1' }),
        row({ status: 'done', body: 'c2' }),
        row({ status: 'wontfix', body: 'c3' }),
        row({ status: 'open', body: 'o1' }),
        row({ status: 'new', body: 'o2' }),
        row({ status: 'acknowledged', body: 'o3' }),
        row({ status: 'in_progress', body: 'o4' }),
        row({ status: undefined, body: 'o5' }),
      ],
      NOW,
    )
    expect(out.items.map((i) => i.body)).toEqual(['o1', 'o2', 'o3', 'o4', 'o5'])
    expect(out.closedCount).toBe(3)
  })

  it('a closed report never takes the place of an open one', () => {
    const rows = [
      ...Array.from({ length: 30 }, (_, i) => row({ status: 'closed', body: `closed ${i}` })),
      row({ body: 'the one open report', created_at: '2026-01-01T00:00:00Z' }),
    ]
    const out = summarizePrototypeFeedback(rows, NOW)
    expect(out.items.map((i) => i.body)).toEqual(['the one open report'])
    expect(out.closedCount).toBe(30)
  })

  it('keeps the listed lines under the size limit, leaves out the oldest and counts them', () => {
    // 40 reports of about 500 characters each cannot fit in the budget.
    const rows = Array.from({ length: 40 }, (_, i) => row({ body: `note ${i} ` + 'x'.repeat(600) }))
    const out = summarizePrototypeFeedback(rows, NOW)
    expect(out.items.length).toBeGreaterThan(5)
    expect(out.items.length).toBeLessThan(40)
    expect(out.items.length + out.notShownCount).toBe(40)
    // The newest are the ones kept.
    expect(out.items[0].body.startsWith('note 0 ')).toBe(true)
    const block = renderPrototypeFeedbackBlock(out)!
    const listed = block.split('\n').filter((l) => l.startsWith('- **'))
    expect(listed.join('\n').length).toBeLessThanOrEqual(ITEMS_BUDGET_CHARS)
  })

  it('always lists the newest open report, however long', () => {
    const out = summarizePrototypeFeedback([row({ body: 'x'.repeat(900) })], NOW)
    expect(out.items).toHaveLength(1)
  })

  it('labels age relative to now', () => {
    const ages = summarizePrototypeFeedback(
      [
        row({ created_at: '2026-06-18T01:00:00Z' }), // today
        row({ created_at: '2026-06-17T01:00:00Z' }), // yesterday
        row({ created_at: '2026-06-14T01:00:00Z' }), // 4 days ago
        row({ created_at: '2026-06-01T01:00:00Z' }), // weeks
      ],
      NOW,
    ).items.map((i) => i.ageLabel)
    expect(ages[0]).toBe('today')
    expect(ages[1]).toBe('yesterday')
    expect(ages[2]).toBe('4 days ago')
    expect(ages[3]).toMatch(/weeks ago/)
  })

  it('handles a relative-path page_url and an unparseable one', () => {
    const { items } = summarizePrototypeFeedback(
      [row({ page_url: '/checkout?x=1' }), row({ page_url: 'not a url' }), row({ page_url: undefined })],
      NOW,
    )
    expect(items[0].path).toBe('/checkout')
    expect(items[1].path).toBeNull()
    expect(items[2].path).toBeNull()
  })
})

describe('the sender', () => {
  const senderOf = (over: Record<string, unknown>) => summarizePrototypeFeedback([row(over)], NOW).items[0].sender

  it('verified by the host app’s signed identity', () => {
    expect(senderOf({ submitter_email: 'danny@example.com', submitter_email_verified: true })).toEqual({
      address: 'danny@example.com',
      verified: true,
    })
  })

  it('verified by a sign-in (submitter_uid)', () => {
    expect(senderOf({ submitter_email: 'danny@example.com', submitter_uid: 'u1' })).toEqual({
      address: 'danny@example.com',
      verified: true,
    })
  })

  it('a typed address is self-reported', () => {
    expect(senderOf({ submitter_email: 'someone@example.com' })).toEqual({
      address: 'someone@example.com',
      verified: false,
    })
    // A flag that is not exactly true does not verify.
    expect(senderOf({ submitter_email: 'someone@example.com', submitter_email_verified: 'true' })?.verified).toBe(false)
  })

  it('no address is no sender, even with a sign-in', () => {
    expect(senderOf({})).toBeNull()
    expect(senderOf({ submitter_email: '  ' })).toBeNull()
    expect(senderOf({ submitter_uid: 'u1' })).toBeNull()
  })
})

describe('the report id', () => {
  it('is kept on the summarized item', () => {
    const { items } = summarizePrototypeFeedback([row({ id: 'a' })], NOW)
    expect(items[0].id).toBe('a')
  })

  it('is never rendered into the block', () => {
    const block = renderPrototypeFeedbackBlock(summarizePrototypeFeedback([row({ id: 'a-secret-id' })], NOW))!
    expect(block).not.toContain('a-secret-id')
  })
})

describe('renderPrototypeFeedbackBlock', () => {
  const summary = (rows: Record<string, unknown>[]) => summarizePrototypeFeedback(rows, NOW)

  it('tells Sam that a decided report is closed after the conversation', () => {
    const block = renderPrototypeFeedbackBlock(summary([row()]))!
    expect(block).toContain(
      'When the maker decides what to do with a report (not worth doing, already fine, or to be fixed), it is closed after this conversation and not shown again. If their answer is unclear, ask what they want done with it. Never say a report is already closed.',
    )
  })

  it('returns null when there is no open report', () => {
    expect(renderPrototypeFeedbackBlock(summary([]))).toBeNull()
    expect(renderPrototypeFeedbackBlock(summary([row({ status: 'closed' })]))).toBeNull()
  })

  it('renders a grounding block with honesty caveat and the open items', () => {
    const block = renderPrototypeFeedbackBlock(
      summary([row(), row({ type: 'idea', body: 'add dark mode', status: 'done' })]),
    )!
    expect(block).toContain('## What the maker has reported from the prototype')
    expect(block).toContain('cannot see the live screen')
    expect(block).toContain('Footer link 404s')
    expect(block).toContain('(on /about)')
    expect(block).not.toContain('add dark mode')
    expect(block).toContain('1 other report is closed and not listed.')
  })

  it('says how many closed and how many older open reports are left out', () => {
    const rows = [
      ...Array.from({ length: 40 }, (_, i) => row({ body: `note ${i} ` + 'x'.repeat(600) })),
      row({ status: 'closed' }),
      row({ status: 'closed' }),
    ]
    const out = summary(rows)
    const block = renderPrototypeFeedbackBlock(out)!
    expect(block).toContain(`${out.notShownCount} older open reports are not shown.`)
    expect(block).toContain('2 other reports are closed and not listed.')
  })

  it('leaves both count lines out when there is nothing to count', () => {
    const block = renderPrototypeFeedbackBlock(summary([row()]))!
    // "not shown again" is in Sam's closing sentence, so match the count line itself.
    expect(block).not.toContain('older open')
    expect(block).not.toContain('not listed')
  })

  it('names the sender three ways', () => {
    const block = renderPrototypeFeedbackBlock(
      summary([
        row({ body: 'one', submitter_email: 'danny@example.com', submitter_email_verified: true }),
        row({ body: 'two', submitter_email: 'someone@example.com' }),
        row({ body: 'three' }),
      ]),
    )!
    const line = (body: string) => block.split('\n').find((l) => l.includes(`— ${body} `))!
    expect(line('one')).toContain('from danny@example.com)')
    expect(line('one')).not.toContain('unconfirmed')
    expect(line('two')).toContain('from someone@example.com, unconfirmed)')
    expect(line('three')).toContain('sender unknown')
    // The rule Sam is given for an unconfirmed address: speak normally, and
    // say it is unconfirmed only when it matters who said something.
    expect(block).toContain('the app did not check it')
    expect(block).toContain('Only when it matters who said something')
    expect(block).not.toContain('someone who gave the address')
  })

  it('marks a report created after the last conversation as new, and no other', () => {
    const block = renderPrototypeFeedbackBlock(
      summary([
        row({ body: 'after', created_at: '2026-06-18T09:00:00Z' }),
        row({ body: 'before', created_at: '2026-06-10T09:00:00Z' }),
      ]),
      '2026-06-15T00:00:00Z',
    )!
    const line = (body: string) => block.split('\n').find((l) => l.includes(`— ${body} `))!
    expect(line('after')).toContain('[new since your last conversation]')
    expect(line('before')).not.toContain('[new since')
  })

  it('marks nothing as new when there was no earlier conversation', () => {
    expect(renderPrototypeFeedbackBlock(summary([row()]))).not.toContain('[new since')
    expect(renderPrototypeFeedbackBlock(summary([row()]), null)).not.toContain('[new since')
  })
})
