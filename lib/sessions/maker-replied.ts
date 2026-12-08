// One rule for "has the maker answered this conversation" (Nico, 2026-12-08).
// It is asked by the import (apply-import), POST /api/sessions, the builder's
// Conversations header, the Brief tab's Import button and the round draft, so
// they never disagree. The header also asks makerSpokeAfter (below), a plain
// "since" check.
//
// 1. The maker answered a conversation when it holds any role 'user' message,
//    or the maker emailed after it started. Nothing posted later re-opens it:
//    not a welcome an import posted (kind 'welcome'), not the canned
//    "nothing queued" greeting (kind 'unqueued_greeting').
// 2. So an import goes into the open conversation only while nobody has
//    written or emailed in it. Otherwise the next payload starts a new one.
//    Before this rule a welcome or a greeting moved an "opening point" and
//    earlier maker messages stopped counting, so a conversation with a full
//    exchange in it was reused (Bill's conversation 4, 2026-11-29 to 12-08).
// 3. A builder's own note is role 'user' and counts, as it always has. The
//    kickoff keeps its own exclusion (#254) and is not touched here.
// 4. A maker's email is an answer too (as it is for the turn badge and the
//    reminders, lib/projects/maker-answered.ts). The caller passes the project's
//    last_maker_email_at and when the conversation started. An email from
//    before the conversation never counts, so with no known start it is ignored.
// 5. A different question, asked only when a conversation is started
//    (lib/sessions/start.ts): did the maker answer the welcome the closing
//    conversation last showed them? That one is still judged from the newest
//    import-posted welcome (makerAnsweredWelcome), so a welcome nobody answered
//    is shown again in the new conversation. Under rule 2 an import no longer
//    posts a welcome after a maker message; conversations from before it can
//    still hold one.
//
// Timestamps are UTC ISO strings, so string comparison is time order (as in
// lib/sessions/queued.ts).

export type ReplyCheckMessage = {
  role: 'user' | 'agent'
  kind?: string | null
  created_at?: string | null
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

// Asked by the import, POST /api/sessions, the builder's header and Brief tab,
// and the round draft. The name is older than the rule: it now means "the
// maker has written or emailed in this conversation".
export function makerAnsweredOpening(messages: ReplyCheckMessage[], email?: MakerEmail): boolean {
  return userMessageAfter(messages, null) || emailAfter(email, null)
}

// Asked by lib/sessions/start.ts about a conversation it is closing: has the
// maker answered its welcome? Judged from the newest import-posted welcome
// (kind 'welcome'); with none, from the start of the conversation. False means
// the welcome was not used and the new conversation shows it again.
export function makerAnsweredWelcome(messages: ReplyCheckMessage[], email?: MakerEmail): boolean {
  let since: string | null = null
  for (const m of messages) {
    if (m.kind !== 'welcome') continue
    const at = String(m.created_at ?? '')
    if (since === null || at > since) since = at
  }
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
