// One rule for "has the maker answered this conversation's opening" (Project 5).
// The opening rule is asked by the import (apply-import), POST /api/sessions
// and the builder's Conversations header, so the three never disagree. The
// header also asks makerSpokeAfter (below), a plain "since" check.
//
// 1. A welcome posted by an import carries kind 'welcome'. Welcomes posted at
//    creation stay untagged.
// 2. "The opening point" of a conversation is the created_at of its newest
//    kind 'welcome' message. With none, it is the start of the conversation.
// 3. "The maker answered the opening" = there is a role 'user' message with
//    created_at after the opening point. With no opening point, any role 'user'
//    message counts (today's behaviour for every conversation with no tagged
//    welcome).
// 4. The import also treats the canned greeting as a re-opening (#214): its
//    point is the newer of the opening point and the newest 'unqueued_greeting'.
// 5. A builder's own note is role 'user' and counts, as it always has. The
//    kickoff keeps its own exclusion (#254) and is not touched here.
// 6. A maker's email is an answer too (as it is for the turn badge and the
//    reminders, lib/projects/maker-answered.ts). The caller passes the project's
//    last_maker_email_at and when the conversation started. The email counts
//    when it is after the opening point, or after the start of the conversation
//    when there is no opening point. An email from before the conversation
//    never counts, so with no known start and no opening point it is ignored.
//
// Timestamps are UTC ISO strings, so string comparison is time order (as in
// lib/sessions/queued.ts).

export type ReplyCheckMessage = {
  role: 'user' | 'agent'
  kind?: string | null
  created_at?: string | null
}

// Newest created_at among messages of the given kinds, or null.
function newestAt(messages: ReplyCheckMessage[], kinds: string[]): string | null {
  let newest: string | null = null
  for (const m of messages) {
    if (!m.kind || !kinds.includes(m.kind)) continue
    const at = String(m.created_at ?? '')
    if (newest === null || at > newest) newest = at
  }
  return newest
}

// True when some maker message is after `since`; any maker message when null.
function userMessageAfter(messages: ReplyCheckMessage[], since: string | null): boolean {
  return messages.some(
    (m) => m.role === 'user' && (since === null || String(m.created_at ?? '') > since)
  )
}

// The project's newest maker email, and when the conversation started.
export type MakerEmail = { at?: string | null; sessionStart?: string | null }

// True when the maker emailed after `since`, or after the start of the
// conversation when `since` is null.
function emailAfter(email: MakerEmail | undefined, since: string | null): boolean {
  if (!email?.at) return false
  const floor = since ?? email.sessionStart ?? null
  return floor !== null && email.at > floor
}

// Where the import judges a reply from: the newer of the newest import-posted
// welcome (kind 'welcome') and the newest canned greeting. null = the start.
export function reopenPoint(messages: ReplyCheckMessage[]): string | null {
  return newestAt(messages, ['welcome', 'unqueued_greeting'])
}

// Asked by POST /api/sessions and the builder Conversations header.
export function makerAnsweredOpening(messages: ReplyCheckMessage[], email?: MakerEmail): boolean {
  const since = newestAt(messages, ['welcome'])
  return userMessageAfter(messages, since) || emailAfter(email, since)
}

// True when some role 'user' message has created_at after `since`, or the
// maker's newest email (`emailAt`, the project's last_maker_email_at) is.
// Asked by the builder's header after any import: to count a maker reply to a
// welcome the import posted, and to keep the Start window from opening by
// itself when the maker spoke after the import.
export function makerSpokeAfter(
  messages: ReplyCheckMessage[],
  since: string,
  emailAt?: string | null
): boolean {
  return userMessageAfter(messages, since) || emailAfter({ at: emailAt }, since)
}

// Asked by the import (lib/sessions/apply-import.ts).
export function makerRepliedSinceReopen(messages: ReplyCheckMessage[], email?: MakerEmail): boolean {
  const since = reopenPoint(messages)
  return userMessageAfter(messages, since) || emailAfter(email, since)
}
