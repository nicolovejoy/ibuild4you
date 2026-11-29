# Dashboard List Kept on the Device: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A reload of `/dashboard` paints the last brief list at once from the device, then refreshes it from the server.

**Architecture:** React Query persistence (`@tanstack/react-query-persist-client` with the sync localStorage persister) holds three queries: `approval`, `currentUser` and `projects`. Each user's cache is stored under its own key, `ibuild4you-rq:<uid>`, and is restored only once Firebase auth has resolved that uid, so one person's list never paints for another person on a shared device. Signing out removes every `ibuild4you-rq:` key.

**Tech Stack:** Next.js App Router, React Query 5.85.3, Firebase Auth client SDK, vitest with jsdom, Playwright headless for the preview check.

**Spec:** Nico's ruling of 2026-11-28, item 2 under "Next" in `CLAUDE.md`: "Keep the dashboard list on the device across reloads (React Query persistence), so a reload paints the last list and refreshes it." There is no separate spec document.

## Global Constraints

- Pin new packages exactly to `5.85.3`, the version `@tanstack/react-query` already uses: `@tanstack/react-query-persist-client` and `@tanstack/query-sync-storage-persister`.
- Only these keys are persisted: queries whose key starts with `approval`, `currentUser` or `projects`. Nothing else (messages, briefs, emails, files) ever goes to localStorage.
- `approval` is persisted only when its data is `true`. A stored `false` would send a user to `/not-approved` before the server is asked.
- Storage key: `ibuild4you-rq:<uid>`. Max age: 7 days. Buster: the constant `PERSIST_BUSTER = '1'`. Bump it when a change to the `Project` type would make an old stored list render wrong.
- Every sign-out path calls `clearPersistedQueries()` before Firebase `signOut`.
- The server still checks access on every request; the stored copy only paints.

## Review Focus

1. **Two people on one browser.** A signs in and loads the dashboard, then the session expires without a sign-out, and B signs in. B must never see A's list, not even for a frame. This is covered by the per-uid key, and Task 1 tests it (`restores nothing for another uid`).
2. **Sign-out from the not-approved page.** That page signs out through `useAuth().signOut`, not the user menu. It must clear the stored cache too (Task 2 test).
3. **Restore after the fetch already answered.** If `/api/projects` answers before the restore runs, the restore must not overwrite the fresher list with the stored one. React Query's hydrate keeps the newer `dataUpdatedAt`, and Task 1 pins that (`does not overwrite newer data`).
4. **A deploy that changes the list's shape.** An old stored list must not crash the card renderer. This is handled by the buster bump rule in Global Constraints; there is no test.
5. **Revoked approval.** A user whose approval was withdrawn sees their stored list until the approval refetch answers `false` (at most 5 minutes stale, then the page redirects). Accepted: it is their own earlier data on their own device, and every API call is refused. There is no test.

---

### Task 1: The persistence module

**Files:**
- Modify: `package.json` (the two packages, pinned to `5.85.3`)
- Create: `lib/query/persist.ts`
- Test: `lib/query/__tests__/persist.test.ts` (`// @vitest-environment jsdom`)

**Interfaces:**
- Produces:
  - `PERSIST_PREFIX = 'ibuild4you-rq:'`, `PERSIST_MAX_AGE = 7 * 24 * 60 * 60 * 1000`, `PERSIST_BUSTER = '1'`
  - `shouldPersistQuery(query: Query): boolean`: true when `query.state.status === 'success'` and `queryKey[0]` is `'currentUser'` or `'projects'`, or when it is `'approval'` with `state.data === true`.
  - `startQueryPersistence(client: QueryClient, uid: string): Promise<() => void>`: restores from `PERSIST_PREFIX + uid` (`persistQueryClientRestore` with `maxAge` and `buster`), then subscribes (`persistQueryClientSubscribe` with `dehydrateOptions.shouldDehydrateQuery = shouldPersistQuery`), and returns the unsubscribe. The persister is `createSyncStoragePersister({ storage: window.localStorage, key: PERSIST_PREFIX + uid })`. A storage error (private mode, quota) must not throw: log `console.warn` and return a no-op.
  - `clearPersistedQueries(): void`: removes every localStorage key that starts with `PERSIST_PREFIX`.

