// Per-conversation note writer (#229). Replaces the whole-brief regen: after a
// conversation goes idle, the model writes a short note of what the new
// messages added or changed, stored at briefs/{briefId}/notes. The brief itself
// is left alone, except for one automatic edit: an explicitly confirmed
// reversal of a locked decision marks that decision `contested` (#197) so the
// Contested badge and Sam's "don't reopen" behaviour don't wait for a paste.
//
// Where it starts: projects.notes_through_at (created_at of the newest message,
// or received_at of the newest email, a note has covered), else the live
// brief's updated_at (the old regen already covered everything before it),
// else the very beginning.
//
// Email-in: emails members sent to the project's address (project_emails) join
// the chat messages as one stream ordered by time. Each email is first read
// (lib/email-in/reading.ts): typed lines are kept, each quoted message with
// something new in it is kept and credited by code to its author (held lines
// around the new ones come back as context), a message the app already holds
// in full is dropped, and an email that repeats an earlier one from the same
// sender is left out whole.

import Anthropic from '@anthropic-ai/sdk'
import type {
  BriefContent,
  BriefDecision,
  BriefNote,
  BriefNoteSource,
  BriefNoteLockReversal,
  BriefNoteReportDecided,
  BriefNoteThumbsDown,
  ProjectEmail,
} from '@/lib/types'
import {
  BRIEF_MODEL,
  BRIEF_TEMPERATURE,
  EMAIL_CONTEXT_CHAR_LIMIT,
  EMAIL_WINDOW_CHAR_LIMIT,
  NOTE_MAX_TOKENS,
} from '@/lib/agent/constants'
import {
  NOTE_SYSTEM_PROMPT,
  buildNoteUserContent,
  formatEmail,
  type Message as NoteTurn,
  type NoteOpenReport,
} from '@/lib/agent/note-prompt'
import { senderLabel } from '@/lib/agent/prototype-feedback'
import { logAnthropicCall } from '@/lib/observability/anthropic'
import { addNote, isEmptyNote, listUnfoldedNotes } from '@/lib/api/brief-notes'
import { upsertBrief } from '@/lib/api/briefs'
import { closeDecidedReports } from '@/lib/api/close-reports'
import { fetchPrototypeFeedback } from '@/lib/api/prototype-feedback'
import { contestFor, normalizeDecisionText, topicKey } from '@/lib/api/brief-merge'
import { normalizeResolvedRisks, normalizeRisks } from '@/lib/brief/risks'
import { isArchivedSession } from '@/lib/sessions/active'
import { isBuilderSideRole } from '@/lib/roles/member-role'
import { rowAddresses } from '@/lib/members/sign-in-address'
import { listProjectEmails } from '@/lib/email-in/store'
import { emailAddressesOf, emailProjectOf, loadSenderMembers, withAliasRows } from '@/lib/email-in/members'
import {
  readProjectEmails,
  readingSize,
  type EmailReading,
  type ReadingLine,
  type ReadingQuote,
} from '@/lib/email-in/reading'

// How many messages before the first new one go in as continuity context.
const EARLIER_CONTEXT_COUNT = 6

// How much of a 👎 reply the note quotes.
const THUMBS_DOWN_EXCERPT_LENGTH = 160

export const EMPTY_BRIEF: BriefContent = {
  problem: '',
  target_users: '',
  features: [],
  constraints: '',
  additional_context: '',
  decisions: [],
  open_risks: [],
}

