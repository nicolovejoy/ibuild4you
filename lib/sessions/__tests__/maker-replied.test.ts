import { describe, it, expect } from 'vitest'
import { makerAnsweredOpening, makerAnsweredWelcome, makerSpokeAfter, type ReplyCheckMessage } from '../maker-replied'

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

  it('agent messages only → false', () => {
    expect(makerAnsweredOpening([agent(T1)])).toBe(false)
    expect(makerAnsweredOpening([agent(T1, 'welcome'), agent(T2, 'unqueued_greeting')])).toBe(false)
  })

  it('any maker message → true, wherever it sits', () => {
    expect(makerAnsweredOpening([agent(T1), user(T2)])).toBe(true)
    expect(makerAnsweredOpening([user(T0), agent(T1)])).toBe(true)
  })

  // The rule since 2026-12-08: a conversation the maker wrote in stays
  // answered. A later welcome or canned greeting does not re-open it.
  it('a maker message before an import-posted welcome still counts', () => {
    expect(makerAnsweredOpening([user(T1), agent(T2), agent(T3, 'welcome')])).toBe(true)
    expect(makerAnsweredOpening([agent(T1, 'welcome'), user(T2), agent(T3, 'welcome')])).toBe(true)
  })

  it('a maker message before the canned greeting still counts', () => {
    expect(makerAnsweredOpening([user(T1), agent(T2), agent(T3, 'unqueued_greeting')])).toBe(true)
  })

  it('a message with no created_at counts', () => {
    expect(makerAnsweredOpening([{ role: 'user' }])).toBe(true)
    expect(makerAnsweredOpening([{ role: 'user', created_at: null }, agent(T3, 'welcome')])).toBe(true)
  })
})

describe('makerAnsweredOpening with a maker email', () => {
  it('an email after the conversation started counts', () => {
    expect(makerAnsweredOpening([agent(T1)], { at: T2, sessionStart: T0 })).toBe(true)
  })

  it('an email from before the conversation started does not count', () => {
    expect(makerAnsweredOpening([agent(T2)], { at: T0, sessionStart: T1 })).toBe(false)
  })

  it('an email after the start counts even when a welcome was posted after it', () => {
    const messages = [agent(T1), agent(T3, 'welcome')]
    expect(makerAnsweredOpening(messages, { at: T2, sessionStart: T0 })).toBe(true)
    expect(makerAnsweredOpening(messages, { at: T4, sessionStart: T0 })).toBe(true)
  })

  it('an email at the very second the conversation started does not count', () => {
    expect(makerAnsweredOpening([agent(T1)], { at: T0, sessionStart: T0 })).toBe(false)
  })

  it('no email time, or no known start, is ignored', () => {
    expect(makerAnsweredOpening([agent(T1)], { at: null, sessionStart: T0 })).toBe(false)
    expect(makerAnsweredOpening([agent(T1)], { at: T2 })).toBe(false)
    expect(makerAnsweredOpening([agent(T1), user(T2)], { at: null, sessionStart: T0 })).toBe(true)
  })
})

// Asked only when a conversation is closed: was its welcome answered?
describe('makerAnsweredWelcome', () => {
  it('no tagged welcome → any maker message counts', () => {
    expect(makerAnsweredWelcome([])).toBe(false)
    expect(makerAnsweredWelcome([agent(T1)])).toBe(false)
    expect(makerAnsweredWelcome([agent(T1), user(T2)])).toBe(true)
    expect(makerAnsweredWelcome([{ role: 'user' }])).toBe(true)
  })

  it('a maker message before the newest import-posted welcome does not count', () => {
    expect(makerAnsweredWelcome([user(T1), agent(T2), agent(T3, 'welcome')])).toBe(false)
    expect(makerAnsweredWelcome([agent(T1, 'welcome'), user(T2), agent(T3, 'welcome')])).toBe(false)
  })

  it('a maker message after it counts', () => {
    expect(makerAnsweredWelcome([user(T1), agent(T2), agent(T3, 'welcome'), user(T4)])).toBe(true)
  })

  it('the canned greeting is not a welcome', () => {
    expect(makerAnsweredWelcome([user(T1), agent(T2), agent(T3, 'unqueued_greeting')])).toBe(true)
  })

  it('an email counts after the welcome, or after the start when there is none', () => {
    const messages = [agent(T1), agent(T3, 'welcome')]
    expect(makerAnsweredWelcome(messages, { at: T2, sessionStart: T0 })).toBe(false)
    expect(makerAnsweredWelcome(messages, { at: T4, sessionStart: T0 })).toBe(true)
    expect(makerAnsweredWelcome([agent(T1)], { at: T2, sessionStart: T0 })).toBe(true)
    expect(makerAnsweredWelcome([agent(T2)], { at: T0, sessionStart: T1 })).toBe(false)
  })
})

describe('makerSpokeAfter', () => {
  it('a maker message before the time → false', () => {
    expect(makerSpokeAfter([user(T1)], T2)).toBe(false)
  })

  it('a maker message after the time → true', () => {
    expect(makerSpokeAfter([user(T1), user(T3)], T2)).toBe(true)
  })

  it('a maker message at the same time → false', () => {
    expect(makerSpokeAfter([user(T2)], T2)).toBe(false)
  })

  it('agent messages never count', () => {
    expect(makerSpokeAfter([agent(T3)], T2)).toBe(false)
  })

  it('counts an email after the time, and not one before it', () => {
    expect(makerSpokeAfter([], T2, T3)).toBe(true)
    expect(makerSpokeAfter([], T2, T1)).toBe(false)
    expect(makerSpokeAfter([], T2, null)).toBe(false)
  })
})