- [ ] **Step 1: Install the packages**

Run: `npm install --save-exact @tanstack/react-query-persist-client@5.85.3 @tanstack/query-sync-storage-persister@5.85.3`
Expected: both appear in `package.json` dependencies without `^`.

- [ ] **Step 2: Write the failing tests**

Use a real `QueryClient` and jsdom's `localStorage` (`localStorage.clear()` in `beforeEach`). Use `vi.useFakeTimers()` or `await new Promise(r => setTimeout(r, 1100))` to get past the persister's 1000 ms throttle.

- `persists projects, currentUser and approval=true for that uid`: call `startQueryPersistence(c, 'u1')`, then `setQueryData(['projects'], [{ id: 'p1' }])`, `setQueryData(['currentUser'], { uid: 'u1' })`, `setQueryData(['approval', 'u1'], true)` and `setQueryData(['messages', 's1'], [{ id: 'm' }])`. After the throttle, the JSON at `ibuild4you-rq:u1` contains `p1` and `currentUser`, and does not contain `messages`.
- `does not persist approval=false`: `setQueryData(['approval', 'u1'], false)`; the stored JSON has no `approval` query.
- `restores the list into a fresh client for the same uid`: persist as above in client A, then call `startQueryPersistence(B, 'u1')` on a new client B. `B.getQueryData(['projects'])` equals `[{ id: 'p1' }]`.
- `restores nothing for another uid`: after persisting for `u1`, `startQueryPersistence(B, 'u2')` gives `B.getQueryData(['projects'])` as `undefined`.
- `does not overwrite newer data`: B already holds `['projects']` set after the stored copy (`updatedAt` later). After the restore, B still holds its own list.
- `drops a store older than 7 days`: write the stored blob, then move `Date.now` forward 8 days (`vi.setSystemTime`). Restore gives `undefined`.
- `clearPersistedQueries removes every user's key and nothing else`: given `ibuild4you-rq:u1`, `ibuild4you-rq:u2` and `other-key`, only `other-key` is left.

- [ ] **Step 3: Run the tests and see them fail**

Run: `npx vitest run lib/query/__tests__/persist.test.ts`
Expected: FAIL, because the module `../persist` is not found.

- [ ] **Step 4: Implement `lib/query/persist.ts` to the Interfaces above**

- [ ] **Step 5: Run the tests and see them pass**

