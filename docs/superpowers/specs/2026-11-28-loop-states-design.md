# Loop states: open and closed

Design session for #281 (takes in #278), with Nico, 2026-11-28. Approved by Nico the same day. A small change, so this is the short design.

## Why

Loop has six states (`new`, `acknowledged`, `in_progress`, `done`, `wontfix`, `spam`) and no shared idea of what they mean. `acknowledged` emails the submitter a promise of follow-up that nothing tracks (#278).

How Nico actually uses Loop: most items are his own tests. Real feedback gets passed on to the work, by copying it into a code session or (from now on, he intends) by making a GitHub issue, and occasionally prompts a message back to the sender. Loop is not where progress is tracked. So the states only need to say whether an item still needs attention.

## Goals

- Few states, each with an obvious meaning.
- Nothing the app sends promises something nobody tracks.
- Making a GitHub issue from a new item is one click from the notification email.
- Test items are easy to clear.

## Non-goals

- Tracking work in Loop. The GitHub issue does that.
- Syncing state with GitHub (closing the issue does not close the item).
- Ageing rules for untouched items.
- A "write to the sender" box. Possible later, if Nico finds he wants it.
- A "sent by me" filter or search. Select and "Archive selected" already clear tests.

## Approaches considered

1. Keep the six states and fix `acknowledged` (branch `loop-status-promises`: the email promises nothing, `in_progress` needs an issue). Rejected: keeps states Nico does not use, and leaves open what `in_progress` and `done` tell the sender.
2. Three states (`new`, `in_progress` with an issue, `closed`). Rejected: `in_progress` duplicates what the issue link already shows.
3. **Picked: two states, open and closed**, with the GitHub issue as a link on the item and archive for tests and spam. Simplest thing that matches how Loop is used.

## Design

1. **States:** `open` and `closed`. New items arrive `open`. Closing means dealt with: fixed, passed on, or not worth doing.
2. **GitHub issue:** a link on the item, not a state. Unchanged otherwise.
3. **Archive:** hides tests and spam, as it does now. The `spam` state goes away.
4. **No automatic email to the sender** on any state change. The "Update on your feedback" email is removed. Replies already on items (PR #279) stay where they are.
5. **Existing items:** `new`, `acknowledged`, `in_progress` become `open`; `done`, `wontfix` become `closed`; `spam` becomes `closed` and archived.
6. **Read contract** (`lib/feedback/READ.md`): `status` becomes `open` or `closed`. MusicForge is the only host with a read key and its panel is shelved; send it one handoff note when this ships.
7. **One-click GitHub issue:** the new-feedback notification email gets a second link beside "Review". It opens the item in the signed-in inbox, creates the issue there (refused if one exists), and goes to the issue on GitHub to edit. The link itself must not create anything: mail scanners open links. Who may use it is the existing to-github rule (admins and the app's collaborators); Eric's access is checked when it is first used.

## Order

1. PR 1: the two states, the mapping of existing items, no sender email, the read contract change, the inbox filter and select. Delete branch `loop-status-promises`.
2. PR 2: the one-click GitHub link in the notification email.

## Left to the builder

- Whether existing items are rewritten once by a script or mapped when read (a one-off backfill is the default; the read endpoint must never return an old value).
- The exact wording and placement of the new email link and of the inbox's state control.
