import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockList = vi.fn()
const mockConfigured = vi.fn()
vi.mock('@/lib/garm-loop', async () => {
  const actual = await vi.importActual<typeof import('@/lib/garm-loop')>('@/lib/garm-loop')
  return {
    GarmLoopError: actual.GarmLoopError,
    listAppGrants: (...a: unknown[]) => mockList(...a),
    loopGarmConfigured: () => mockConfigured(),
  }
})

import { feedbackRecipients } from '../recipients'
import { GarmLoopError } from '@/lib/garm-loop'
import { NOTIFICATION_EMAILS } from '@/lib/constants'

let errorSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  mockList.mockReset()
  mockConfigured.mockReturnValue(true)
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => errorSpy.mockRestore())

describe('feedbackRecipients', () => {
  it('adds Garm owners and collaborators after NOTIFICATION_EMAILS', async () => {
    mockList.mockResolvedValue([
      { email: 'o@x.com', role: 'owner' },
      { email: 'c@x.com', role: 'collaborator' },
      { email: 'v@x.com', role: 'viewer' },
    ])
    expect(await feedbackRecipients('app')).toEqual([...NOTIFICATION_EMAILS, 'o@x.com', 'c@x.com'])
  })

  it('an app Garm no longer lists (404) falls back quietly', async () => {
    mockList.mockRejectedValue(new GarmLoopError('gone', 404))
    expect(await feedbackRecipients('byside')).toEqual([...NOTIFICATION_EMAILS])
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('any other Garm failure falls back and logs', async () => {
    mockList.mockRejectedValue(new GarmLoopError('down', 500))
    expect(await feedbackRecipients('app')).toEqual([...NOTIFICATION_EMAILS])
    expect(errorSpy).toHaveBeenCalledWith('[feedback] garm recipients unavailable')
  })
})