Run: `npx vitest run lib/query/__tests__/persist.test.ts`
Expected: 7 passed.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json lib/query/persist.ts lib/query/__tests__/persist.test.ts
git commit -m "query: persist the dashboard's three queries per user on the device"
```

### Task 2: Wiring it into the app and the sign-out paths

**Files:**
- Modify: `app/providers.tsx`: a `useQueryPersistence()` hook, defined in this file, called inside `Providers`.
- Modify: `lib/query/hooks.ts`: `useCurrentUser` and `useProjects` get `gcTime: PERSIST_MAX_AGE`.
- Modify: `lib/hooks/useApproval.ts`: same `gcTime`.
- Modify: `components/user-menu.tsx` (`handleSignOut`) and `lib/hooks/useAuth.ts` (`signOut`): call `clearPersistedQueries()` before Firebase `signOut`.
- Modify: `lib/query/query-client.ts`: the staleTime comment block gains one line saying which queries persist and where (`lib/query/persist.ts`).
- Test: `lib/query/__tests__/persist-wiring.test.tsx`, plus one case in `lib/hooks/__tests__/useApproval.test.tsx` if it fits better there.

**Interfaces:**
- Consumes: `startQueryPersistence`, `clearPersistedQueries` and `PERSIST_MAX_AGE` from Task 1.
- `useQueryPersistence()` subscribes to `auth.onAuthStateChanged`. When the uid changes, it calls the previous unsubscribe and then `startQueryPersistence(queryClient, uid)`. When the user is null, it only unsubscribes. It returns nothing.

Why `gcTime`: React Query drops an unused query after `gcTime` (10 minutes by default), and a dropped query also drops out of the stored copy. A builder who spends 20 minutes on one brief page would otherwise come back to a dashboard with nothing stored.

- [ ] **Step 1: Write the failing tests**

Mock `firebase/auth` `signOut` and `@/lib/firebase/client` `auth` (with `onAuthStateChanged` capturing the callback), as the existing component tests do.
- `useAuth().signOut clears the stored queries`: seed `ibuild4you-rq:u1`, call `signOut()`, and the key is gone. `firebaseSignOut` was called after the key was removed.
- `the user menu's sign-out clears the stored queries`: render `UserMenu` (the mocks follow its existing tests, if any; otherwise mock `useCurrentUser`, `useApproval` and `useApps`), click the sign-out item, and the key is gone.
- `useProjects and useCurrentUser keep data for 7 days`: after the hook resolves, `client.getQueryCache().find({ queryKey: ['projects'] })!.gcTime` equals `PERSIST_MAX_AGE`, and the same for `['currentUser']`.

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run lib/query/__tests__/persist-wiring.test.tsx`
Expected: FAIL (the key is still present; `gcTime` is 600000).

- [ ] **Step 3: Implement the changes listed under Files**

- [ ] **Step 4: Run the whole suite, type-check, lint and build**

Run: `npm test && npm run type-check && npm run lint && npm run build`
Expected: all pass. In a worktree, both `build` and `type-check` are needed; see the CLAUDE.md gotcha.

- [ ] **Step 5: Commit**

```bash
git add app/providers.tsx lib/query lib/hooks components/user-menu.tsx
git commit -m "dashboard: restore the last list on reload; sign-out clears it"
```

### Task 3: Seen on preview, headless

**Files:**
- Create: `scripts/e2e-dashboard-on-device.mjs`. Follow `scripts/e2e-maker-email-answer.mjs`: seed one brief under a scenario tag, use `launchLoggedIn` and `BASE`, clean up in `finally`, take a screenshot path from argv[2].

- [ ] **Step 1: Write the script**

Seed a brief titled `Dashboard On Device Test` (owner `test@ibuild4you.com`). Then:
1. `goto(BASE + '/dashboard')`, wait for the card text, and then wait 1.5 s so the throttled save lands.
2. Hold every later `GET /api/projects` for 8 s with `page.route('**/api/projects', async r => { await new Promise(res => setTimeout(res, 8000)); await r.continue() })`, matching only method GET.
3. `page.reload({ waitUntil: 'domcontentloaded' })`. Within 4 s, the card `Dashboard On Device Test` is visible. Print `card painted from the device before the server answered ✓`.
4. `unroute`. Check that localStorage has a key starting with `ibuild4you-rq:` (`page.evaluate`). Sign out through the user menu, and the evaluate shows no such key. Print `sign-out cleared the stored list ✓`.

- [ ] **Step 2: Push the branch to preview and run the script**

Run: `git push origin HEAD:preview --force`, wait for the deploy (1 to 2 minutes), then
`op run --env-file=<preview tpl> -- node scripts/with-preview-env.mjs node scripts/e2e-dashboard-on-device.mjs <scratchpad>/dod.png`
Expected: both ✓ lines, and the cleanup prints the counts it deleted.

- [ ] **Step 3: Commit**

```bash
git add scripts/e2e-dashboard-on-device.mjs
git commit -m "e2e: dashboard list paints from the device on reload (preview)"
```
