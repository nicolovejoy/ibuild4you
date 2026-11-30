# Import and the next step in one press

Nico, 2026-11-29: importing a payload and starting the next conversation should be one button, not two.

## Why

After a paste on the Brief tab the builder landed on Conversations and had to press Start in a window. When the maker had not answered the open conversation, the import went into it and nobody was told.

## What the Import button does

- **The round is done, or no conversation exists.** The button reads "Import & start conversation N". One press imports, refreshes the nudge text from the new payload, starts the conversation, and emails the makers. It lands on Conversations with no window.
- **The open conversation is unanswered.** The button reads "Import & remind NAME". One press imports into the open conversation and emails the requester the reminder (Nico's ruling: send).
- **No maker to email, or the page is still loading.** Plain "Import JSON", as before.

A line under the paste box says what the press will also do. A link beside the button, "Import without starting" or "Import without emailing", is the import alone and behaves as Import did before.

## Rules

- The label is the page's guess. The next step runs only when the server's answer to the import (`import_applied`) agrees with it: a start needs `maker_replied` or `no_session`, a reminder needs `applied`. Otherwise the builder lands on Conversations and decides there.
- An import that returns a warning stops before the next step. The builder reads it, then runs the step from a button beside the warning.
- A stale prep saves nothing, as before. "Save anyway" carries on to the next step.
- If the start fails, Conversations opens the Start window and says why. If only the email fails, a line says so and points at Nudge.

## Approaches considered

1. Chain the existing calls in the browser (chosen). No new endpoint, and each call keeps its own tests and its no-retry rule.
2. One server endpoint that imports, starts and emails. One request, but it would copy three routes' rules into a fourth.
3. Keep two presses and only skip the Start window. Does not remove the second press.

## Not in this change

- Whether a maker's email counts as an answer for the import. Today only a chat message does (`makerRepliedSinceReopen`), so a maker who answers by email keeps the same conversation open.
