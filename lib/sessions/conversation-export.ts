// The text of one conversation for a prod read script (scripts/read-conversation.ts):
// its messages with who and when, the brief notes made from it, and the notes
// written from email alone during its stretch. The text holds the maker's
// words, so the script writes it only to a git-ignored file.
import { excludeArchived } from '@/lib/sessions/active'

export type ExportSession = { id: string; created_at: string; status?: string | null }
export type ExportMessage = {
  created_at: string
  role: string
  content: string
  kind?: string | null
  sender_side?: string | null
}
// A briefs/{id}/notes document with its id; other fields pass through.
export type ExportNote = {
  id: string
  created_at: string
  session_id?: string | null
  [field: string]: unknown
}

// A record with no created_at (an old document) counts as an empty string, so it sorts first.
const byCreatedAt = <T extends { created_at: string }>(list: T[]): T[] =>
  [...list].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))

// Conversation n (1 is the first) among the non-archived sessions by created_at.
// `next` is the conversation after it, or null for the latest. Null when there
// is no conversation n.
export function conversationByNumber<T extends ExportSession>(
  sessions: T[],
  n: number
): { session: T; next: T | null; total: number } | null {
  const ordered = byCreatedAt(excludeArchived(sessions))
  if (!Number.isInteger(n) || n < 1 || n > ordered.length) return null
  return { session: ordered[n - 1], next: ordered[n] ?? null, total: ordered.length }
}

// own: notes whose session_id is this conversation's. unattached: notes with no
// session_id (a stretch of email only) created from this conversation's start
// up to the next one's start. Both oldest first.
export function notesForConversation<T extends ExportNote>(
  notes: T[],
  session: ExportSession,
  next: ExportSession | null
): { own: T[]; unattached: T[] } {
  const own = notes.filter((note) => note.session_id === session.id)
  const unattached = notes.filter(
    (note) =>
      !note.session_id &&
      note.created_at >= session.created_at &&
      (next === null || note.created_at < next.created_at)
  )
  return { own: byCreatedAt(own), unattached: byCreatedAt(unattached) }
}

function whoWrote(message: ExportMessage): string {
  const builder = message.sender_side === 'builder'
  if (message.role === 'user') return builder ? 'Builder' : 'maker'
  if (message.role === 'agent') return builder ? 'Sam (to builder)' : 'Sam'
  return message.role
}

// The note fields worth reading beside its text. Sender names, addresses,
// email_ids and email_sources are left out on purpose.
const NOTE_LIST_FIELDS = [
  'decisions',
  'risks_added',
  'risks_resolved',
  'lock_reversals',
  'thumbs_down',
  'reports_decided',
]

function noteLines(note: ExportNote): string[] {
  const lines = [
    `=== note ${note.id}  created ${note.created_at}  folded ${note.folded_at ?? '-'}  made from ${note.made_from ?? '-'}`,
    String(note.text ?? ''),
  ]
  const fields: Record<string, unknown> = {}
  for (const name of NOTE_LIST_FIELDS) {
    const value = note[name]
    if (Array.isArray(value) && value.length > 0) fields[name] = value
  }
  if (Object.keys(fields).length > 0) lines.push(JSON.stringify(fields, null, 2))
  return lines
}

export function conversationFileText(input: {
  slug: string
  number: number
  total: number
  session: ExportSession
  messages: ExportMessage[]
  notes: { own: ExportNote[]; unattached: ExportNote[] }
}): string {
  const { slug, number, total, session, notes } = input
  const messages = byCreatedAt(input.messages)
  const lines: string[] = [
    `Conversation ${number} of ${total}, ${slug}`,
    `session ${session.id}  started ${session.created_at}  status ${session.status ?? '-'}`,
    `messages: ${messages.length}  notes: ${notes.own.length}  email-only notes in this stretch: ${notes.unattached.length}`,
  ]
  for (const message of messages) {
    const kind = message.kind ? `  kind=${message.kind}` : ''
    lines.push('', `--- ${message.created_at}  ${whoWrote(message)}${kind}`, message.content)
  }
  for (const note of notes.own) lines.push('', ...noteLines(note))
  if (notes.unattached.length > 0) {
    lines.push('', 'Email-only notes written during this conversation:')
    for (const note of notes.unattached) lines.push('', ...noteLines(note))
  }
  return lines.join('\n') + '\n'
}
