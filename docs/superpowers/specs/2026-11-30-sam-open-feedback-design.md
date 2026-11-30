# Sam sees every open report, and who sent it

Date: 2026-11-30. Items (a) and (b) of "L6 feedback through Sam" (Nico's order of 2026-11-29, relayed by l6-music). Item (c), Sam closes an item, is a separate spec and is not started.

## Why

Danny handles L6's feedback through Sam. Today Sam is given the 8 newest Loop reports for the brief's app, open or closed, with no sender (`lib/agent/prototype-feedback.ts`, `lib/api/prototype-feedback.ts`). With more than 8 reports, open ones fall off the end while closed ones take places, and Sam cannot say who reported what.

## What changes

### (a) Every open report, under a size limit

1. Sam is given open reports only, newest first. A report is open by the one mapping in `lib/feedback/status.ts`. Archived rows and rows still stored as spam stay out, as today.
2. Closed reports are not listed. One line says how many there are: "N other reports are closed and not listed."
3. The limit is on size, not on count: the listed lines together stay under 6,000 characters. Each report's text is cut at 500 characters (it was 280).
4. When the open reports do not fit, the oldest are left out and one line says so: "N older open reports are not shown."
5. The query reads the 200 newest rows per app slug (it read 8). Counts are of those rows. An app with more than 200 rows undercounts its closed reports; that is accepted.
6. A report is marked "new since your last conversation" when it was created after the last message of the newest earlier conversation on the brief. In a brief's first conversation nothing is marked. A report that arrives during the current conversation stays marked for the rest of it.
7. With no open report, the block is left out, as it is today with no report at all.

### (b) The sender

1. Each line says who sent the report, from the stored row: `submitter_email`, `submitter_email_verified`, `submitter_uid`.
2. Verified means the row has `submitter_email_verified: true` (a signed identity from the host app) or a `submitter_uid` (a Firebase sign-in), the same rule as `app/api/feedback/route.ts`. The line reads "from ADDRESS".
3. An address without that reads "from ADDRESS, unconfirmed": it is the one the report came with (typed by the sender or filled in by the host app) and the app did not check it. Sam refers to it normally and says it is unconfirmed only when it matters who said something, or when the maker asks who sent a report. (Changed 2026-11-30, the day it shipped: the first wording, "self-reported address" and "someone who gave the address …", made Sam sound suspicious of what is almost always the maker's own address.)
4. No address reads "sender unknown".
5. Sam is given the address, not a name. Matching an address to a brief member's name is left for later.

L6 testers will show as verified only once l6-music signs users in one by one and sends the signed identity. Until then expect Danny's address or typed ones.

## Where

- `lib/agent/prototype-feedback.ts`: the summary becomes `{ items, closedCount, notShownCount }`; each item carries `createdAt` and `sender`; `resolved` goes (only open reports are listed). The block's wording changes; its heading stays.
- `lib/api/prototype-feedback.ts`: reads 200 rows per slug and passes them all to the summarizer.
- `lib/agent/previous-conversations.ts`: each summary also carries `lastMessageAt`. It is not rendered, so the cached stable block is unchanged.
- `lib/agent/system-prompt.ts`: takes the newest `lastMessageAt` as the "new since" time and passes it to the block. The block stays in the volatile part of the prompt.
- No change to the chat routes, the Loop wire contract or the stored rows.

## Not in this change

- Sam closing a report (item c).
- Names for senders.
- Any change to what the builder sees in the inbox.

## Cost

Each chat turn and each kickoff now reads up to 200 feedback rows per app slug where it read 8. For an app with 200 rows that is about 200 Firestore document reads per maker message. Accepted; the first step if it shows is to select only the fields the block uses.

## Checks

Unit tests for the summarizer (open only, counts, the size limit, the sender, the new mark), the block's wording, the fetcher (an old open row behind closed ones, hidden rows out) and the prompt (the new-since time comes from earlier conversations). Nothing here was seen in a browser: it needs real Loop rows and a maker sign-in. The first real check is Danny's next conversation.
