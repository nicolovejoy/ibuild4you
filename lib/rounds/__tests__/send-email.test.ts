import { describe, it, expect, vi, beforeEach } from 'vitest'

// The Resend SDK does not throw for an API or network error: it resolves
// { data: null, error }.
type SendResult = { data: { id: string } | null; error: { name: string; message: string } | null }
const send = vi.fn(async (): Promise<SendResult> => ({ data: { id: 'e1' }, error: null }))
vi.mock('resend', () => ({ Resend: vi.fn(() => ({ emails: { send } })) }))

import { sendRoundEmail } from '../send-email'

describe('sendRoundEmail', () => {
  const email = { subject: 's', text: 't', html: 'h' }
  beforeEach(() => {
    send.mockClear()
    vi.unstubAllEnvs()
  })

  it('sends to the owners from the noreply address', async () => {
    vi.stubEnv('RESEND_API_KEY', 'k')
    expect(await sendRoundEmail(['a@x.com'], email)).toBe('sent')
    expect(send).toHaveBeenCalledWith({
      from: 'iBuild4you <noreply@ibuild4you.com>',
      to: ['a@x.com'],
      subject: 's',
      text: 't',
      html: 'h',
    })
  })

  it('is suppressed under FEEDBACK_NOTIFY_SUPPRESS=on', async () => {
    vi.stubEnv('RESEND_API_KEY', 'k')
    vi.stubEnv('FEEDBACK_NOTIFY_SUPPRESS', 'on')
    expect(await sendRoundEmail(['a@x.com'], email)).toBe('suppressed')
    expect(send).not.toHaveBeenCalled()
  })

  it('is suppressed without RESEND_API_KEY', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    expect(await sendRoundEmail(['a@x.com'], email)).toBe('suppressed')
    expect(send).not.toHaveBeenCalled()
  })

  it('throws when Resend answers with an error', async () => {
    vi.stubEnv('RESEND_API_KEY', 'k')
    send.mockResolvedValueOnce({
      data: null,
      error: { name: 'validation_error', message: 'cannot send to a@x.com' },
    })
    const failed = sendRoundEmail(['a@x.com'], email)
    await expect(failed).rejects.toThrow('validation_error')
    // Resend's own message can quote the recipient; ours must not.
    await expect(failed).rejects.not.toThrow('a@x.com')
  })

  it('throws when the call itself rejects', async () => {
    vi.stubEnv('RESEND_API_KEY', 'k')
    send.mockRejectedValueOnce(new Error('resend down'))
    await expect(sendRoundEmail(['a@x.com'], email)).rejects.toThrow('resend down')
  })
})