// Tools are part of the cached prefix (tools → system), so changing this
// schema invalidates the system-prompt cache. Don't tweak casually. (The one
// cache write from adding nothing_new was accepted for #276; the one from
// adding reports_decided, together with the new system prompt text, for the
// note writer closing reports.)
const WRITE_NOTE_TOOL = {
  name: 'write_note',
  description:
    'Save a short note of what this conversation added or changed relative to the brief.',
  input_schema: {
    type: 'object' as const,
    properties: {
      text: { type: 'string' },
      // True when the stretch added nothing relevant to the brief. Never stored.
      nothing_new: { type: 'boolean' },
      decisions: {
        type: 'array',
        items: {
          type: 'object',
          properties: { topic: { type: 'string' }, decision: { type: 'string' } },
          required: ['topic', 'decision'],
        },
      },
      risks_added: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            owner: { type: 'string', enum: ['maker', 'builder'] },
          },
          required: ['text'],
        },
      },
      risks_resolved: {
        type: 'array',
        items: {
          type: 'object',
          properties: { text: { type: 'string' }, resolution: { type: 'string' } },
          required: ['text', 'resolution'],
        },
      },
      lock_reversals: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            topic: { type: 'string' },
            proposed: { type: 'string' },
            reason: { type: 'string' },
          },
          required: ['topic', 'proposed', 'reason'],
        },
      },
      // Open reports the maker decided on, by the R1..Rn ref the prompt gave.
      // Code maps the ref back to the report; the model never sees an id.
      reports_decided: {
        type: 'array',
        items: {
          type: 'object',
          properties: { ref: { type: 'string' }, decision: { type: 'string' } },
          required: ['ref', 'decision'],
        },
      },
    },
    required: [
      'text',
      'nothing_new',
      'decisions',
      'risks_added',
      'risks_resolved',
      'lock_reversals',
      'reports_decided',
    ],
  },
}

type Msg = {
  role: string
  content: string
  created_at: string
  session_id: string
  builder?: boolean
  // The maker's 👎 on an agent reply. Read by code only; the prompt builder
  // never sees it.
  thumbsDown?: { reason: string | null }
}

// Sam's 👎 replies among the new messages, as note entries: a short excerpt
// (whitespace collapsed) and the maker's reason when they gave one.
function thumbsDownEntries(messages: Msg[]): BriefNoteThumbsDown[] {
  return messages
    .filter((m) => m.thumbsDown)
    .map((m) => {
      const flat = (m.content ?? '').replace(/\s+/g, ' ').trim()
      const excerpt =
        flat.length > THUMBS_DOWN_EXCERPT_LENGTH ? `${flat.slice(0, THUMBS_DOWN_EXCERPT_LENGTH)}…` : flat
      const reason = m.thumbsDown!.reason
      return reason ? { excerpt, reason } : { excerpt }
    })
}

// The stream the note writer reads: chat messages and emails, oldest first.
// `at` is a message's created_at or an email's received_at, as stored.
type EmailItem = {
  kind: 'email'
  at: string
  email: ProjectEmail
  typed: string
  quotes: ReadingQuote[]
}
type StreamItem = { kind: 'message'; at: string; msg: Msg } | EmailItem

// Marks where an email too long for one note was cut.
const CUT_MARK = '[cut here]'

// A reading as a stream item. A repeat, or an email whose every quoted line
// the app already holds and that typed nothing, has no text left: it is
// covered without being shown.
const toEmailItem = (reading: EmailReading): EmailItem => ({
  kind: 'email',
  at: reading.email.received_at,
  email: reading.email,
  typed: reading.typed,
  quotes: reading.quotes,
})

// Merge the two time-ordered lists. Each keeps its own order; on equal
// timestamps the chat message comes first.
function mergeStream(messages: Msg[], emails: EmailItem[]): StreamItem[] {
  const out: StreamItem[] = []
  let e = 0
  for (const msg of messages) {
    while (e < emails.length && emails[e].at < msg.created_at) out.push(emails[e++])
    out.push({ kind: 'message', at: msg.created_at, msg })
  }
  while (e < emails.length) out.push(emails[e++])
  return out
}

const hasText = (item: StreamItem) =>
  item.kind === 'message' || item.typed !== '' || item.quotes.length > 0

