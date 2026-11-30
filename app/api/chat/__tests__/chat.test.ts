import { describe, it, expect, vi, beforeEach } from 'vitest'
import { POST } from '../route'
import { buildSystemPromptParts } from '@/lib/agent/system-prompt'

// =============================================================================
// CHAT ROUTE TESTS
//
// POST /api/chat — the most complex API route:
//   1. Validates input (session_id + content or file_ids)
//   2. Looks up session → project, verifies membership
//   3. Stores the user message in Firestore
//   4. Loads conversation history + brief + session count
//   5. Builds system prompt and streams Claude's response via SSE
//   6. Stores the agent response after streaming completes
//   7. Updates token usage on the session
//
// The streaming part (steps 5-7) happens inside a ReadableStream callback,
// which makes it async. Tests that verify streaming behavior need to consume
// the response body.
//
// Firestore mock: uses collection-name closures so each db.collection('x')
// call returns the right mock data regardless of call order.
// =============================================================================

const mockGetProjectRole = vi.fn()
const mockGetUserDisplayName = vi.fn()
const mockHasSystemRole = vi.fn()

// Track add() calls by collection for assertions
const addCalls: { collection: string; data: Record<string, unknown> }[] = []
const mockUpdate = vi.fn(async () => {})

// Configurable doc data keyed by collection name
let docData: Record<string, { exists: boolean; data: () => Record<string, unknown> }>

// Configurable query results keyed by collection name
let queryResults: Record<string, { id: string; data: () => Record<string, unknown> }[]>

// briefs/{id}/notes read: 'ok' returns noteDocs, 'fail' rejects
let notesMode: 'ok' | 'fail' = 'ok'
let noteDocs: { id: string; data: () => Record<string, unknown> }[] = []

const mockCollection = vi.fn((name: string) => ({
  add: vi.fn(async (data: Record<string, unknown>) => {
    addCalls.push({ collection: name, data })
    return { id: `new-${name}-id` }
  }),
  doc: vi.fn(() => ({
    get: vi.fn(async () => docData[name] || { exists: false, data: () => ({}) }),
    update: mockUpdate,
    collection: vi.fn(() => ({
      orderBy: vi.fn(() => ({
        get: vi.fn(async () => {
          if (notesMode === 'fail') throw new Error('firestore down')
          return { docs: noteDocs }
        }),
      })),
    })),
  })),
  where: vi.fn(() => ({
    // Direct .where().limit().get() — the apps lookup (feedbackIdsForBrief).
    limit: vi.fn(() => ({
      get: vi.fn(async () => {
        const docs = queryResults[name] || []
        return { docs, empty: docs.length === 0, size: docs.length }
      }),
    })),
    // Direct .where(...).get() (no orderBy/limit) — e.g. the project_members roster.
    get: vi.fn(async () => {
      const docs = queryResults[name] || []
      return { docs, empty: docs.length === 0, size: docs.length }
    }),
    orderBy: vi.fn(() => ({
      get: vi.fn(async () => {
        const docs = queryResults[name] || []
        return { docs, empty: docs.length === 0, size: docs.length }
      }),
      limit: vi.fn(() => ({
        get: vi.fn(async () => {
          const docs = queryResults[name] || []
          return { docs, empty: docs.length === 0, size: docs.length }
        }),
      })),
    })),
  })),
}))

vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getAuthenticatedUser: vi.fn(async () => ({
    uid: 'user-123',
    email: 'user@ibuild4you.com',
    error: null,
    systemRoles: [],
  })),
  getAdminDb: vi.fn(() => ({ collection: mockCollection })),
  getProjectRole: (...args: unknown[]) => mockGetProjectRole(...args),
  getUserDisplayName: (...args: unknown[]) => mockGetUserDisplayName(...args),
  hasSystemRole: (...args: unknown[]) => mockHasSystemRole(...args),
  ADMIN_EMAILS: ['admin@ibuild4you.com'],
}))

