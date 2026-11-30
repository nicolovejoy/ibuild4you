import type { DispatchState } from './conversations-view'

// What the Brief tab's Import button does after the import itself, so a paste
// and the next step are one press (Nico, 2026-11-29):
//  start  — the round is done (or nothing is open): start conversation N and
//           email the makers
//  remind — the open conversation still waits on the maker: the import goes
//           into it, then the requester gets the reminder email
//  none   — plain import (no maker to email, or the page does not know yet)
export type ImportFollowUp =
  | { kind: 'none' }
  | { kind: 'start'; sessionNumber: number; names: string }
  | { kind: 'remind'; sessionNumber: number; names: string }

// The page's guess, made before the press. It is only a label and an intent:
// the action runs only when the server's answer to the import agrees
// (followUpMatchesImport).
export function importFollowUp(args: {
  dispatch: DispatchState
  // False while the session list or the open conversation's messages are still
  // loading: the guess would be made from nothing, so no follow-up is offered.
  loaded: boolean
  // The reminder email goes to the requester only.
  requesterEmail: string | null | undefined
  requesterFirstName: string | null | undefined
}): ImportFollowUp {
  const { dispatch } = args
  if (!args.loaded) return { kind: 'none' }
  if (dispatch.kind === 'start' && dispatch.canSend) {
    return { kind: 'start', sessionNumber: dispatch.sessionNumber, names: dispatch.makerNames }
  }
  if (dispatch.kind === 'nudge' && args.requesterEmail) {
    return {
      kind: 'remind',
      sessionNumber: dispatch.sessionNumber,
      names: args.requesterFirstName || dispatch.makerNames,
    }
  }
  return { kind: 'none' }
}

// The server says what the import did to the open conversation
// (import_applied on PATCH /api/projects). The follow-up runs only when that
// agrees with what the button promised; otherwise the builder lands on
// Conversations and decides there, as before.
export function followUpMatchesImport(
  followUp: ImportFollowUp,
  importApplied: string | null | undefined
): boolean {
  if (followUp.kind === 'start') return importApplied === 'maker_replied' || importApplied === 'no_session'
  if (followUp.kind === 'remind') return importApplied === 'applied'
  return false
}