// Cut to at most n UTF-16 units without splitting an emoji's surrogate pair.
function cutTo(s: string, n: number): string {
  const cut = s.slice(0, n)
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

// The size of an email as the prompt shows it (#284): the characters of its
// turn as buildNoteUserContent writes it, so the label line, the tags around
// each run of lines, each quote's written_by and header, and the `> ` put in
// front of a turn label all count, not only the text of the lines. An email
// with no text is covered without being shown, so its size is 0. The blank
// line that joins one turn to the next is not counted. Both limits
// (EMAIL_WINDOW_CHAR_LIMIT, EMAIL_CONTEXT_CHAR_LIMIT) are in these units.
const emailSize = (item: EmailItem) => (hasText(item) ? formatEmail(emailTurn(item)).length : 0)

const CUT_LINE: ReadingLine = { text: CUT_MARK, kind: 'new', by: null }

// An email cut so that it is shown in at most `limit` characters, counted as
// emailSize counts them; an email within the limit is returned as it is. Used
// for a window email longer than the window limit alone, and for every email
// shown as earlier context.
//
// The tags and labels depend on what is kept, so the room for text is found by
// trial: the most characters of text (see cutEmailText) for which the email as
// shown still fits, by binary search. The rendered size nearly but not strictly
// grows with the text: closeOpenEnd escapes a `<` only at the very end of a
// line, so a quote line `a<b` renders longer at room 2 (`a&lt;`, 5 characters)
// than at room 3 (`a<b`, 3). The search only ever returns a room it measured
// as fitting (or 0, where only the mark is left), so the result never exceeds
// the limit and can at worst leave out a few characters that would have fitted.
function cutEmail(item: EmailItem, limit: number): EmailItem {
  if (emailSize(item) <= limit) return item
  let fits = 0
  let tooBig = readingSize(item) // keeps all the text: measured above as not fitting
  while (tooBig - fits > 1) {
    const room = Math.floor((fits + tooBig) / 2)
    if (emailSize(cutEmailText(item, room)) <= limit) fits = room
    else tooBig = room
  }
  return cutEmailText(item, fits)
}

// An email cut to at most `limit` characters of text, counted by readingSize:
// the typed text plus every quote line, context lines included, with no tags
// or labels. Typed text is kept first; when it alone passes the limit it is cut
// and ends with CUT_MARK, and no quote is kept. Otherwise quote lines are kept
// in order while they fit, and the line that passes the limit is cut (dropped
// when nothing of it fits). A quote with no non-blank line kept is dropped
// whole, never shown as a credited header with nothing under it, and so is
// every later quote. CUT_MARK ends the last part kept: a CUT_MARK line on the
// last kept quote, or the typed text when no quote is kept.
function cutEmailText(item: EmailItem, limit: number): EmailItem {
  if (readingSize(item) <= limit) return item
  if (item.typed.length > limit) {
    return { ...item, typed: `${cutTo(item.typed, limit)}\n${CUT_MARK}`, quotes: [] }
  }
  let room = limit - item.typed.length
  const quotes: ReadingQuote[] = []
  for (const quote of item.quotes) {
    const lines: ReadingLine[] = []
    for (const line of quote.lines) {
      if (line.text.length <= room) {
        lines.push(line)
        room -= line.text.length
        continue
      }
      const kept = cutTo(line.text, room)
      if (kept) lines.push({ ...line, text: kept })
      if (lines.some((l) => l.text !== '')) {
        quotes.push({ ...quote, lines: [...lines, CUT_LINE] })
        return { ...item, quotes }
      }
      // Nothing of this quote fits: the mark goes on what came before it.
      const last = quotes.pop()
      if (last) {
        return { ...item, quotes: [...quotes, { ...last, lines: [...last.lines, CUT_LINE] }] }
      }
      return { ...item, typed: item.typed ? `${item.typed}\n${CUT_MARK}` : CUT_MARK, quotes: [] }
    }
    quotes.push(quote)
  }
  // Not reached: an email over the limit passes it on some line.
  return { ...item, quotes }
}

// This note's window: the longest prefix of the new items whose emails are
// shown in at most EMAIL_WINDOW_CHAR_LIMIT characters, counted by emailSize
// (chat adds nothing to the sum). It stops before the email that would pass the
// limit, and the rest waits for the next run. An email that passes the limit alone is cut instead,
// so it cannot hold the stream back. Never empty when `items` is not.
//
// The window never ends between two items with the same timestamp: the next
// run starts after notes_through_at, the last covered item's timestamp, so the
// second of the pair would never be read. A stop inside such a run moves back
// to where the run starts; when the run is the whole window, the window takes
// the rest of the run instead (each email in it cut as above when it passes
// the limit alone).
function takeWindow(items: StreamItem[]): { window: StreamItem[]; truncated: boolean } {
  const window: StreamItem[] = []
  let used = 0
  let truncated = false
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (item.kind === 'email') {
      const size = emailSize(item)
      if (used + size > EMAIL_WINDOW_CHAR_LIMIT) {
        if (used > 0) {
          let runStart = window.length
          while (runStart > 0 && window[runStart - 1].at === item.at) runStart--
          if (runStart > 0) return { window: window.slice(0, runStart), truncated }
          let runEnd = i
          while (runEnd < items.length && items[runEnd].at === item.at) runEnd++
          for (const rest of items.slice(i, runEnd)) {
            if (rest.kind === 'email' && emailSize(rest) > EMAIL_WINDOW_CHAR_LIMIT) {
              window.push(cutEmail(rest, EMAIL_WINDOW_CHAR_LIMIT))
              truncated = true
            } else {
              window.push(rest)
            }
          }
          return { window, truncated }
        }
        window.push(cutEmail(item, EMAIL_WINDOW_CHAR_LIMIT))
        truncated = true
        used = EMAIL_WINDOW_CHAR_LIMIT
        continue
      }
      used += size
    }
    window.push(item)
  }
  return { window, truncated }
}