// Mock Anthropic SDK — configurable stream events
let mockStreamEvents: { type: string; delta: { type: string; text: string } }[] = []
// Capture the args passed to messages.stream so tests can assert on the
// conversation history actually sent to Claude (e.g. name-prefixed turns).
let capturedStreamArgs: {
  model?: string
  temperature?: number
  max_tokens?: number
  output_config?: { effort?: string }
  system?: { type: string; text: string; cache_control?: unknown }[]
  messages?: { role: string; content: unknown }[]
} | null = null
// What stream.finalMessage() resolves to; tests override for refusal cases.
let mockFinalMessage: Record<string, unknown> = { usage: { input_tokens: 100, output_tokens: 50 } }

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn(() => ({
    messages: {
      stream: vi.fn((args: {
        model?: string
        temperature?: number
        max_tokens?: number
        output_config?: { effort?: string }
        system?: { type: string; text: string; cache_control?: unknown }[]
        messages?: { role: string; content: unknown }[]
      }) => {
        capturedStreamArgs = args
        let index = 0
        return {
          [Symbol.asyncIterator]: () => ({
            next: async () => {
              if (index < mockStreamEvents.length) {
                return { value: mockStreamEvents[index++], done: false }
              }
              return { done: true, value: undefined }
            },
          }),
          finalMessage: vi.fn(async () => mockFinalMessage),
        }
      }),
    },
  })),
}))

vi.mock('resend', () => ({
  Resend: vi.fn(() => ({
    emails: { send: vi.fn(async () => ({ id: 'email-id' })) },
  })),
}))

vi.mock('@/lib/agent/system-prompt', () => ({
  buildSystemPromptParts: vi.fn(() => ({ stable: 'You are a helpful assistant', volatile: null })),
}))

function makeRequest(body: Record<string, unknown>) {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

// Helper: read an SSE response body into an array of parsed data chunks
async function readSSE(response: Response): Promise<string[]> {
  const reader = response.body?.getReader()
  if (!reader) return []

  const decoder = new TextDecoder()
  const chunks: string[] = []
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const line of lines) {
      if (line.startsWith('data: ')) {
        chunks.push(line.slice(6))
      }
    }
  }
  return chunks
}

