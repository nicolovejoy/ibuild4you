import { describe, it, expect } from 'vitest'
import {
  FEEDBACK_STATUSES,
  isFeedbackStatus,
  isHiddenFeedback,
  normalizeFeedbackStatus,
  statusBackfillPatch,
} from '../status'

const NOW = '2026-11-28T20:00:00.000Z'

describe('normalizeFeedbackStatus', () => {
  it('keeps open and closed', () => {
    expect(normalizeFeedbackStatus('open')).toBe('open')
    expect(normalizeFeedbackStatus('closed')).toBe('closed')
  })

  it.each(['new', 'acknowledged', 'in_progress'])('maps legacy %s to open', (value) => {
    expect(normalizeFeedbackStatus(value)).toBe('open')
  })

  it.each(['done', 'wontfix', 'spam'])('maps legacy %s to closed', (value) => {
    expect(normalizeFeedbackStatus(value)).toBe('closed')
  })

  it.each([undefined, null, '', 'banana', 'OPEN', 42, {}])(
    'treats unknown value %j as open',
    (value) => {
      expect(normalizeFeedbackStatus(value)).toBe('open')
    }
  )
})

describe('isFeedbackStatus', () => {
  it.each(['open', 'closed'])('accepts %s', (value) => {
    expect(isFeedbackStatus(value)).toBe(true)
  })

  it.each([
    'new',
    'acknowledged',
    'in_progress',
    'done',
    'wontfix',
    'spam',
    '',
    undefined,
    null,
    'Closed',
  ])('rejects %j', (value) => {
    expect(isFeedbackStatus(value)).toBe(false)
  })
})

describe('FEEDBACK_STATUSES', () => {
  it('lists open before closed', () => {
    expect([...FEEDBACK_STATUSES]).toEqual(['open', 'closed'])
  })
})

describe('isHiddenFeedback', () => {
  it('shows open, closed and bare rows', () => {
    expect(isHiddenFeedback({ status: 'open' })).toBe(false)
    expect(isHiddenFeedback({ status: 'closed' })).toBe(false)
    expect(isHiddenFeedback({})).toBe(false)
  })

  it('hides legacy spam that is not archived yet', () => {
    expect(isHiddenFeedback({ status: 'spam' })).toBe(true)
  })

  it('hides archived rows', () => {
    expect(isHiddenFeedback({ status: 'open', archived_at: '2026-11-01T00:00:00.000Z' })).toBe(true)
  })

  it('shows a row whose archived_at is null', () => {
    expect(isHiddenFeedback({ status: 'done', archived_at: null })).toBe(false)
  })
})

describe('statusBackfillPatch', () => {
  it('leaves rows already in the two states alone', () => {
    expect(statusBackfillPatch({ status: 'open' }, NOW)).toBeNull()
    expect(statusBackfillPatch({ status: 'closed' }, NOW)).toBeNull()
    expect(statusBackfillPatch({ status: 'closed', archived_at: 'x' }, NOW)).toBeNull()
  })

  it.each(['new', 'acknowledged', 'in_progress'])('rewrites %s to open', (status) => {
    expect(statusBackfillPatch({ status }, NOW)).toEqual({ status: 'open' })
  })

  it.each(['done', 'wontfix'])('rewrites %s to closed', (status) => {
    expect(statusBackfillPatch({ status }, NOW)).toEqual({ status: 'closed' })
  })

  it('rewrites a missing or unknown status to open', () => {
    expect(statusBackfillPatch({}, NOW)).toEqual({ status: 'open' })
    expect(statusBackfillPatch({ status: 'banana' }, NOW)).toEqual({ status: 'open' })
  })

  it('closes and archives spam', () => {
    expect(statusBackfillPatch({ status: 'spam' }, NOW)).toEqual({
      status: 'closed',
      archived_at: NOW,
    })
  })

  it('keeps an earlier archive time on spam', () => {
    expect(
      statusBackfillPatch({ status: 'spam', archived_at: '2026-11-02T00:00:00.000Z' }, NOW)
    ).toEqual({ status: 'closed' })
  })

  it('archives only spam', () => {
    expect(statusBackfillPatch({ status: 'done', archived_at: null }, NOW)).toEqual({
      status: 'closed',
    })
  })
})
