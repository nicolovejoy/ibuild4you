import type { Project, MemberRole } from '@/lib/types'
import { makerCopy } from '@/lib/copy-maker'
import type { Locale } from '@/lib/locale'

type ViewerRole = MemberRole | 'admin' | null

// Machine-readable turn state, separate from the display strings. Lets the
// dashboard group/sort by urgency without matching on `label`.
export type TurnState = 'your_turn' | 'waiting' | 'needs_setup' | 'completed' | 'maker_waiting'

interface TurnIndicator {
  state: TurnState
  label: string
  className: string
}

export function getTurnIndicator(
  project: Project | undefined,
  viewerRole: ViewerRole,
  locale: Locale = 'en',
  // The builder's Conversations header knows the open conversation's messages.
  // `false` = the maker has not answered its opening (an import re-opened it
  // with a new welcome), whatever the project's last-message time says.
  opts: { makerAnsweredOpening?: boolean } = {}
): TurnIndicator | null {
  if (!project) return null
  const t = makerCopy[locale].turn

  if (project.status === 'completed') {
    return { state: 'completed', label: t.completed, className: 'bg-gray-100 text-gray-600' }
  }

  if (!project.requester_email || !project.session_count) {
    // "Needs setup" is a builder-side concern — the maker can't act on it,
    // so hide the badge entirely in maker contexts.
    if (viewerRole === 'maker') return null
    return { state: 'needs_setup', label: t.needsSetup, className: 'bg-gray-100 text-gray-600' }
  }

  const makerName = project.requester_first_name || project.requester_email.split('@')[0]
  const isMaker = viewerRole === 'maker'

  // The maker opened a conversation and nothing was queued for them. Builder
  // side only: the maker is looking at the chat itself.
  if (!isMaker && project.maker_waiting_since) {
    return { state: 'maker_waiting', label: t.makerWaiting, className: 'bg-rose-100 text-rose-700' }
  }

  // The `makerAnsweredOpening` override applies to the chat half only: an
  // email the maker sent after the session started still counts as an answer.
  const sessionStart = project.latest_session_created_at
  const makerChattedInCurrentSession = opts.makerAnsweredOpening !== false
    && !!project.last_maker_message_at
    && !!sessionStart
    && project.last_maker_message_at > sessionStart
  const makerEmailedInCurrentSession = !!project.last_maker_email_at
    && !!sessionStart
    && project.last_maker_email_at > sessionStart
  const makerMessagedInCurrentSession = makerChattedInCurrentSession || makerEmailedInCurrentSession

  if (makerMessagedInCurrentSession) {
    // Maker has responded — builder's turn
    if (isMaker) {
      return { state: 'waiting', label: t.waitingForBuilder, className: 'bg-blue-100 text-blue-700' }
    }
    return { state: 'your_turn', label: t.yourTurn, className: 'bg-amber-100 text-amber-700' }
  }

  // Maker hasn't responded yet — maker's turn
  if (isMaker) {
    return { state: 'your_turn', label: t.yourTurn, className: 'bg-amber-100 text-amber-700' }
  }
  return { state: 'waiting', label: t.waitingOn(makerName), className: 'bg-blue-100 text-blue-700' }
}