describe('POST /api/chat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    addCalls.length = 0
    capturedStreamArgs = null
    notesMode = 'ok'
    noteDocs = []
    mockFinalMessage = { usage: { input_tokens: 100, output_tokens: 50 } }
    vi.unstubAllEnvs()
    mockGetProjectRole.mockResolvedValue('maker')
    mockGetUserDisplayName.mockResolvedValue('Test User')
    mockHasSystemRole.mockReturnValue(false)
    mockStreamEvents = [
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: ' world' } },
    ]

    docData = {
      sessions: {
        exists: true,
        data: () => ({ project_id: 'proj-1', session_mode: 'discover' }),
      },
      projects: {
        exists: true,
        data: () => ({ title: 'Test Project', slug: 'test-project', context: null }),
      },
    }

    queryResults = {
      messages: [
        { id: 'm1', data: () => ({ role: 'agent', content: 'Welcome!', created_at: '2026-01-01T00:00:00Z' }) },
      ],
      sessions: [
        { id: 'session-1', data: () => ({ project_id: 'proj-1', created_at: '2026-01-01T00:00:00Z' }) },
      ],
      briefs: [],
    }
  })

  // --- Validation ---

  it('returns 400 when session_id is missing', async () => {
    const res = await POST(makeRequest({ content: 'Hello' }))
    expect(res.status).toBe(400)
    const data = await res.json()
    expect(data.error).toContain('session_id')
  })

  it('returns 400 when both content and file_ids are missing', async () => {
    const res = await POST(makeRequest({ session_id: 's1' }))
    expect(res.status).toBe(400)
  })

  it('returns 400 when content is empty whitespace and no file_ids', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: '   ' }))
    expect(res.status).toBe(400)
  })

  it('returns a JSON 400 (not a raw 500) on a malformed JSON body', async () => {
    const req = new Request('http://localhost/api/chat', {
      method: 'POST',
      body: '{not valid json',
      headers: { 'Content-Type': 'application/json' },
    })
    const res = await POST(req)
    expect(res.status).toBe(400)
    expect(res.headers.get('Content-Type')).toContain('application/json')
    const data = await res.json()
    expect(data.error).toBeTruthy()
  })

  // --- Defensive: unexpected failures return a parseable JSON 500 ---

  it('returns a JSON 500 envelope (not a framework HTML 500) when a read throws', async () => {
    mockGetProjectRole.mockRejectedValue(new Error('firestore unavailable'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))

    expect(res.status).toBe(500)
    expect(res.headers.get('Content-Type')).toContain('application/json')
    // Body must be valid JSON the client can parse off res.json().
    const data = await res.json()
    expect(data.error).toBeTruthy()
    // And the failure is logged with a diagnosable tag + request context so a
    // top-level throw is traceable to the session/brief (item 11 tail).
    expect(errSpy).toHaveBeenCalledWith('chat_request_error', expect.objectContaining({
      message: 'firestore unavailable',
      session_id: 's1',
      project_id: 'proj-1',
    }))
    errSpy.mockRestore()
  })

  // --- Auth / not found ---

  it('returns 404 when session does not exist', async () => {
    docData.sessions = { exists: false, data: () => ({}) }
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    expect(res.status).toBe(404)
  })

  it('returns 404 when user has no role on the project', async () => {
    mockGetProjectRole.mockResolvedValue(null)
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    expect(res.status).toBe(404)
  })

  // --- User message storage ---

  it('stores the user message in Firestore', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello there' }))
    // Consume the stream so the handler completes
    await readSSE(res)

    const userMsgAdd = addCalls.find(
      (c) => c.collection === 'messages' && c.data.role === 'user'
    )
    expect(userMsgAdd).toBeDefined()
    expect(userMsgAdd!.data.content).toBe('Hello there')
    expect(userMsgAdd!.data.session_id).toBe('s1')
    expect(userMsgAdd!.data.sender_email).toBe('user@ibuild4you.com')
    expect(userMsgAdd!.data.sender_display_name).toBe('Test User')
  })

  it('includes file_ids on the user message when provided', async () => {
    const res = await POST(makeRequest({
      session_id: 's1',
      content: 'See attached',
      file_ids: ['file-1', 'file-2'],
    }))
    await readSSE(res)

    const userMsgAdd = addCalls.find(
      (c) => c.collection === 'messages' && c.data.role === 'user'
    )
    expect(userMsgAdd!.data.file_ids).toEqual(['file-1', 'file-2'])
  })

  // --- SSE streaming ---

  it('returns an SSE stream with correct headers', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    expect(res.headers.get('Cache-Control')).toBe('no-cache')
    await readSSE(res)
  })

  it('streams text chunks from Claude and ends with [DONE]', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    const chunks = await readSSE(res)

    expect(chunks.length).toBeGreaterThanOrEqual(3) // 2 text chunks + [DONE]
    expect(JSON.parse(chunks[0])).toEqual({ text: 'Hello' })
    expect(JSON.parse(chunks[1])).toEqual({ text: ' world' })
    expect(chunks[chunks.length - 1]).toBe('[DONE]')
  })

  it('marks the system prompt and the last message for prompt caching', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)

    expect(capturedStreamArgs?.system).toEqual([
      { type: 'text', text: 'You are a helpful assistant', cache_control: { type: 'ephemeral' } },
    ])
    const msgs = capturedStreamArgs?.messages ?? []
    const last = msgs[msgs.length - 1].content as { cache_control?: unknown }[]
    expect(last[last.length - 1].cache_control).toEqual({ type: 'ephemeral' })

    // Never exceed Anthropic's 4-marker cap.
    let markerCount = 1 // system
    for (const m of msgs) {
      if (typeof m.content === 'string') continue
      markerCount += (m.content as { cache_control?: unknown }[]).filter((b) => b.cache_control).length
    }
    expect(markerCount).toBeLessThanOrEqual(4)
  })

  it('sends the volatile part as a second, unmarked system block', async () => {
    vi.mocked(buildSystemPromptParts).mockReturnValueOnce({
      stable: 'You are a helpful assistant',
      volatile: '## Returning after a break\n\nThe user is coming back after a gap of a few hours.',
    })
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)

    expect(capturedStreamArgs?.system).toEqual([
      { type: 'text', text: 'You are a helpful assistant', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: '## Returning after a break\n\nThe user is coming back after a gap of a few hours.' },
    ])
  })

  it('stores the complete agent response after streaming', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)

    const agentMsgAdd = addCalls.find(
      (c) => c.collection === 'messages' && c.data.role === 'agent'
    )
    expect(agentMsgAdd).toBeDefined()
    expect(agentMsgAdd!.data.content).toBe('Hello world')
    expect(agentMsgAdd!.data.session_id).toBe('s1')
  })

  // --- Model override + per-model sampling (#184) ---

  it('sends the default model with the tuned temperature when CHAT_MODEL is unset', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)
    expect(capturedStreamArgs?.model).toBe('claude-sonnet-4-6')
    expect(capturedStreamArgs?.temperature).toBe(0.7)
    expect(capturedStreamArgs?.max_tokens).toBe(2048)
    expect(capturedStreamArgs?.output_config).toBeUndefined()
  })

  it('on a 5.x CHAT_MODEL drops temperature and sends low effort (temperature would 400)', async () => {
    vi.stubEnv('CHAT_MODEL', 'claude-sonnet-5-5')
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)
    expect(capturedStreamArgs?.model).toBe('claude-sonnet-5-5')
    expect(capturedStreamArgs?.temperature).toBeUndefined()
    expect(capturedStreamArgs?.output_config).toEqual({ effort: 'low' })
    expect(capturedStreamArgs?.max_tokens).toBe(8192) // thinking bills against it
    // The session records the model that actually answered.
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-sonnet-5-5' }))
  })

  it('uses the session agent_model over CHAT_MODEL, with the 5.x shape and usage recorded (#189)', async () => {
    vi.stubEnv('CHAT_MODEL', 'claude-sonnet-5-5')
    docData.sessions = { exists: true, data: () => ({ project_id: 'proj-1', session_mode: 'discover', agent_model: 'claude-opus-5-5' }) }
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)
    expect(capturedStreamArgs?.model).toBe('claude-opus-5-5')
    expect(capturedStreamArgs?.temperature).toBeUndefined()
    expect(capturedStreamArgs?.output_config).toEqual({ effort: 'low' })
    expect(mockUpdate).toHaveBeenCalledWith(expect.objectContaining({ model: 'claude-opus-5-5' }))
  })

  it('session agent_model null means Default: CHAT_MODEL applies even if the project has a model (#189)', async () => {
    vi.stubEnv('CHAT_MODEL', 'claude-sonnet-5-5')
    docData.sessions = { exists: true, data: () => ({ project_id: 'proj-1', agent_model: null }) }
    docData.projects = { exists: true, data: () => ({ title: 'P', slug: 'p', context: null, model: 'claude-opus-5-5' }) }
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)
    expect(capturedStreamArgs?.model).toBe('claude-sonnet-5-5')
  })

  it('posts a short fallback when the model refuses with no text, instead of an empty bubble', async () => {
    mockStreamEvents = []
    mockFinalMessage = {
      usage: { input_tokens: 100, output_tokens: 0 },
      stop_reason: 'refusal',
      stop_details: { type: 'refusal', category: 'cyber' },
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    const body = await readSSE(res)
    const agentMsgAdd = addCalls.find((c) => c.collection === 'messages' && c.data.role === 'agent')
    expect(agentMsgAdd?.data.content).toMatch(/back to the brief/)
    expect(body.join('')).toContain('back to the brief')
    expect(warn).toHaveBeenCalledWith('chat_refusal', expect.objectContaining({ category: 'cyber' }))
    warn.mockRestore()
  })

  it('discards partial text on a mid-stream refusal and stores only the refusal line', async () => {
    mockFinalMessage = { usage: { input_tokens: 1, output_tokens: 1 }, stop_reason: 'refusal' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)
    const agentMsgAdd = addCalls.find((c) => c.collection === 'messages' && c.data.role === 'agent')
    expect(agentMsgAdd?.data.content).toMatch(/back to the brief/)
    expect(agentMsgAdd?.data.content).not.toContain('Hello world')
    warn.mockRestore()
  })

  it('posts a "say that again" line when the turn ends with no text for a non-refusal reason', async () => {
    mockStreamEvents = []
    mockFinalMessage = { usage: { input_tokens: 1, output_tokens: 2048 }, stop_reason: 'max_tokens' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)
    const agentMsgAdd = addCalls.find((c) => c.collection === 'messages' && c.data.role === 'agent')
    expect(agentMsgAdd?.data.content).toMatch(/say that again/)
    expect(warn).toHaveBeenCalledWith('chat_empty_response', expect.objectContaining({ stop_reason: 'max_tokens' }))
    warn.mockRestore()
  })

  it('drops an empty agent turn from the history it sends (an empty turn is a 400 upstream)', async () => {
    queryResults.messages = [
      { id: 'm1', data: () => ({ role: 'agent', content: 'Welcome!', created_at: '2026-01-01T00:00:00Z' }) },
      { id: 'm2', data: () => ({ role: 'user', content: 'hi', created_at: '2026-01-01T00:00:01Z' }) },
      { id: 'm3', data: () => ({ role: 'agent', content: '', created_at: '2026-01-01T00:00:02Z' }) },
    ]
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)
    const sent = capturedStreamArgs?.messages ?? []
    expect(sent.some((m) => m.role === 'assistant' && m.content === '')).toBe(false)
    expect(sent.filter((m) => m.role === 'assistant')).toHaveLength(1)
  })

  it('updates token usage on the session after streaming', async () => {
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    await readSSE(res)

    expect(mockUpdate).toHaveBeenCalled()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    const tokenCall = calls.find(
      (c) => c[0] && typeof c[0] === 'object' && 'token_usage_input' in c[0]
    )
    expect(tokenCall).toBeDefined()
    const updateArgs = tokenCall![0] as Record<string, unknown>
    expect(updateArgs.token_usage_input).toBeDefined()
    expect(updateArgs.token_usage_output).toBeDefined()
  })

  it('queues a debounced notification on the project after maker message', async () => {
    await POST(makeRequest({ session_id: 's1', content: 'Hello' }))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    const notifyCall = calls.find(
      (c) => c[0] && typeof c[0] === 'object' && 'notify_after' in c[0]
    )
    expect(notifyCall).toBeDefined()
    const args = notifyCall![0] as Record<string, unknown>
    expect(typeof args.notify_after).toBe('string')
    expect(args.notify_pending_since).toBeDefined()
  })

  it('records last_maker_message_at on the project for idle-brief-regen', async () => {
    await POST(makeRequest({ session_id: 's1', content: 'Hello' }))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    const projectUpdate = calls.find(
      (c) => c[0] && typeof c[0] === 'object' && 'last_maker_message_at' in c[0]
    )
    expect(projectUpdate).toBeDefined()
    const args = projectUpdate![0] as Record<string, unknown>
    expect(typeof args.last_maker_message_at).toBe('string')
  })

  // --- #214 stale-greeting guard ---

  const greetingHistory = [
    { id: 'm1', data: () => ({ role: 'agent', content: 'Canned hello', kind: 'unqueued_greeting', created_at: '2026-01-01T00:00:00Z' }) },
  ]

  it('passes nothingQueued when unqueued AND a tagged greeting is in history', async () => {
    queryResults.messages = greetingHistory
    await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    expect(buildSystemPromptParts).toHaveBeenCalledWith(expect.objectContaining({ nothingQueued: true }))
  })

  it('does not pass nothingQueued without a tagged greeting', async () => {
    await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    expect(buildSystemPromptParts).toHaveBeenCalledWith(expect.objectContaining({ nothingQueued: false }))
  })

  it('queued + lingering greeting -> nothingQueued false', async () => {
    queryResults.messages = greetingHistory
    docData.projects = {
      exists: true,
      data: () => ({ title: 'Test Project', slug: 'test-project', context: null, payload_pasted_at: '2026-01-02T00:00:00Z' }),
    }
    await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    expect(buildSystemPromptParts).toHaveBeenCalledWith(expect.objectContaining({ nothingQueued: false }))
  })

  it('maker turn clears maker_waiting_since', async () => {
    await POST(makeRequest({ session_id: 's1', content: 'Hello' }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    const upd = calls.find((c) => c[0] && typeof c[0] === 'object' && 'last_maker_message_at' in c[0])
    expect(upd![0]).toHaveProperty('maker_waiting_since', null)
  })

  it('builder turn does not touch maker_waiting_since', async () => {
    mockGetProjectRole.mockResolvedValue('builder')
    await POST(makeRequest({ session_id: 's1', content: 'Builder here' }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    expect(calls.some((c) => c[0] && typeof c[0] === 'object' && 'maker_waiting_since' in c[0])).toBe(false)
  })

  // --- Dual-role participation (#110) ---
  // Builder-side senders chat without counting as maker activity: their
  // messages must not silence reminder nudges, move the turn indicator, or
  // queue the builder-notify digest.

  it('does NOT stamp maker activity when a builder posts (#110)', async () => {
    mockGetProjectRole.mockResolvedValue('builder')
    const res = await POST(makeRequest({ session_id: 's1', content: 'Builder here' }))
    expect(res.status).toBe(200)

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    expect(calls.some((c) => c[0] && typeof c[0] === 'object' && 'last_maker_message_at' in c[0])).toBe(false)
    expect(calls.some((c) => c[0] && typeof c[0] === 'object' && 'notify_after' in c[0])).toBe(false)
  })

  it('does NOT stamp maker activity when an owner posts (admins resolve to owner)', async () => {
    mockGetProjectRole.mockResolvedValue('owner')
    await POST(makeRequest({ session_id: 's1', content: 'Owner here' }))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    expect(calls.some((c) => c[0] && typeof c[0] === 'object' && 'last_maker_message_at' in c[0])).toBe(false)
  })

  it('still stamps maker activity when an apprentice posts', async () => {
    mockGetProjectRole.mockResolvedValue('apprentice')
    await POST(makeRequest({ session_id: 's1', content: 'Apprentice here' }))

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    expect(calls.some((c) => c[0] && typeof c[0] === 'object' && 'last_maker_message_at' in c[0])).toBe(true)
  })

  it('stores sender identity on a builder message like any other', async () => {
    mockGetProjectRole.mockResolvedValue('builder')
    await POST(makeRequest({ session_id: 's1', content: 'Builder here' }))

    const stored = addCalls.find((c) => c.collection === 'messages' && c.data.role === 'user')
    expect(stored).toBeDefined()
    expect(stored!.data.sender_email).toBe('user@ibuild4you.com')
    expect(stored!.data.sender_display_name).toBe('Test User')
  })

  // --- Builder-side tag (#254): kickoff must not read a builder turn as the maker ---

  it.each(['owner', 'builder'])('tags a %s message and Sam\'s reply to it as builder-side', async (role) => {
    mockGetProjectRole.mockResolvedValue(role)
    await readSSE(await POST(makeRequest({ session_id: 's1', content: 'Ask about pickup' })))
    const stored = addCalls.filter((c) => c.collection === 'messages')
    expect(stored.map((c) => [c.data.role, c.data.sender_side])).toEqual([
      ['user', 'builder'],
      ['agent', 'builder'],
    ])
  })

  it('tags a builder note posted with reply:false as builder-side', async () => {
    mockGetProjectRole.mockResolvedValue('owner')
    await POST(makeRequest({ session_id: 's1', content: 'A note', reply: false }))
    const stored = addCalls.find((c) => c.collection === 'messages')
    expect(stored!.data.sender_side).toBe('builder')
  })

  it.each(['maker', 'apprentice'])('leaves a %s turn untagged', async (role) => {
    mockGetProjectRole.mockResolvedValue(role)
    await readSSE(await POST(makeRequest({ session_id: 's1', content: 'Hi' })))
    const stored = addCalls.filter((c) => c.collection === 'messages')
    expect(stored).toHaveLength(2)
    expect(stored.every((c) => !('sender_side' in c.data))).toBe(true)
  })

  // --- Note mode: reply:false (#245) ---

  it.each(['owner', 'builder'])('%s with reply:false stores the message and returns 201 without calling the model', async (role) => {
    mockGetProjectRole.mockResolvedValue(role)
    const res = await POST(makeRequest({ session_id: 's1', content: 'A note for later', reply: false }))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ ok: true, reply: false })

    const stored = addCalls.filter((c) => c.collection === 'messages')
    expect(stored).toHaveLength(1)
    expect(stored[0].data.role).toBe('user')
    expect(stored[0].data.sender_email).toBe('user@ibuild4you.com')
    expect(stored[0].data.sender_display_name).toBe('Test User')
    expect(capturedStreamArgs).toBeNull()
  })

  it('owner with reply:false does not write maker activity', async () => {
    mockGetProjectRole.mockResolvedValue('owner')
    await POST(makeRequest({ session_id: 's1', content: 'A note', reply: false }))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const calls = mockUpdate.mock.calls as any[][]
    expect(calls.some((c) => c[0] && typeof c[0] === 'object' && 'last_maker_message_at' in c[0])).toBe(false)
  })

  it('maker with reply:false still gets the normal streamed reply', async () => {
    mockGetProjectRole.mockResolvedValue('maker')
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hi', reply: false }))
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    await readSSE(res)
    expect(capturedStreamArgs).not.toBeNull()
  })

  it('owner without reply still gets the normal streamed reply', async () => {
    mockGetProjectRole.mockResolvedValue('owner')
    const res = await POST(makeRequest({ session_id: 's1', content: 'Hi' }))
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    await readSSE(res)
    expect(capturedStreamArgs).not.toBeNull()
  })

  // --- Multi-human brief (5b) ---

  it('does NOT name-prefix turns when only one human has posted', async () => {
    queryResults.messages = [
      { id: 'm1', data: () => ({ role: 'agent', content: 'Welcome!', created_at: '2026-01-01T00:00:00Z' }) },
      {
        id: 'm2',
        data: () => ({
          role: 'user',
          content: 'My idea is a cafe app',
          sender_email: 'maria@example.com',
          sender_display_name: 'Maria',
          created_at: '2026-01-01T00:01:00Z',
        }),
      },
    ]

    const res = await POST(makeRequest({ session_id: 's1', content: 'more' }))
    await readSSE(res)

    // This is the last message, so applyPromptCaching wraps it into a single
    // cache-marked text block — check the text, not raw string equality.
    const userTurn = capturedStreamArgs!.messages!.find((m) => {
      const text = typeof m.content === 'string' ? m.content : (m.content as { text?: string }[])[0]?.text
      return text === 'My idea is a cafe app'
    })
    expect(userTurn).toBeDefined() // unprefixed, byte-identical to single-maker behavior
    expect(buildSystemPromptParts).toHaveBeenCalledWith(
      expect.objectContaining({ participants: undefined })
    )
  })

  it('keeps the solo framing when the only sender is a maker member (#247)', async () => {
    queryResults.messages = [
      {
        id: 'm1',
        data: () => ({
          role: 'user',
          content: 'My idea is a cafe app',
          sender_email: 'maria@example.com',
          sender_display_name: 'Maria',
          created_at: '2026-01-01T00:01:00Z',
        }),
      },
    ]
    queryResults.project_members = [
      { id: 'pm1', data: () => ({ email: 'maria@example.com', role: 'maker', brief_role: 'originator' }) },
      { id: 'pm2', data: () => ({ email: 'nico@example.com', role: 'owner', brief_role: 'reviewer' }) },
    ]

    const res = await POST(makeRequest({ session_id: 's1', content: 'more' }))
    await readSSE(res)

    const contents = capturedStreamArgs!.messages!.map((m) =>
      typeof m.content === 'string' ? m.content : (m.content as { text?: string }[]).map((b) => b.text).join('')
    )
    expect(contents).toContain('My idea is a cafe app')
    expect(buildSystemPromptParts).toHaveBeenCalledWith(expect.objectContaining({ participants: undefined }))
  })

  it('uses the roster framing when the only sender is a builder-side member (#247)', async () => {
    queryResults.messages = [
      {
        id: 'm1',
        data: () => ({
          role: 'user',
          content: 'Ask her about pickup times',
          sender_email: 'nico@example.com',
          sender_display_name: 'Nico',
          created_at: '2026-01-01T00:01:00Z',
        }),
      },
    ]
    queryResults.project_members = [
      { id: 'pm1', data: () => ({ email: 'maria@example.com', role: 'maker', brief_role: 'originator' }) },
      { id: 'pm2', data: () => ({ email: 'nico@example.com', role: 'owner', brief_role: 'reviewer' }) },
    ]

    const res = await POST(makeRequest({ session_id: 's1', content: 'more' }))
    await readSSE(res)

    const contents = capturedStreamArgs!.messages!.map((m) =>
      typeof m.content === 'string' ? m.content : (m.content as { text?: string }[]).map((b) => b.text).join('')
    )
    expect(contents).toContain('Nico: Ask her about pickup times')
    expect(buildSystemPromptParts).toHaveBeenCalledWith(
      expect.objectContaining({ participants: [{ name: 'Nico', brief_role: 'reviewer', builder: true }] })
    )
  })

  // #306: a builder signed in with their row's second address is still a builder.
  it("labels a builder who posts from their row's second address as Builder", async () => {
    queryResults.messages = [
      {
        id: 'm1',
        data: () => ({
          role: 'user',
          content: 'Ask her about pickup times',
          sender_email: 'nico@gmail.com',
          sender_display_name: 'Nico',
          created_at: '2026-01-01T00:01:00Z',
        }),
      },
    ]
    queryResults.project_members = [
      { id: 'pm1', data: () => ({ email: 'maria@example.com', role: 'maker', brief_role: 'originator' }) },
      {
        id: 'pm2',
        data: () => ({
          email: 'nico@example.com',
          also_signs_in_as: 'nico@gmail.com',
          role: 'owner',
          brief_role: 'reviewer',
        }),
      },
    ]

    const res = await POST(makeRequest({ session_id: 's1', content: 'more' }))
    await readSSE(res)

    const contents = capturedStreamArgs!.messages!.map((m) =>
      typeof m.content === 'string' ? m.content : (m.content as { text?: string }[]).map((b) => b.text).join('')
    )
    expect(contents).toContain('Nico: Ask her about pickup times')
    expect(buildSystemPromptParts).toHaveBeenCalledWith(
      expect.objectContaining({ participants: [{ name: 'Nico', brief_role: 'reviewer', builder: true }] })
    )
  })

  it('name-prefixes each user turn when 2+ humans have posted', async () => {
    queryResults.messages = [
      { id: 'm1', data: () => ({ role: 'agent', content: 'Welcome!', created_at: '2026-01-01T00:00:00Z' }) },
      {
        id: 'm2',
        data: () => ({
          role: 'user',
          content: 'I want a cafe app',
          sender_email: 'maria@example.com',
          sender_display_name: 'Maria',
          created_at: '2026-01-01T00:01:00Z',
        }),
      },
      {
        id: 'm3',
        data: () => ({
          role: 'user',
          content: 'and online ordering',
          sender_email: 'tom@example.com',
          sender_display_name: 'Tom',
          created_at: '2026-01-01T00:02:00Z',
        }),
      },
    ]
    queryResults.project_members = [
      { id: 'pm1', data: () => ({ email: 'maria@example.com', brief_role: 'originator' }) },
      { id: 'pm2', data: () => ({ email: 'tom@example.com', brief_role: 'contributor' }) },
    ]

    const res = await POST(makeRequest({ session_id: 's1', content: 'more' }))
    await readSSE(res)

    // Tom's turn is the last message, so applyPromptCaching wraps it into a
    // cache-marked text block rather than leaving it a plain string.
    const contents = capturedStreamArgs!.messages!.map((m) =>
      typeof m.content === 'string'
        ? m.content
        : (m.content as { text?: string }[]).map((b) => b.text).join('')
    )
    expect(contents).toContain('Maria: I want a cafe app')
    expect(contents).toContain('Tom: and online ordering')
  })

  const briefDoc = { id: 'brief-1', data: () => ({ content: { problem: 'p' }, version: 1 }) }
  const noteDoc = {
    id: 'n1',
    data: () => ({
      session_id: 's0', created_at: '2026-10-28T20:00:00Z', folded_at: null, text: 'NOTE TEXT',
      decisions: [], risks_added: [], risks_resolved: [], lock_reversals: [],
    }),
  }

  it('passes unfolded notes to the system prompt when the brief has them (#229)', async () => {
    queryResults.briefs = [briefDoc]
    noteDocs = [noteDoc]
    await POST(makeRequest({ session_id: 's1', content: 'hi' }))
    expect(buildSystemPromptParts).toHaveBeenCalledWith(
      expect.objectContaining({ unfoldedNotes: [expect.objectContaining({ id: 'n1', text: 'NOTE TEXT' })] })
    )
  })

  it('still answers the turn when the notes read fails (#229)', async () => {
    queryResults.briefs = [briefDoc]
    notesMode = 'fail'
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await POST(makeRequest({ session_id: 's1', content: 'hi' }))
    await res.text()
    expect(res.status).toBe(200)
    expect(buildSystemPromptParts).toHaveBeenCalledWith(expect.objectContaining({ unfoldedNotes: [] }))
    errSpy.mockRestore()
  })

  it('summarises earlier sessions into previousConversations for the system prompt', async () => {
    // Two non-archived sessions before the current one (s1 is third); the
    // messages mock answers every session query with the same two messages.
    queryResults.sessions = [
      { id: 'old-1', data: () => ({ created_at: '2026-10-01T00:00:00Z' }) },
      { id: 'old-2', data: () => ({ created_at: '2026-10-05T00:00:00Z' }) },
      { id: 's1', data: () => ({ created_at: '2026-10-10T00:00:00Z' }) },
    ]
    queryResults.messages = [
      { id: 'm1', data: () => ({ role: 'user', content: 'hello', created_at: '2026-10-01T16:00:00Z' }) },
      { id: 'm2', data: () => ({ role: 'agent', content: 'Welcome back. Where were we?', created_at: '2026-10-01T16:01:00Z' }) },
    ]

    await POST(makeRequest({ session_id: 's1', content: 'more' }))

    expect(buildSystemPromptParts).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionNumber: 3,
        previousConversations: [
          { number: 1, dateRange: 'Oct 1, 2026', messageCount: 2, lastAgentMessage: 'Welcome back. Where were we?', lastMessageAt: '2026-10-01T16:01:00Z' },
          { number: 2, dateRange: 'Oct 1, 2026', messageCount: 2, lastAgentMessage: 'Welcome back. Where were we?', lastMessageAt: '2026-10-01T16:01:00Z' },
        ],
      })
    )
  })

  it('passes a participant roster (name + brief_role) to the system prompt when multi-human', async () => {
    queryResults.messages = [
      {
        id: 'm1',
        data: () => ({
          role: 'user',
          content: 'a',
          sender_email: 'maria@example.com',
          sender_display_name: 'Maria',
          created_at: '2026-01-01T00:01:00Z',
        }),
      },
      {
        id: 'm2',
        data: () => ({
          role: 'user',
          content: 'b',
          sender_email: 'tom@example.com',
          sender_display_name: 'Tom',
          created_at: '2026-01-01T00:02:00Z',
        }),
      },
    ]
    queryResults.project_members = [
      { id: 'pm1', data: () => ({ email: 'maria@example.com', brief_role: 'originator' }) },
      { id: 'pm2', data: () => ({ email: 'tom@example.com', brief_role: 'contributor' }) },
    ]

    await POST(makeRequest({ session_id: 's1', content: 'more' }))

    expect(buildSystemPromptParts).toHaveBeenCalledWith(
      expect.objectContaining({
        participants: [
          { name: 'Maria', brief_role: 'originator' },
          { name: 'Tom', brief_role: 'contributor' },
        ],
      })
    )
  })
})