const PACIFIC_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' })

// An email as the prompt builder takes it. Its day is the Pacific calendar date
// it was received (en-CA formats as YYYY-MM-DD).
function emailTurn(item: EmailItem): NonNullable<NoteTurn['email']> {
  return {
    role: item.email.from_role,
    name: item.email.from_name,
    day: PACIFIC_DAY.format(new Date(item.email.received_at)),
    typed: item.typed,
    quotes: item.quotes,
  }
}

// A stream item as the prompt builder takes it.
function toTurn(item: StreamItem): NoteTurn {
  if (item.kind === 'message') return item.msg
  return { role: 'email', content: '', email: emailTurn(item) }
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

// Coerce the model's tool input into a note body. Anything malformed is dropped.
// `canReverseLocks` is false for a window with no maker chat turn: a lock
// reversal contests the live brief without a paste, so it needs the maker's own
// words, never an email or a Builder line alone. Such reversals are cleared
// here, before the nothing_new check, so they do not count as structured content.
// `canDecideReports` is the same rule for reports_decided: closing a report
// needs the maker's own words (a maker chat turn or a maker email), never a
// Builder line or outside-project email alone. `refToId` maps the R1..Rn refs
// the prompt showed to feedback ids; an unknown ref, an empty decision and a
// repeated ref are dropped.
function coerceNote(
  raw: Record<string, unknown>,
  canReverseLocks: boolean,
  canDecideReports: boolean,
  refToId: Map<string, string>,
  projectId: string
) {
  const decisions = Array.isArray(raw.decisions)
    ? raw.decisions
        .filter(
          (d): d is { topic: string; decision: string } =>
            !!d &&
            nonEmpty((d as Record<string, unknown>).topic) &&
            nonEmpty((d as Record<string, unknown>).decision)
        )
        .map((d) => ({ topic: d.topic.trim(), decision: d.decision.trim() }))
    : []
  const lock_reversals: BriefNoteLockReversal[] = canReverseLocks && Array.isArray(raw.lock_reversals)
    ? raw.lock_reversals
        .filter((r): r is BriefNoteLockReversal => {
          const o = r as Record<string, unknown>
          return !!o && nonEmpty(o.topic) && nonEmpty(o.proposed) && nonEmpty(o.reason)
        })
        .map((r) => ({
          topic: r.topic.trim(),
          proposed: r.proposed.trim(),
          reason: r.reason.trim(),
        }))
    : []
  const reports_decided: BriefNoteReportDecided[] = []
  if (canDecideReports && Array.isArray(raw.reports_decided)) {
    const seen = new Set<string>()
    for (const r of raw.reports_decided as Array<Record<string, unknown> | null>) {
      if (!r || typeof r.ref !== 'string') continue
      const ref = r.ref.trim()
      const feedbackId = refToId.get(ref)
      if (!feedbackId) {
        // The ref only, never the decision text.
        console.log(JSON.stringify({ event: 'brief.note_report_ref_unknown', project_id: projectId, ref }))
        continue
      }
      if (!nonEmpty(r.decision) || seen.has(feedbackId)) continue
      seen.add(feedbackId)
      reports_decided.push({ feedback_id: feedbackId, decision: r.decision.trim() })
    }
  }
  const risks_added = normalizeRisks(raw.risks_added)
  const risks_resolved = normalizeResolvedRisks(raw.risks_resolved)
  // nothing_new can only drop text, never structured content: a wrong `true`
  // costs a few sentences, never a decision or a risk. It is not stored.
  const structured =
    decisions.length > 0 ||
    risks_added.length > 0 ||
    risks_resolved.length > 0 ||
    lock_reversals.length > 0 ||
    reports_decided.length > 0
  const dropText = raw.nothing_new === true && !structured
  return {
    text: !dropText && typeof raw.text === 'string' ? raw.text.trim() : '',
    decisions,
    risks_added,
    risks_resolved,
    lock_reversals,
    reports_decided,
  }
}

// Apply lock reversals to the live decisions: set `contested` on a matching
// locked decision, unless the builder already dismissed the same proposal or
// it proposes the current text. Returns null when nothing changed.
function applyLockReversals(
  decisions: BriefDecision[],
  reversals: BriefNoteLockReversal[]
): BriefDecision[] | null {
  let changed = false
  const out = decisions.map((d) => {
    if (!d.locked) return d
    const r = reversals.find((x) => x.topic.trim().toLowerCase() === topicKey(d))
    if (!r) return d
    const proposed = normalizeDecisionText(r.proposed)
    if (d.contest_dismissed && normalizeDecisionText(d.contest_dismissed.proposed) === proposed)
      return d
    if (normalizeDecisionText(d.decision) === proposed) return d
    const contested = contestFor(true, { proposed: r.proposed, reason: r.reason })
    if (!contested) return d
    if (
      d.contested &&
      d.contested.proposed === contested.proposed &&
      d.contested.reason === contested.reason
    )
      return d
    changed = true
    return { ...d, contested }
  })
  return changed ? out : null
}

export async function writeNoteForProject(
  db: FirebaseFirestore.Firestore,
  projectId: string
): Promise<{ note_id: string | null; covered: number; through: string }> {
  const projectRef = db.collection('projects').doc(projectId)
  const projectSnap = await projectRef.get()
  const notesThroughAt = projectSnap.data()?.notes_through_at as string | null | undefined

  const briefSnap = await db
    .collection('briefs')
    .where('project_id', '==', projectId)
    .orderBy('version', 'desc')
    .limit(1)
    .get()
  const briefDoc = briefSnap.empty ? null : briefSnap.docs[0]
  const start: string | null =
    notesThroughAt || ((briefDoc?.data().updated_at as string | undefined) ?? null)

  // Owner/builder senders (#245): their turns are labelled Builder so the note
  // never records them as the maker's words. Same member lookup as the chat
  // roster; a sender with no member row stays User, as today.
  const membersSnap = await db.collection('project_members').where('project_id', '==', projectId).get()
  // A row's second address (#306) is that member too.
  const builderEmails = new Set(
    membersSnap.docs.filter((d) => isBuilderSideRole(d.data().role)).flatMap((d) => rowAddresses(d.data()))
  )

  // Every message on the project, across all sessions, oldest first.
  const sessionsSnap = await db
    .collection('sessions')
    .where('project_id', '==', projectId)
    .orderBy('created_at', 'asc')
    .get()
  const sessionOrder = new Map<string, number>()
  const archived = new Set<string>()
  const all: Msg[] = []
  sessionsSnap.docs.forEach((s, i) => {
    sessionOrder.set(s.id, i)
    if (isArchivedSession(s.data())) archived.add(s.id)
  })
  for (const s of sessionsSnap.docs) {
    const msgSnap = await db
      .collection('messages')
      .where('session_id', '==', s.id)
      .orderBy('created_at', 'asc')
      .get()
    for (const m of msgSnap.docs) {
      const d = m.data()
      all.push({
        role: d.role as string,
        content: d.content as string,
        created_at: (d.created_at as string) ?? '',
        session_id: s.id,
        ...(d.role === 'user' && builderEmails.has(d.sender_email as string) ? { builder: true } : {}),
        ...(d.role === 'agent' && d.rating === 'down'
          ? { thumbsDown: { reason: (d.rating_reason as string | null | undefined) ?? null } }
          : {}),
      })
    }
  }
  all.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))

  // Chat and email as one stream. `start` compares the same way for both, so
  // an item stamped exactly at notes_through_at is never read twice.
  // The same members as the inbound sender check reads them, names resolved:
  // code credits each quoted message in an email to one of them, or to no one.
  // An address in a quote header that Garm knows as a member's alias counts as
  // that member (at most ALIAS_LOOKUP_MAX Garm lookups for the whole read).
  const emails = await listProjectEmails(db, projectId)
  const senderMembers = await withAliasRows(
    await loadSenderMembers(db, emailProjectOf(projectId, projectSnap.data())),
    emailAddressesOf(emails)
  )
  const readings = readProjectEmails(emails, senderMembers)
  const stream = mergeStream(all, readings.map(toEmailItem))
  const firstNew = start === null ? 0 : stream.findIndex((item) => item.at > start)
  if (firstNew === -1 || stream.length === 0) throw new Error('write_note_no_messages')
  const earlierContext = stream.slice(Math.max(0, firstNew - EARLIER_CONTEXT_COUNT), firstNew)
  const { window, truncated } = takeWindow(stream.slice(firstNew))
  const covered = window.length
  const through = window[window.length - 1].at
  const newMessages = window.flatMap((item) => (item.kind === 'message' ? [item.msg] : []))
  const newEmails = window.filter((item): item is EmailItem => item.kind === 'email')

  // Nothing for the model to read: every item in the window is an email the
  // app had already seen in full. No call; the window still advances, or every
  // cron tick would come back to it.
  if (!window.some(hasText)) {
    await projectRef.update({ notes_through_at: through })
    return { note_id: null, covered, through }
  }

  // Latest non-archived session that owns a covered message; null when the
  // window held emails only.
  let sessionId: string | null = null
  for (const m of newMessages) {
    if (archived.has(m.session_id)) continue
    if (sessionId === null || sessionOrder.get(m.session_id)! > sessionOrder.get(sessionId)!) {
      sessionId = m.session_id
    }
  }

  // The brief as the model sees it. With no brief doc yet, the model is told
  // so; an empty brief is created later only if a note needs a parent.
  const currentBrief: BriefContent | null = briefDoc
    ? ((briefDoc.data().content as BriefContent) ?? EMPTY_BRIEF)
    : null

  // Notes written since the last paste: the model builds on them so notes
  // between pastes don't contradict or repeat each other. A read failure
  // throws before the model call, so the breaker counts it and the next run
  // retries the same window.
  const notesSinceCuration = briefDoc ? await listUnfoldedNotes(db, briefDoc.id) : []

  // The open Loop reports the maker may have decided on, as R1..Rn. The model
  // sees the refs only; refToId is how code gets the ids back. The read is
  // bonus context: a failure is logged and the note goes ahead with no
  // reports, so nothing can close from it.
  const openReports: NoteOpenReport[] = []
  const refToId = new Map<string, string>()
  try {
    const feedback = await fetchPrototypeFeedback(
      db,
      projectId,
      projectSnap.data()?.slug as string | undefined,
      Date.now()
    )
    for (const item of feedback.items) {
      if (!item.id) continue
      const ref = `R${openReports.length + 1}`
      refToId.set(ref, item.id)
      openReports.push({
        ref,
        type: item.type,
        path: item.path,
        body: item.body,
        ageLabel: item.ageLabel,
        // buildNoteUserContent writes "from <sender>" itself.
        sender: senderLabel(item.sender).replace(/^from /, ''),
      })
    }
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'brief.note_reports_read_failed',
        project_id: projectId,
        error: err instanceof Error ? err.message : String(err),
      })
    )
    openReports.length = 0
    refToId.clear()
  }

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  const callStart = Date.now()
  const response = await client.messages.create({
    model: BRIEF_MODEL,
    max_tokens: NOTE_MAX_TOKENS,
    temperature: BRIEF_TEMPERATURE,
    system: [{ type: 'text', text: NOTE_SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            // An email with nothing new left is covered but not shown.
            text: buildNoteUserContent({
              currentBrief,
              notesSinceCuration,
              // Context only, already covered by an earlier note: each email is
              // capped, and the cut does not mark this note truncated.
              earlierContext: earlierContext
                .filter(hasText)
                .map((item) => toTurn(item.kind === 'email' ? cutEmail(item, EMAIL_CONTEXT_CHAR_LIMIT) : item)),
              newMessages: window.filter(hasText).map(toTurn),
              openReports,
            }),
          },
        ],
      },
    ],
    tools: [WRITE_NOTE_TOOL],
    tool_choice: { type: 'tool', name: 'write_note' },
  })

  if (response.usage) {
    void logAnthropicCall({
      project_id: projectId,
      route: 'brief.note',
      model: BRIEF_MODEL,
      usage: {
        input_tokens: response.usage.input_tokens,
        output_tokens: response.usage.output_tokens,
        cache_read_input_tokens: response.usage.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: response.usage.cache_creation_input_tokens ?? 0,
      },
      duration_ms: Date.now() - callStart,
    })
  }

  // A truncated tool call is incomplete: typed failure so the breaker counts it.
  if (response.stop_reason === 'max_tokens') throw new Error('write_note_max_tokens')

  const toolUse = response.content.find(
    (block): block is Extract<typeof block, { type: 'tool_use' }> =>
      block.type === 'tool_use' && block.name === 'write_note'
  )
  if (!toolUse) throw new Error('write_note_no_tool_use')

  const thumbsDown = thumbsDownEntries(newMessages)
  const body = {
    ...coerceNote(
      (toolUse.input ?? {}) as Record<string, unknown>,
      // Lock reversals need the maker's own chat turn (see coerceNote).
      newMessages.some((m) => m.role === 'user' && !m.builder),
      // Closing a report needs the maker's words: a chat turn or an email
      // from the maker (see coerceNote).
      newMessages.some((m) => m.role === 'user' && !m.builder) ||
        newEmails.some((item) => item.email.from_role === 'maker' && hasText(item)),
      refToId,
      projectId
    ),
    ...(thumbsDown.length > 0 && { thumbs_down: thumbsDown }),
  }

  // Persist: note → notes_through_at → brief contest. A throw before
  // notes_through_at moves leaves it where it was, so the next run retries
  // the same window. The contest step runs after the window has advanced and
  // is best-effort: if it threw after the note was saved, a retry would write
  // a second note over the same messages.
  let noteId: string | null = null
  let noteBriefId: string | null = null
  if (!isEmptyNote(body)) {
    // Notes need a parent brief doc.
    const briefId = briefDoc
      ? briefDoc.id
      : (await upsertBrief(db, projectId, EMPTY_BRIEF, 'create')).id
    const hasChat = newMessages.length > 0 // any role counts as conversation
    const emailsWithText = newEmails.filter(hasText)
    const hasEmail = emailsWithText.length > 0
    const madeFrom: BriefNoteSource = hasChat && hasEmail ? 'both' : hasEmail ? 'email' : 'chat'
    // The key is left off the stored note when no report was decided.
    const { reports_decided: decided, ...bodyRest } = body
    const note: Omit<BriefNote, 'id'> = {
      session_id: sessionId,
      created_at: new Date().toISOString(),
      folded_at: null,
      ...bodyRest,
      ...(decided.length > 0 && { reports_decided: decided }),
      // Stamped by code from the window, never by the model. An email with no
      // text left does not count as email, the same rule as email_sources.
      made_from: madeFrom,
      ...(newEmails.length > 0 && {
        email_ids: newEmails.map((item) => item.email.id),
        email_sources: emailsWithText.map((item) => ({
          from_name: item.email.from_name,
          from_role: item.email.from_role,
          received_at: item.email.received_at,
        })),
        ...(truncated && { email_truncated: true }),
      }),
    }
    noteId = await addNote(db, briefId, note)
    noteBriefId = briefId
  } else {
    // Nothing worth a note. The cursor below still moves, so the stretch is
    // not read again. Ids and counts only, never text.
    console.log(JSON.stringify({ event: 'brief.note_empty', project_id: projectId, covered }))
  }

  await projectRef.update({ notes_through_at: through })

  // Close the reports the maker decided on. After the window has advanced and
  // best-effort, like the contest below: a retry would write a second note.
  // Ids and counts only in the logs, never report or decision text.
  if (body.reports_decided.length > 0 && noteId) {
    try {
      const { closed, skipped } = await closeDecidedReports(db, body.reports_decided, {
        briefId: noteBriefId!,
        noteId,
        now: new Date(),
      })
      console.log(
        JSON.stringify({ event: 'brief.note_reports_closed', project_id: projectId, note_id: noteId, closed, skipped })
      )
    } catch (err) {
      console.error('write_note_report_close_failed', {
        project_id: projectId,
        note_id: noteId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  if (body.lock_reversals.length > 0) {
    try {
      await applyContests(db, projectId, body.lock_reversals)
    } catch (err) {
      // No brief content in the log: ids and the error message only.
      console.error('write_note_contest_failed', {
        project_id: projectId,
        note_id: noteId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return { note_id: noteId, covered, through }
}

// Re-read the live brief right before writing (the model call is slow and the
// builder may have saved in the meantime), apply the reversals to that fresh
// content, and save a version with source 'note' only if something changed.
async function applyContests(
  db: FirebaseFirestore.Firestore,
  projectId: string,
  reversals: BriefNoteLockReversal[]
): Promise<void> {
  const snap = await db
    .collection('briefs')
    .where('project_id', '==', projectId)
    .orderBy('version', 'desc')
    .limit(1)
    .get()
  if (snap.empty) return // no brief, so no locked decisions to contest
  const live = (snap.docs[0].data().content as BriefContent) ?? EMPTY_BRIEF
  const decisions = applyLockReversals(live.decisions ?? [], reversals)
  if (decisions) await upsertBrief(db, projectId, { ...live, decisions }, 'note')
}
