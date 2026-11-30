import { describe, it, expect } from 'vitest'
import { copy } from '@/lib/copy'
import { makeIssueLink, makeIssueOutcome, withoutMakeIssue } from '../issue-link'

describe('makeIssueLink', () => {
  it('builds the page URL with the id and the make=issue marker', () => {
    expect(makeIssueLink('tideline', 'fb-123')).toBe(
      'https://ibuild4you.com/admin/apps/tideline?id=fb-123&make=issue'
    )
  })
})

describe('withoutMakeIssue', () => {
  it('removes make from the end of the query', () => {
    expect(withoutMakeIssue('https://x.test/admin/apps/a?id=1&make=issue')).toBe(
      '/admin/apps/a?id=1'
    )
  })

  it('keeps the other query parameters and the hash', () => {
    expect(withoutMakeIssue('https://x.test/admin/apps/a?make=issue&id=1#top')).toBe(
      '/admin/apps/a?id=1#top'
    )
  })

  it('leaves no question mark when nothing is left', () => {
    expect(withoutMakeIssue('https://x.test/a?make=issue')).toBe('/a')
  })

  it('returns null when the URL has no make parameter', () => {
    expect(withoutMakeIssue('https://x.test/admin/apps/a?id=1')).toBeNull()
  })
})

describe('makeIssueOutcome', () => {
  const ISSUE = 'https://github.com/o/r/issues/3'

  it('is done on a 200 with a GitHub issue link', () => {
    const body = { id: 'a', github_issue_url: ISSUE }
    expect(makeIssueOutcome(200, body)).toEqual({ kind: 'done', url: ISSUE, feedback: body })
  })

  it('fails on a 200 with no issue link', () => {
    expect(makeIssueOutcome(200, { id: 'a', github_issue_url: null })).toEqual({
      kind: 'failed',
      message: copy.adminFeedback.makeIssueNoUrl,
    })
  })

  it('fails on a 200 whose link is not on GitHub', () => {
    expect(makeIssueOutcome(200, { id: 'a', github_issue_url: 'https://evil.test/x' })).toEqual({
      kind: 'failed',
      message: copy.adminFeedback.makeIssueNoUrl,
    })
  })

  it('is forbidden on 401 and 403, whatever the body', () => {
    expect(makeIssueOutcome(401, { error: 'Unauthorized' })).toEqual({ kind: 'forbidden' })
    expect(makeIssueOutcome(403, null)).toEqual({ kind: 'forbidden' })
  })

  it('is not_found on 404 not_found only', () => {
    expect(makeIssueOutcome(404, { error: 'x', code: 'not_found' })).toEqual({ kind: 'not_found' })
  })

  it('does not say the item is gone on 404 unknown_app: it fails with the server text', () => {
    expect(makeIssueOutcome(404, { error: 'Unknown app', code: 'unknown_app' })).toEqual({
      kind: 'failed',
      message: 'Unknown app',
    })
  })

  it('fails on a 400, 404 or 409 with an unexpected or missing code', () => {
    expect(makeIssueOutcome(400, { error: 'Bad thing', code: 'weird' })).toEqual({
      kind: 'failed',
      message: 'Bad thing',
    })
    expect(makeIssueOutcome(404, { error: 'Nope' })).toEqual({ kind: 'failed', message: 'Nope' })
    expect(makeIssueOutcome(409, { error: 'Conflict', code: 'other' })).toEqual({
      kind: 'failed',
      message: 'Conflict',
    })
    expect(makeIssueOutcome(400, null)).toEqual({
      kind: 'failed',
      message: copy.adminFeedback.makeIssueHttp(400),
    })
    expect(makeIssueOutcome(404, {})).toEqual({
      kind: 'failed',
      message: copy.adminFeedback.makeIssueHttp(404),
    })
    expect(makeIssueOutcome(409, null)).toEqual({
      kind: 'failed',
      message: copy.adminFeedback.makeIssueHttp(409),
    })
  })

  it('is no_repo on 400 no_repo and bad_repo', () => {
    expect(makeIssueOutcome(400, { error: 'x', code: 'no_repo' })).toEqual({ kind: 'no_repo' })
    expect(makeIssueOutcome(400, { error: 'x', code: 'bad_repo' })).toEqual({ kind: 'no_repo' })
  })

  it('is busy on 409 in_progress', () => {
    expect(makeIssueOutcome(409, { error: 'x', code: 'in_progress' })).toEqual({ kind: 'busy' })
  })

  it('fails with the server message on a GitHub failure', () => {
    expect(
      makeIssueOutcome(502, { error: 'GitHub: Bad credentials', code: 'github_failed' })
    ).toEqual({ kind: 'failed', message: 'GitHub: Bad credentials' })
  })

  it('fails with the server message when no token is configured', () => {
    expect(
      makeIssueOutcome(500, {
        error: 'GITHUB_TOKEN is not configured on the server',
        code: 'no_token',
      })
    ).toEqual({ kind: 'failed', message: 'GITHUB_TOKEN is not configured on the server' })
  })

  it('falls back to the status text when the body has no message', () => {
    expect(makeIssueOutcome(500, null)).toEqual({
      kind: 'failed',
      message: copy.adminFeedback.makeIssueHttp(500),
    })
  })
})
