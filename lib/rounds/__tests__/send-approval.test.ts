import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createFakeFirestore } from '@/lib/integration/__tests__/fake-firestore'

const ownerEmails = vi.fn()
vi.mock('../owners', () => ({ ownerEmails: (...a: unknown[]) => ownerEmails(...a) }))
const sendRoundEmail = vi.fn()
vi.mock('../send-email', () => ({
  sendRoundEmail: (...a: unknown[]) => sendRoundEmail(...a),
}))

import { sendApprovalEmail } from '../send-approval'

const NOW = new Date('2026-12-03T18:00:00.000Z')
// As the built email has it: a label line, then the URL.
const TEXT = 'T\n\nApprove and send to Danny:\nhttps://ibuild4you.com/rounds/d1?approve=1'

let fake: ReturnType<typeof createFakeFirestore>
let logs: string[]

function seedDraft(over: Record<string, unknown> = {}) {
  fake.seed('round_drafts', 'd1', {
    project_id: 'p1',
    state: 'pending',
    email: { subject: 'S', text: TEXT, sent_at: null },
    ...over,
  })
}

const stored = () => fake.get('round_drafts', 'd1')!
const sentAt = () => (stored().email as { sent_at: string | null }).sent_at
const events = () => logs.map((l) => JSON.parse(l) as Record<string, unknown>)
const send = () => sendApprovalEmail(fake.db, 'd1', NOW)

