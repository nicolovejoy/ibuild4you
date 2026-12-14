import { describe, expect, it } from 'vitest'
import { conversationByNumber, conversationFileText, notesForConversation } from '@/lib/sessions/conversation-export'

const sessions = [
  { id: 's3', created_at: '2026-12-03T00:00:00.000Z', status: 'active' },
  { id: 's1', created_at: '2026-12-01T00:00:00.000Z', status: 'completed' },
  { id: 'gone', created_at: '2026-12-02T00:00:00.000Z', status: 'archived' },
  { id: 's2', created_at: '2026-12-02T12:00:00.000Z' },
]

describe('conversationByNumber', () => {
  it('counts non-archived sessions in created order', () => {
    expect(conversationByNumber(sessions, 2)).toEqual({ session: sessions[3], next: sessions[0], total: 3 })
    expect(conversationByNumber(sessions, 3)).toEqual({ session: sessions[0], next: null, total: 3 })
  })
  it('answers null for a number that does not exist', () => {
    for (const n of [0, 4, -1, 1.5, Number.NaN]) expect(conversationByNumber(sessions, n)).toBeNull()
    expect(conversationByNumber([], 1)).toBeNull()
  })
})

describe('notesForConversation', () => {
  const notes = [
    { id: 'b', created_at: '2026-12-02T15:00:00.000Z', session_id: 's2' },
    { id: 'a', created_at: '2026-12-02T13:00:00.000Z', session_id: 's2' },
    { id: 'other', created_at: '2026-12-02T14:00:00.000Z', session_id: 's1' },
    { id: 'mail', created_at: '2026-12-02T16:00:00.000Z', session_id: null },
    { id: 'early', created_at: '2026-12-02T11:00:00.000Z' },
    { id: 'late', created_at: '2026-12-03T00:00:00.000Z', session_id: null },
  ]
  it('takes the notes of the session, and email-only notes inside its stretch', () => {
    const picked = notesForConversation(notes, sessions[3], sessions[0])
    expect(picked.own.map((n) => n.id)).toEqual(['a', 'b'])
    expect(picked.unattached.map((n) => n.id)).toEqual(['mail'])
  })
  it('has no upper bound for the latest conversation', () => {
    const picked = notesForConversation(notes, sessions[0], null)
    expect(picked.unattached.map((n) => n.id)).toEqual(['late'])
  })
})

describe('conversationFileText', () => {
  const text = conversationFileText({
    slug: 'a-slug',
    number: 2,
    total: 3,
    session: sessions[3],
    messages: [
      { created_at: '2026-12-02T12:02:00.000Z', role: 'user', content: 'Second line' },
      { created_at: '2026-12-02T12:01:00.000Z', role: 'agent', content: 'Welcome', kind: 'welcome' },
      { created_at: '2026-12-02T12:03:00.000Z', role: 'user', content: 'From the builder', sender_side: 'builder' },
    ],
    notes: {
      own: [{
        id: 'a', created_at: '2026-12-02T13:00:00.000Z', session_id: 's2', folded_at: null, made_from: 'chat',
        text: 'The note text', decisions: [{ topic: 'T', decision: 'D' }], risks_added: [],
        email_sources: [{ from_name: 'A Name', from_role: 'maker', received_at: 'x' }],
      }],
      unattached: [],
    },
  })

  it('heads the file and orders the messages by time', () => {
    expect(text.startsWith('Conversation 2 of 3, a-slug\n')).toBe(true)
    expect(text).toContain('session s2  started 2026-12-02T12:00:00.000Z  status -')
    expect(text).toContain('messages: 3  notes: 1  email-only notes in this stretch: 0')
    expect(text.indexOf('Welcome')).toBeLessThan(text.indexOf('Second line'))
    expect(text).toContain('--- 2026-12-02T12:01:00.000Z  Sam  kind=welcome\nWelcome')
    expect(text).toContain('--- 2026-12-02T12:02:00.000Z  maker\nSecond line')
    expect(text).toContain('--- 2026-12-02T12:03:00.000Z  Builder\nFrom the builder')
  })

  it('writes a note with its text and non-empty lists, and no names', () => {
    expect(text).toContain('=== note a  created 2026-12-02T13:00:00.000Z  folded -  made from chat\nThe note text')
    expect(text).toContain('"topic": "T"')
    expect(text).not.toContain('risks_added')
    expect(text).not.toContain('A Name')
    expect(text).not.toContain('Email-only notes written during this conversation:')
  })
})

describe('a record with no created_at', () => {
  const none = (id: string) => ({ id }) as unknown as { id: string; created_at: string }
  it('does not throw when sorting sessions, messages or notes, and sorts the missing one first', () => {
    const list = conversationByNumber([sessions[1], none('nodate')], 1)
    expect(list?.session.id).toBe('nodate')

    const message = { role: 'user', content: 'No date line' } as unknown as Parameters<typeof conversationFileText>[0]['messages'][number]
    const text = conversationFileText({
      slug: 's',
      number: 1,
      total: 1,
      session: sessions[1],
      messages: [{ created_at: '2026-12-01T00:00:00.000Z', role: 'user', content: 'Dated line' }, message],
      notes: { own: [], unattached: [] },
    })
    expect(text.indexOf('No date line')).toBeLessThan(text.indexOf('Dated line'))

    const notes = notesForConversation(
      [
        { id: 'a', created_at: '2026-12-02T00:00:00.000Z', session_id: 's2' },
        { ...none('b'), session_id: 's2' },
      ],
      sessions[3],
      null
    )
    expect(notes.own.map((note) => note.id)).toEqual(['b', 'a'])
  })
})
