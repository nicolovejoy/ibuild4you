# "Also Signs In As": Implementation Plan (#306)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member row can carry one second address. Signing in with it gives that row's access, mail from it counts as that member's, and Garm grants it on project `ibuild4you`.

**Architecture:** A new optional field on `project_members`, `also_signs_in_as` (normalized address or absent). Every place that finds "this person's row" by address matches `email` OR `also_signs_in_as`, through one helper. Builders set the field in People through the existing member PATCH route. If the second address already has its own active row on the brief, the same save removes that row (a merge).

**Tech Stack:** Next.js API routes, Firebase Admin (Firestore), React Query, vitest.

**Spec:** GitHub issue #306 as amended by Garm's answer (CLAUDE.md "Next", item 3: no Garm alias; the address is ibuild4you's own data on the member row, plus a plain grant on project `ibuild4you` through the dual-write), and Nico's rulings of 2026-11-29:
1. Own row: a system admin may set it on their own row; nobody else may.
2. One extra address per member, not a list.
3. Merge in the same save, behind a confirm dialog, only when both rows have the same access tier; otherwise refuse with a message.

## Global Constraints

- Field name `also_signs_in_as`. Always stored normalized (`normalizeEmail`). Clearing deletes the field (`FieldValue.delete()`); never store `''` or `null`.
- One address per row.
- Refuse (400) when the address:
  - is not a valid email;
  - equals the row's own `email`;
  - is the `email` or the `also_signs_in_as` of another active row on the same brief, unless that row is the merge case (its `email` is the address, it has no `also_signs_in_as` of its own, and its `role` equals the target's).
- Refusal copy for the tier mismatch: `"{address} already has its own row on this brief with a different access level. Remove that row first, then add the address."`
- Merge: in one Firestore batch, the other row gets `removed_at: now`, and the target row gets `also_signs_in_as`, plus that row's `user_id` when the target row has none. The target row keeps its `role`, `brief_role` and `archived_at`.
- Self-edit: `selfEditError` still applies to `also_signs_in_as`, except when the caller has system role `admin`.
- "Is this my row?" (`isSelfRow`) is true when the actor's address matches the row's `email` or its `also_signs_in_as`.
- Never add a second `project_members` row for an alias (CLAUDE.md Garm rule). This feature removes the existing duplicate instead.
- Garm: after any change, run `scheduleGarmGrantSync` for the new address, any address it replaced, and the target row's `email`. `syncGarmGrantForEmail(x)` counts rows where `also_signs_in_as == x` as membership too.
- Email-in: `memberForAddress` matches `also_signs_in_as` too. `from_email` stays the address the mail actually came from; the name and role come from the row.
- Builder UI copy goes in `lib/copy.ts` under the Builder Settings section (English only, as that section says).

## Review Focus

1. **Bill's real case.** His AOL row is unclaimed, and his Gmail row is claimed and active, both originator makers. Adding Gmail to the AOL row merges them. Afterwards he signs in with Gmail and lands on the brief with the same role, and his AOL mail is still stored as his (Tasks 1 and 3 tests; production check in Task 5).
2. **Lock-out ordering.** Between the merge write and his next request there must be no moment when Gmail matches nothing. The batch does both writes at once, and the lookup helper matches the alias (Task 2 test: after merge, `getProjectRole` for the Gmail uid and address returns `maker`).
3. **The project list.** A Gmail sign-in must list the brief through the alias, not only open it by URL (`GET /api/projects` non-admin path, Task 2 test).
4. **Invite collision.** Inviting an address that is already some row's `also_signs_in_as` on the brief is refused with 409, rather than making a second row (Task 2 test).
5. **Builder edits own tier through the alias.** A builder signed in with the alias must still be stopped from changing their own tier (`isSelfRow` with the alias, Task 1 test).

---

### Task 1: The rule (pure functions)

**Files:**
- Create: `lib/members/sign-in-address.ts`
- Modify: `lib/members/self.ts` (`isSelfRow` takes the row's alias)
- Modify: `lib/email-in/sender.ts` (`SenderMember.also_signs_in_as?: string`; `memberForAddress` matches it)
- Test: `lib/members/__tests__/sign-in-address.test.ts`, plus the existing tests of `self.ts` and `sender.ts`

**Interfaces:**
- Produces:
  - `rowMatchesAddress(row: { email: string; also_signs_in_as?: string | null }, address: string): boolean`, which compares normalized addresses.
  - `planAlsoSignsInAs(args: { members: AliasMemberRow[]; memberId: string; address: string | null; now: string }): AliasPlan`, where
    - `AliasMemberRow = { id: string; email: string; role: MemberRole; removed_at?: string | null; also_signs_in_as?: string | null; user_id?: string | null }`
    - `AliasPlan = { error: string } | { patch: Record<string, unknown>; mergeFrom: string | null; syncEmails: string[] }`
    - `patch` is the target row's update: `{ also_signs_in_as, updated_at }` (or a delete marker for null), plus `user_id` on a merge when the target has none. Use the sentinel string `'__delete__'` for the clear case; the route maps it to `FieldValue.delete()`, so this file stays free of Firestore imports.
    - `mergeFrom` is the other row's id or null; `syncEmails` holds the addresses to resync, de-duplicated.
  - `isSelfRow(rowEmail: string, actorEmail: string | null | undefined, rowAlias?: string | null): boolean`

- [ ] **Step 1: Write the failing tests** (`sign-in-address.test.ts`):
  - `sets the address, normalized`: input `' Bill@Gmail.com '` gives patch `also_signs_in_as: 'bill@gmail.com'` and `mergeFrom: null`.
  - `merges a same-tier row`: target AOL maker (no user_id) and another active maker row whose email is the address, with `user_id: 'g1'`. The patch has `user_id: 'g1'`, `mergeFrom` is that row's id, and `syncEmails` contains both addresses.
  - `merge keeps the target's user_id when it has one`.
  - `refuses a different-tier row`, with the exact copy from Global Constraints.
  - `refuses the row's own email`, `refuses an invalid address`, `refuses an address another active row holds as its alias`.
  - `ignores removed rows` (a removed row with that email does not block and is not merged).
  - `clears`: null gives patch `also_signs_in_as: '__delete__'`, and `syncEmails` includes the old alias.
  - In `sender` tests: `memberForAddress matches also_signs_in_as and names the row`.
  - In `self` tests: `isSelfRow is true for the row's alias`.
- [ ] **Step 2: Run them and see them fail.** Run `npx vitest run lib/members lib/email-in/__tests__`. Expected: FAIL (module missing, assertions failing).
- [ ] **Step 3: Implement to the Interfaces.** Update every caller of `isSelfRow` to pass the alias where the row is at hand (`grep -rn isSelfRow app components lib`).
- [ ] **Step 4: Run the tests and see them pass.** Then `npm test`.
- [ ] **Step 5: Commit** `members: the also-signs-in-as rule`.

### Task 2: Every server lookup by address

**Files:**
- Modify: `lib/members/find.ts`: new `findMemberRowsByAddress(db, projectId, address): Promise<MemberRows>`, which runs two queries (`email ==`, `also_signs_in_as ==`) and merges them, active first. `findViewerMemberRows` uses it for its email step.
- Modify: `lib/api/firebase-server-helpers.ts`: the email fallback in `getProjectRole` uses the helper.
- Modify: `app/api/projects/route.ts`: the non-admin list adds a third query (`also_signs_in_as == auth.email`), and the admin path reads the admin's own rows by alias too.
- Modify: `app/api/projects/claim/route.ts`: finds the row with the helper.
- Modify: `app/api/projects/share/route.ts`: inviting an address that is an active row's `also_signs_in_as` on this brief returns 409, with copy `"{address} already signs in as part of another member on this brief."`
- Modify: `lib/garm-grants.ts`: `syncGarmGrantForEmail` also reads `project_members where also_signs_in_as == email`.
- Modify: `lib/garm-denials.ts`: same second query.
- Modify: `lib/email-in/members.ts`: the loader carries `also_signs_in_as` into `SenderMember`.
- Test: the existing tests of each file. Follow their Firestore mock pattern; add `also_signs_in_as` rows.

**Interfaces:**
- Consumes: `rowMatchesAddress` from Task 1 (for in-memory filters).
- Produces: `findMemberRowsByAddress` as above.

- [ ] **Step 1: Write the failing tests**, one per file:
  - `getProjectRole returns the row's role for an alias sign-in`.
  - `GET /api/projects lists a brief for an alias sign-in`.
  - `claim sets user_id on the row found by alias`.
  - `share refuses an address that is a row's alias (409)`.
  - `garm sync upserts a grant for an address held only as an alias`.
  - `email-in loader passes also_signs_in_as through`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run type-check`.
- [ ] **Step 5: Commit** `members: an also-signs-in-as address finds its row everywhere`.

### Task 3: The API

**Files:**
- Modify: `app/api/projects/[id]/members/[memberId]/route.ts`: PATCH accepts `{ also_signs_in_as: string | null }`. `loadRoster` also loads `also_signs_in_as` and `user_id`. The self-edit check is skipped for this body only when `hasSystemRole(auth, 'admin')`. Apply the plan in one `db.batch()`: update the target (mapping `'__delete__'` to `FieldValue.delete()`) and, on a merge, update `mergeFrom` with `{ removed_at: now, updated_at: now }`. Then call `scheduleGarmGrantSync` for each of `syncEmails`. The response is `{ ok: true, also_signs_in_as: string | null, merged_member_id: string | null }`.
- Modify: `app/api/projects/[id]/members/route.ts` (GET) and `ProjectMemberSummary` in `lib/types`: add `also_signs_in_as: string | null`.
- Modify: `lib/query/hooks.ts`: `useSetAlsoSignsInAs(projectId)` mutation, with `retry: false` (like the invite hook), invalidating `queryKeys.members(projectId)`.
- Test: the existing route test file for `[memberId]`.

- [ ] **Step 1: Write the failing tests:**
  - `PATCH sets the address`.
  - `PATCH merges in one batch` (the batch has 2 updates; the other row gets `removed_at`).
  - `PATCH refuses a maker` (403 via `requireRole`).
  - `PATCH refuses a builder on their own row`.
  - `PATCH allows an admin on their own row`.
  - `PATCH null clears the field`.
  - `GET members includes also_signs_in_as`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run type-check`.
- [ ] **Step 5: Commit** `members: set or clear also-signs-in-as from People`.

### Task 4: People panel

**Files:**
- Modify: `components/builder/PeoplePanel.tsx`.
- Modify: `lib/copy.ts`, under `// --- Builder Settings tab ...`, with these keys:
  - `alsoSignsInAs: 'Also signs in as'`
  - `addSignInAddress: 'Add sign-in address'`
  - `removeSignInAddress: 'Remove'`
  - `mergeConfirm: (alias: string, name: string) => \`${alias} has its own row on this brief. Saving removes that row; ${name} keeps access through this one.\``
- Test: `components/builder/__tests__/PeoplePanel.test.tsx` (create if absent; jsdom).

UI: under each member's address line, show `Also signs in as {alias}` with Remove when set. When it is not set, show a small `Add sign-in address` link that opens an inline input and Save. The control appears on rows the viewer may edit: not self, unless the viewer is a system admin. If the typed address equals another active row's email, Save first shows the merge confirm (the existing `Modal`) before calling the mutation. A server refusal shows its message in place.

- [ ] **Step 1: Write the failing tests:**
  - `shows the alias line`.
  - `Save calls the mutation with the address`.
  - `typing another member's address asks to confirm the merge first`.
  - `no Add link on the viewer's own row unless admin`.
- [ ] **Step 2: Run and see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run type-check && npm run lint`, then the build with the dummy Firebase env (CLAUDE.md worktree gotcha).
- [ ] **Step 5: Commit** `People: add a member's second sign-in address`.

### Task 5: Preview check and docs

**Files:**
- Create: `scripts/e2e-also-signs-in-as.mjs`, modelled on `scripts/e2e-maker-email-answer.mjs`. It seeds a brief with two maker rows (`alias-aol@example.com` unclaimed, `alias-gmail@example.com` with `user_id: 'fake-uid'`). As the test admin it opens `?tab=settings`, adds `alias-gmail@example.com` to the AOL row, confirms the merge, and checks two things: the roster shows one row with "Also signs in as alias-gmail@example.com", and Firestore holds the Gmail row with `removed_at` set. Then it cleans up.
- Modify: `docs/data-model.md` (project_members: the field and its rule), `docs/runbooks.md` Garm section (one line: a second sign-in address is `also_signs_in_as`, never a second row and never a Garm alias), and CLAUDE.md's data model line for project_members.

- [ ] **Step 1: Write the script and the docs.**
- [ ] **Step 2: The controller pushes the branch to preview and runs the script.** Expected: both checks ✓ and the cleanup counts printed.
- [ ] **Step 3: Commit** `e2e + docs: also-signs-in-as`.

After merge, Nico does Bill on production: People on `bill-duris-musicforge-feedback`, add the Gmail address to the AOL row, and confirm the merge. Done when Bill signs in with Gmail and sees the brief, and his next AOL email is stored. Then Nico's own row on each brief, with his Gmail.