beforeEach(() => {
  fake = createFakeFirestore()
  logs = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logs.push(line)
  })
  ownerEmails.mockReset().mockResolvedValue(['o@example.com'])
  sendRoundEmail.mockReset().mockResolvedValue('sent')
  fake.seed('projects', 'p1', { title: 'Shapes game', requester_first_name: 'Danny' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('sendApprovalEmail', () => {
  it('sends the stored subject and text to the owners and records sent_at', async () => {
    seedDraft()
    expect(await send()).toBe('sent')
    expect(ownerEmails).toHaveBeenCalledWith(fake.db, 'p1')
    expect(sendRoundEmail).toHaveBeenCalledTimes(1)
    const [to, email] = sendRoundEmail.mock.calls[0] as [string[], Record<string, string>]
    expect(to).toEqual(['o@example.com'])
    expect(email.subject).toBe('S')
    expect(email.text).toBe(TEXT)
    // The HTML is rebuilt from the text, with the link under its label.
    expect(email.html).toContain('href="https://ibuild4you.com/rounds/d1?approve=1"')
    expect(email.html).toContain('>Approve and send to Danny</a>')
    // The label is the link's text, not also a line above it.
    expect(email.html.split('>Approve and send to').length - 1).toBe(1)
    expect(sentAt()).toBe(NOW.toISOString())
    // Only sent_at changed.
    expect(stored().email).toEqual({ subject: 'S', text: TEXT, sent_at: NOW.toISOString() })
    expect(stored().state).toBe('pending')
  })

  it('labels the link for a maker with no first name as the built email does', async () => {
    fake.seed('projects', 'p1', { title: 'Shapes game' })
    seedDraft()
    await send()
    const email = (sendRoundEmail.mock.calls[0] as [string[], Record<string, string>])[1]
    expect(email.html).toContain('>Approve and send to the maker</a>')
  })

  it('suppressed leaves sent_at null', async () => {
    sendRoundEmail.mockResolvedValue('suppressed')
    seedDraft()
    expect(await send()).toBe('suppressed')
    expect(sentAt()).toBeNull()
    expect(events().filter((e) => e.event === 'round_draft_email_suppressed')).toEqual([
      { event: 'round_draft_email_suppressed', project_id: 'p1', draft_id: 'd1' },
    ])
  })

  it('a send that throws is failed, logged, and leaves the draft pending', async () => {
    sendRoundEmail.mockRejectedValue(new Error('resend 500'))
    seedDraft()
    expect(await send()).toBe('failed')
    expect(stored().state).toBe('pending')
    expect(sentAt()).toBeNull()
    expect(events().filter((e) => e.event === 'round_draft_email_failed')).toEqual([
      {
        event: 'round_draft_email_failed',
        project_id: 'p1',
        draft_id: 'd1',
        error: 'resend 500',
      },
    ])
  })

  it('an owner lookup that throws is failed too', async () => {
    ownerEmails.mockRejectedValue(new Error('firestore down'))
    seedDraft()
    expect(await send()).toBe('failed')
    expect(sendRoundEmail).not.toHaveBeenCalled()
    expect(sentAt()).toBeNull()
    expect(events().find((e) => e.event === 'round_draft_email_failed')).toMatchObject({
      draft_id: 'd1',
      error: 'firestore down',
    })
  })

  it('skips a draft that was sent, is not pending, has no email, or does not exist', async () => {
    seedDraft({ email: { subject: 'S', text: TEXT, sent_at: '2026-12-03T17:00:00.000Z' } })
    expect(await send()).toBe('skipped')
    expect(sentAt()).toBe('2026-12-03T17:00:00.000Z')

    seedDraft({ state: 'stale' })
    expect(await send()).toBe('skipped')

    seedDraft({ email: null })
    expect(await send()).toBe('skipped')

    expect(await sendApprovalEmail(fake.db, 'no-such-draft', NOW)).toBe('skipped')

    expect(sendRoundEmail).not.toHaveBeenCalled()
    expect(logs).toEqual([])
  })
})

describe('sendApprovalEmail: the send claim', () => {
  const claimedAt = () => (stored().email as { send_claimed_at?: string | null }).send_claimed_at

  // Makes the draft's sent_at write reject, while every other write to the
  // draft (the claim in its transaction) goes through.
  function failTheSentAtWrite() {
    const db = fake.db as unknown as { collection: (name: string) => Record<string, unknown> }
    const realCollection = db.collection.bind(db)
    vi.spyOn(db, 'collection').mockImplementation((name: string) => {
      const col = realCollection(name)
      if (name !== 'round_drafts') return col
      return {
        ...col,
        doc: (id: string) => {
          const ref = (col.doc as (id: string) => Record<string, unknown>)(id)
          const update = ref.update as (p: Record<string, unknown>) => Promise<void>
          return {
            ...ref,
            update: async (patch: Record<string, unknown>) => {
              const writesSentAt = Object.keys(patch).some(
                (k) => k === 'email' || k === 'email.sent_at'
              )
              if (writesSentAt) throw new Error('firestore down')
              return update(patch)
            },
          }
        },
      }
    })
  }

  it('two calls at once mail once', async () => {
    seedDraft()
    const outcomes = await Promise.all([send(), send()])
    expect(outcomes.sort()).toEqual(['sent', 'skipped'])
    expect(sendRoundEmail).toHaveBeenCalledTimes(1)
    expect(sentAt()).toBe(NOW.toISOString())
  })

  it('a claimed draft is skipped', async () => {
    seedDraft({
      email: {
        subject: 'S',
        text: TEXT,
        sent_at: null,
        send_claimed_at: '2026-12-03T17:59:00.000Z',
      },
    })
    expect(await send()).toBe('skipped')
    expect(sendRoundEmail).not.toHaveBeenCalled()
    expect(claimedAt()).toBe('2026-12-03T17:59:00.000Z')
  })

  it('a suppressed send releases the claim', async () => {
    sendRoundEmail.mockResolvedValue('suppressed')
    seedDraft()
    expect(await send()).toBe('suppressed')
    expect(claimedAt()).toBeNull()
    expect(await send()).toBe('suppressed')
    expect(sendRoundEmail).toHaveBeenCalledTimes(2)
  })

  it('a send that throws releases the claim', async () => {
    sendRoundEmail.mockRejectedValue(new Error('resend 500'))
    seedDraft()
    expect(await send()).toBe('failed')
    expect(claimedAt()).toBeNull()
    expect(sentAt()).toBeNull()
  })

  it('an owner lookup that throws releases the claim, so a later call can mail it', async () => {
    ownerEmails.mockRejectedValueOnce(new Error('firestore down'))
    seedDraft()
    expect(await send()).toBe('failed')
    expect(sendRoundEmail).not.toHaveBeenCalled()
    expect(claimedAt()).toBeNull()
    expect(await send()).toBe('sent')
    expect(sendRoundEmail).toHaveBeenCalledTimes(1)
  })

  it('a sent mail that cannot be recorded keeps the claim', async () => {
    seedDraft()
    failTheSentAtWrite()
    expect(await send()).toBe('sent')
    expect(sendRoundEmail).toHaveBeenCalledTimes(1)
    expect(sentAt()).toBeNull()
    expect(claimedAt()).toBe(NOW.toISOString())
    expect(events().filter((e) => e.event === 'round_draft_email_sent_unrecorded')).toEqual([
      {
        event: 'round_draft_email_sent_unrecorded',
        project_id: 'p1',
        draft_id: 'd1',
        error: 'firestore down',
      },
    ])

    expect(await send()).toBe('skipped')
    expect(sendRoundEmail).toHaveBeenCalledTimes(1)
  })
})
