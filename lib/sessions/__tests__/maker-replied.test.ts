import { describe, it, expect } from 'vitest'
import {
  makerAnsweredOpening,
  makerRepliedSinceReopen,
  makerSpokeAfter,
  reopenPoint,
  type ReplyCheckMessage,
} from '../maker-replied'

const T0 = '2026-11-01T10:00:00.000Z'
const T1 = '2026-11-01T11:00:00.000Z'
const T2 = '2026-11-01T12:00:00.000Z'
const T3 = '2026-11-01T13:00:00.000Z'
const T4 = '2026-11-01T14:00:00.000Z'

const user = (created_at: string): ReplyCheckMessage => ({ role: 'user', created_at })
const agent = (created_at: string, kind?: string): ReplyCheckMessage => ({ role: 'agent', kind, created_at })

describe('makerAnsweredOpening', () => {
  it('no messages → false', () => {
    expect(makerAnsweredOpening([])).toBe(false)
  })

  it('an untagged welcome only → false', () => {
    expect(makerAnsweredOpening([agent(T1)])).toBe(false)
  })

  it('any maker message counts when no welcome is tagged', () => {
    expect(makerAnsweredOpening([agent(T1), user(T2)])).toBe(true)
    // A maker message before an untagged agent message counts too (today's rule).
    expect(makerAnsweredOpening([user(T0), agent(T1)])).toBe(true)
  })

  it('a maker message before a tagged welcome does not count', () => {
    expect(makerAnsweredOpening([user(T1), agent(T2), agent(T3, 'welcome')])).toBe(false)
  })

  it('a maker message after a tagged welcome counts', () => {
    expect(makerAnsweredOpening([user(T1), agent(T2), agent(T3, 'welcome'), user(T4)])).toBe(true)
  })

  it('the newest tagged welcome is the one that counts', () => {
    expect(makerAnsweredOpening([agent(T1, 'welcome'), user(T2), agent(T3, 'welcome')])).toBe(false)
  })

  it('a canned greeting is not an opening here', () => {
    expect(makerAnsweredOpening([user(T1), agent(T2), agent(T3, 'unqueued_greeting')])).toBe(true)
  })
})

describe('makerRepliedSinceReopen', () => {
  it('a maker message before the greeting does not count', () => {
    expect(makerRepliedSinceReopen([user(T1), agent(T2, 'unqueued_greeting')])).toBe(false)
  })

  it('a maker message after the greeting counts', () => {
    expect(makerRepliedSinceReopen([agent(T1, 'unqueued_greeting'), user(T2)])).toBe(true)
  })

  it('a maker message before a tagged welcome does not count', () => {
    expect(makerRepliedSinceReopen([user(T1), agent(T2, 'welcome')])).toBe(false)
  })

  it('uses the newer of greeting and welcome', () => {
    expect(
      makerRepliedSinceReopen([agent(T1, 'welcome'), user(T2), agent(T3, 'unqueued_greeting')])
    ).toBe(false)
    expect(
      makerRepliedSinceReopen([agent(T1, 'unqueued_greeting'), agent(T2, 'welcome'), user(T3)])
    ).toBe(true)
  })

  it('no greeting and no welcome: any maker message counts', () => {
    expect(makerRepliedSinceReopen([user(T1)])).toBe(true)
  })
})

describe('equal and missing timestamps', () => {
  it('a maker message with exactly the tagged welcome created_at does not count as answering it', () => {
    const messages = [agent(T1, 'welcome'), user(T1)]
    expect(makerAnsweredOpening(messages)).toBe(false)
    expect(makerRepliedSinceReopen(messages)).toBe(false)
  })

  it('with no welcome and no greeting, a maker message with a missing or null created_at still counts', () => {
    const noStamp: ReplyCheckMessage = { role: 'user' }
    const nullStamp: ReplyCheckMessage = { role: 'user', created_at: null }
    for (const m of [noStamp, nullStamp]) {
      expect(makerAnsweredOpening([m])).toBe(true)
      expect(makerRepliedSinceReopen([m])).toBe(true)
    }
  })
})

describe('reopenPoint', () => {
  it('returns null with neither kind present', () => {
    expect(reopenPoint([user(T1), agent(T2)])).toBeNull()
  })

  it('returns the newest created_at among welcome and greeting messages, in any array order', () => {
    expect(
      reopenPoint([agent(T3, 'unqueued_greeting'), user(T4), agent(T1, 'welcome'), agent(T2, 'welcome')])
    ).toBe(T3)
  })
})

describe('makerSpokeAfter', () => {
  it('false with no maker message after the time', () => {
    expect(makerSpokeAfter([user(T1)], T2)).toBe(false)
  })

  it('true with a maker message after the time', () => {
    expect(makerSpokeAfter([user(T1), user(T3)], T2)).toBe(true)
  })

  it('a message at the same instant does not count', () => {
    expect(makerSpokeAfter([user(T2)], T2)).toBe(false)
  })

  it('agent messages never count', () => {
    expect(makerSpokeAfter([agent(T3)], T2)).toBe(false)
  })
})

// A maker's email is an answer, like a chat message (the import, Start and the
// builder's header all ask with the project's last_maker_email_at).
describe('a maker email as an answer', () => {
  it('an email after the start of a conversation with no tagged welcome counts', () => {
    expect(makerAnsweredOpening([agent(T1)], { at: T2, sessionStart: T0 })).toBe(true)
    expect(makerRepliedSinceReopen([agent(T1)], { at: T2, sessionStart: T0 })).toBe(true)
  })

  it('an email from before the conversation started does not count', () => {
    expect(makerAnsweredOpening([agent(T2)], { at: T0, sessionStart: T1 })).toBe(false)
    expect(makerRepliedSinceReopen([agent(T2)], { at: T0, sessionStart: T1 })).toBe(false)
  })

  it('an email before a tagged welcome does not count; one after it does', () => {
    const messages = [agent(T1), agent(T3, 'welcome')]
    expect(makerAnsweredOpening(messages, { at: T2, sessionStart: T0 })).toBe(false)
    expect(makerAnsweredOpening(messages, { at: T4, sessionStart: T0 })).toBe(true)
    expect(makerRepliedSinceReopen(messages, { at: T2, sessionStart: T0 })).toBe(false)
    expect(makerRepliedSinceReopen(messages, { at: T4, sessionStart: T0 })).toBe(true)
  })

  it('for the import, an email before the canned greeting does not count; one after it does', () => {
    const messages = [agent(T2, 'unqueued_greeting')]
    expect(makerRepliedSinceReopen(messages, { at: T1, sessionStart: T0 })).toBe(false)
    expect(makerRepliedSinceReopen(messages, { at: T3, sessionStart: T0 })).toBe(true)
  })

  it('an email at exactly the opening time does not count', () => {
    expect(makerAnsweredOpening([agent(T1, 'welcome')], { at: T1, sessionStart: T0 })).toBe(false)
  })

  it('no email, or no known start and no tagged opening: the messages alone decide', () => {
    expect(makerAnsweredOpening([agent(T1)], { at: null, sessionStart: T0 })).toBe(false)
    expect(makerAnsweredOpening([agent(T1)], { at: T2 })).toBe(false)
    expect(makerAnsweredOpening([agent(T1), user(T2)], { at: null, sessionStart: T0 })).toBe(true)
  })

  it('makerSpokeAfter counts an email after the time, and not one before it', () => {
    expect(makerSpokeAfter([], T2, T3)).toBe(true)
    expect(makerSpokeAfter([], T2, T1)).toBe(false)
    expect(makerSpokeAfter([], T2, null)).toBe(false)
  })
})
