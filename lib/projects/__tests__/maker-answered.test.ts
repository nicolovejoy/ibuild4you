import { describe, it, expect } from 'vitest'
import { makerAnsweredAt } from '../maker-answered'

const CHAT = '2026-11-20T00:00:00.000Z'
const EMAIL = '2026-11-21T00:00:00.000Z'

describe('makerAnsweredAt', () => {
  it('is null when neither time is set', () => {
    expect(makerAnsweredAt({})).toBeNull()
    expect(makerAnsweredAt({ last_maker_message_at: null, last_maker_email_at: null })).toBeNull()
  })

  it('returns the chat time when only chat is set', () => {
    expect(makerAnsweredAt({ last_maker_message_at: CHAT })).toBe(CHAT)
  })

  it('returns the email time when only email is set', () => {
    expect(makerAnsweredAt({ last_maker_email_at: EMAIL })).toBe(EMAIL)
  })

  it('returns the later one when the email is later', () => {
    expect(makerAnsweredAt({ last_maker_message_at: CHAT, last_maker_email_at: EMAIL })).toBe(EMAIL)
  })

  it('returns the later one when the chat is later', () => {
    expect(makerAnsweredAt({ last_maker_message_at: EMAIL, last_maker_email_at: CHAT })).toBe(EMAIL)
  })
})
