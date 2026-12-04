import { describe, it, expect } from 'vitest'
import { approveOutcome, withoutApprove } from '../approve-outcome'
import type { RoundResult } from '../types'

const result: RoundResult = {
  brief_version: 4,
  import_applied: 'maker_replied',
  step: 'start',
  failed_step: null,
  failed_message: null,
  session_number: 2,
  emailed_to: ['m@example.com'],
  suppressed: false,
  memory_written: ['voice'],
}

describe('approveOutcome', () => {
  it('200 with a result is applied', () => {
    expect(approveOutcome(200, { draft_id: 'd1', state: 'applied', result })).toEqual({
      kind: 'applied',
      result,
    })
  })

  it('409 in_progress is busy', () => {
    expect(approveOutcome(409, { error: 'in_progress' })).toEqual({ kind: 'busy' })
  })

  it('409 stale is stale', () => {
    expect(approveOutcome(409, { error: 'stale' })).toEqual({ kind: 'stale' })
  })

  it('409 not_pending is closed with the state', () => {
    expect(approveOutcome(409, { error: 'not_pending', state: 'superseded' })).toEqual({
      kind: 'closed',
      state: 'superseded',
    })
  })

  it('409 apply_failed carries the code and message', () => {
    expect(
      approveOutcome(409, { error: 'apply_failed', code: 'paste_threw', message: 'boom' })
    ).toEqual({ kind: 'apply_failed', code: 'paste_threw', message: 'boom' })
  })

  it('403 is forbidden', () => {
    expect(approveOutcome(403, { error: 'Forbidden' })).toEqual({ kind: 'forbidden' })
  })

  it('404 is not_found', () => {
    expect(approveOutcome(404, { error: 'Not found' })).toEqual({ kind: 'not_found' })
  })

  it('500 is failed with the server message', () => {
    expect(approveOutcome(500, { error: 'Internal error' })).toEqual({
      kind: 'failed',
      message: 'Internal error',
    })
  })

  it('a 200 without a result is failed', () => {
    const outcome = approveOutcome(200, { draft_id: 'd1', state: 'applied' })
    expect(outcome.kind).toBe('failed')
  })

  it('a body that is not JSON is failed', () => {
    expect(approveOutcome(502, null).kind).toBe('failed')
  })
})

describe('withoutApprove', () => {
  it('strips only the approve param', () => {
    expect(withoutApprove('https://ibuild4you.com/rounds/d1?approve=1&x=1')).toBe('/rounds/d1?x=1')
    expect(withoutApprove('/rounds/d1?approve=1&x=1')).toBe('/rounds/d1?x=1')
    expect(withoutApprove('https://ibuild4you.com/rounds/d1?approve=1')).toBe('/rounds/d1')
  })

  it('returns null without the approve param', () => {
    expect(withoutApprove('https://ibuild4you.com/rounds/d1?x=1')).toBeNull()
    expect(withoutApprove('/rounds/d1')).toBeNull()
  })
})
