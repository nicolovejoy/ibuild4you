import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { emailMakers } from '../email-makers'

// =============================================================================
// emailMakers called directly, with no route in front of it. The route's
// behaviour is covered in app/api/projects/__tests__/maker-email.test.ts; these
// tests pin the library function's contract: the sender (not an auth object)
// drives BCC, Reply-To and the reminder's canReply, and preview suppression.
// =============================================================================

const sendMakerEmailMock = vi.fn()
vi.mock('@/lib/email/send-maker-email', () => ({
  sendMakerEmail: (...args: unknown[]) => sendMakerEmailMock(...args),
}))
vi.mock('@/lib/auth/ensure-invite-account', () => ({
  ensureInviteResetLink: vi.fn(async (email: string) => `https://example.com/reset/${email}`),
}))

const mockProjectUpdate = vi.fn()
let projectData: Record<string, unknown>

// project_members: no rows, so recipients fall back to requester_email.
const memberChain: Record<string, unknown> = {}
memberChain.where = () => memberChain
memberChain.get = async () => ({ empty: true, docs: [] })

const db = {
  collection: (name: string) =>
    name === 'project_members'
      ? memberChain
      : {
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => projectData,
              ref: { update: mockProjectUpdate },
            }),
          }),
        },
} as unknown as FirebaseFirestore.Firestore

describe('emailMakers', () => {
  const origVercelEnv = process.env.VERCEL_ENV
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.VERCEL_ENV = 'production'
    projectData = {
      title: 'BySide',
      slug: 'byside',
      requester_email: 'maker@example.com',
      session_mode: 'converge',
    }
    sendMakerEmailMock.mockResolvedValue({ emailId: 'em_test' })
  })
  afterEach(() => {
    if (origVercelEnv === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = origVercelEnv
  })

  it('takes Reply-To and BCC from the sender', async () => {
    const result = await emailMakers(db, 'p1', 'reminder', { sender: 'builder@example.com' })
    expect(result.ok).toBe(true)
    const call = sendMakerEmailMock.mock.calls[0][0]
    expect(call.to).toEqual(['maker@example.com'])
    expect(call.replyTo).toBe('builder@example.com')
    expect(call.bcc).toEqual(['builder@example.com'])
    expect(call.text).toContain('Questions? Reply to this email.')
  })

  it('leaves Reply-To and BCC off when the sender is null, and the reminder does not promise a reply', async () => {
    const result = await emailMakers(db, 'p1', 'reminder', { sender: null })
    expect(result.ok).toBe(true)
    const call = sendMakerEmailMock.mock.calls[0][0]
    expect(call.replyTo).toBeUndefined()
    expect(call.bcc).toBeUndefined()
    expect(call.text).not.toContain('Questions? Reply to this email.')
  })

  it('logs the sender as `by`', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await emailMakers(db, 'p1', 'reminder', { sender: 'builder@example.com' })
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.includes('maker_email_sent'))
    expect(JSON.parse(line!).by).toBe('builder@example.com')
    log.mockRestore()
  })

  it('suppresses a non-allowlisted recipient outside production: nothing sent, no last_nudged_* written', async () => {
    process.env.VERCEL_ENV = 'preview'
    const result = await emailMakers(db, 'p1', 'reminder', { sender: 'builder@example.com' })
    expect(result.ok).toBe(true)
    expect(result.body.suppressed).toBe(true)
    expect(sendMakerEmailMock).not.toHaveBeenCalled()
    const written = mockProjectUpdate.mock.calls[0][0]
    expect(written).not.toHaveProperty('last_nudged_at')
    expect(written).not.toHaveProperty('last_nudged_to')
  })

  it('sends to an allowlisted address outside production', async () => {
    process.env.VERCEL_ENV = 'preview'
    projectData.requester_email = 'tester@ibuild4you.com'
    const result = await emailMakers(db, 'p1', 'reminder', { sender: 'builder@example.com' })
    expect(result.body.suppressed).toBe(false)
    expect(sendMakerEmailMock).toHaveBeenCalledTimes(1)
    expect(mockProjectUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ last_nudged_to: ['tester@ibuild4you.com'], last_nudged_method: 'email' })
    )
  })

  it('400 when the brief has no maker email', async () => {
    delete projectData.requester_email
    const result = await emailMakers(db, 'p1', 'reminder', { sender: 'b@example.com' })
    expect(result).toEqual({
      ok: false,
      status: 400,
      body: { error: 'This brief has no maker email to send to. Add one first.' },
    })
    expect(sendMakerEmailMock).not.toHaveBeenCalled()
  })
})
