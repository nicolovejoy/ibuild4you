// Centralized user-facing copy. Edit this file to change text across the app.
// Organized by context. Functions accept dynamic values; strings are static.

import type { BriefNoteSource, BriefPatchSummary } from '@/lib/types'
import type {
  AskedFor,
  MemoryRefusal,
  RewriteCountKey,
  RoundDraftState,
  RoundFailCode,
} from '@/lib/rounds/types'

export const copy = {
  // --- Invite & nudge messages ---
  invite: {
    // Garm consumer plan Phase 1 / PR A (docs/archive/garm-consumer-plan.md): link-first,
    // not credential-first. resetLink is a Firebase password-setup link minted
    // server-side (lib/auth/ensure-invite-account.ts); it's null if minting
    // failed, which must never leave the recipient stuck — the last line always
    // points them at "Forgot password?" as a self-serve fallback, which also
    // covers the case where the link has since expired.
    body: ({
      projectTitle,
      shareLink,
      resetLink,
    }: {
      projectTitle: string
      shareLink: string
      resetLink: string | null
    }) =>
      [
        `I'm putting together a brief for ${projectTitle} and want your input to shape it.`,
        '',
        `The link below opens a conversation where you can share your thoughts. We'll come back to this link for more conversations over time. The idea is that with Sam, the AI assistant for ibuild4you, we can have asynchronous conversations productively. Feedback encouraged.`,
        '',
        shareLink,
        '',
        `Sign in with Google, or set a password:`,
        resetLink || `Use "Forgot password?" on the sign-in page to set one.`,
        '',
        `(Link expired? "Forgot password?" on the sign-in page always works — that email often lands in junk, so check there and move it to your inbox.)`,
      ].join('\n'),
    emailLabel: 'Invite message',
  },
  nudge: {
    // Just the message body, no share link. Used as the template fallback when
    // AI prep is unavailable; the link is appended separately (mirrors how a
    // saved nudge_message override is handled).
    bodyText: ({
      projectTitle,
      note,
      sessionMode,
    }: {
      projectTitle: string
      note?: string
      sessionMode?: 'discover' | 'converge'
    }) => {
      // A plain notice (2026-11-27): the old mode lines ("Want to dig into a
      // few things from last time.") are gone. sessionMode is still accepted
      // so callers need not change.
      void sessionMode
      return note
        ? `New conversation ready for ${projectTitle}. ${note}`
        : `New conversation ready for ${projectTitle}.`
    },
    body: ({
      projectTitle,
      shareLink,
      note,
      sessionMode,
    }: {
      projectTitle: string
      shareLink: string
      note?: string
      sessionMode?: 'discover' | 'converge'
    }) => [copy.nudge.bodyText({ projectTitle, note, sessionMode }), '', shareLink].join('\n'),
    // The reminder email (#21), also shown to the builder before they send it.
    // A greeting, a few sentences, the link and (when a reply reaches a
    // person) a line saying so. It used to be one sentence and a bare link,
    // which a maker's mail server filed as junk (2026-11-21): a body that is
    // mostly a link reads as phishing. Conversation 1 says what happens there;
    // a later one says Sam picks up where they left off. firstName and
    // sessionNumber are optional and degrade to "Hello," and "Your next
    // conversation". canReply is true only when Reply-To is a person (the
    // builder's send); the cron sends from noreply and leaves the line out.
    reminder: ({
      firstName,
      sessionNumber,
      projectTitle,
      shareLink,
      canReply,
    }: {
      firstName?: string | null
      sessionNumber?: number | null
      projectTitle: string
      shareLink: string
      canReply?: boolean
    }) => {
      // No time estimate (2026-11-27): "It takes about 15 minutes…" is gone.
      let about: string
      if (sessionNumber === 1) {
        about = `Your conversation about ${projectTitle} is ready on iBuild4you. Sam, the assistant, will ask about your idea and keep notes as you go.`
      } else if (sessionNumber) {
        about = `Conversation #${sessionNumber} about ${projectTitle} is ready on iBuild4you. Sam picks up where you left off.`
      } else {
        about = `Your next conversation about ${projectTitle} is ready on iBuild4you.`
      }
      const lines = [
        firstName ? `Hi ${firstName},` : 'Hello,',
        '',
        about,
        '',
        `Here is your link: ${shareLink}`,
      ]
      if (canReply) lines.push('', 'Questions? Reply to this email.')
      return lines.join('\n')
    },
  },

  // Subjects for builder-initiated outbound email (sent via Resend from the
  // builder Settings tab). Bodies reuse copy.invite.body / copy.nudge.* above.
  email: {
    subject: {
      // No quotation marks around the title: a straight double quote makes
      // the mail library encode the whole subject, which spam filters score.
      invite: (projectTitle: string) => `Your brief for ${projectTitle}`,
      nudge: (projectTitle: string) => `New conversation ready for ${projectTitle}`,
      reminder: (projectTitle: string) => `Your conversation for ${projectTitle} is ready`,
      passwordReset: 'Set a new password for iBuild4you',
    },
    // The words shown for the share link in an email's HTML part, in place of
    // the bare URL (lib/email/html.ts, linkLabels).
    linkLabel: (projectTitle: string) => `Open the ${projectTitle} conversation`,
  },

  // Password-reset email. We send this ourselves via Resend rather than letting
  // Firebase send it, so it comes from the same noreply@ibuild4you.com sender
  // as every other email we send — one warmed, DKIM-aligned domain instead of
  // two. A maker's reset mail landed in spam and sat there until the link
  // expired, hence the closing line: asking them to move it to the inbox is the
  // only lever we have on their filter.
  //
  // Deliberately states no expiry duration — Firebase's window is a console
  // setting we don't control, and a wrong number is worse than none.
  passwordResetEmail: ({ resetLink }: { resetLink: string }) =>
    [
      'Someone (probably you) asked to reset the password for your iBuild4you account.',
      '',
      'Set a new password here:',
      resetLink,
      '',
      'If the link has expired by the time you get to it, just tap “Forgot password?” on the sign-in page again — it always works.',
      '',
      "If you didn't ask for this, you can ignore this email. Nothing changes until you set a new password.",
      '',
      'PS — if this landed in your junk folder, please move it to your inbox so our emails reach you next time.',
    ].join('\n'),

  // The project page when the brief cannot be shown (#291). Maker-facing too:
  // lib/copy-maker.ts reads these and holds the French.
  projectPage: {
    notFound: 'This brief was not found. It may have been deleted, or it was not shared with you.',
    loadFailed: 'This brief could not be loaded. Reload the page to try again.',
    backToDashboard: 'Back to your briefs',
  },

  // --- Dashboard ---
  // NOTE: in the UI the umbrella construct is called "brief". The internal data
  // model + API + collection are still named `project` / `projects` (avoiding a
  // sweeping rename across types, routes, tests). User-facing strings here use
  // "brief".
  dashboard: {
    title: 'Your briefs',
    emptyAdmin: 'Create a brief, set it up, and share it with a maker.',
    emptyMaker: "You don't have any briefs yet. Check back soon!",
    turnAwaitingMaker: (name: string) => `Waiting on ${name}`,
    turnYourTurn: 'Your turn',
    turnMakerWaiting: 'Maker waiting — nothing queued',
    activityAgent: (time: string) => `Agent responded ${time}`,
    activityMaker: (name: string, time: string) => `${name} messaged ${time}`,
    activityMakerEmail: (name: string, time: string) => `${name} emailed ${time}`,
    builderActivity: (time: string) => `You edited ${time}`,
    nudgedAt: (time: string) => `Nudged ${time}`,
    prepCopiedAt: (time: string) => `Prep copied ${time}`,
    payloadPastedAt: (time: string) => `Pasted ${time}`,
    newerThanPaste: 'new since paste',
    briefNotUpdating: 'brief not updating',
    sharedAt: (time: string) => `Shared ${time}`,
    // New-brief modal: link to the annotated create payload under /dashboard/docs.
    payloadReference: 'Payload reference',
    archive: 'Archive',
    unarchive: 'Unarchive',
    // Role/turn-state sections (#44). Titles head each group; emptyHint shows on
    // empty role sections only (awaiting/done skip the hint to avoid clutter).
    sections: {
      awaiting: { title: 'Awaiting you' },
      yours: { title: 'Yours', emptyHint: 'No briefs you started.' },
      reviewing: { title: 'Reviewing', emptyHint: 'Nothing to review right now.' },
      contributing: { title: 'Contributing', emptyHint: "No briefs you're contributing to." },
      done: { title: 'Done' },
      archived: { title: 'Archived' },
    },
  },

  // --- Share modal (dashboard) ---
  shareModal: {
    emailLabel: 'Their email address',
    emailPlaceholder: 'sam@example.com',
    emailHelp: "They'll be approved automatically. You'll get a link to send them.",
    successMessage: (email: string) => `${email} has been approved and linked to this brief.`,
    garmSyncFailed:
      "Invited, but the sign-in permission didn't register. They may not be able to sign in yet — it should self-heal within the hour, or re-share to retry now. If they still can't sign in after that, check the reconcile log.",
  },

  // --- Brief tab ---
  brief: {
    riskOwnerMaker: 'Maker',
    riskOwnerBuilder: 'Builder',
    riskOwnerNone: '—',
    riskOwnerLabel: 'Owner',
    importButton: 'Import JSON',
    // One press for the paste and the next step (lib/builder/import-follow-up.ts).
    importAndStart: (n: number) => `Import & start conversation ${n}`,
    importAndRemind: (names: string) => `Import & remind ${names}`,
    // The same three labels once the preview has warned: the press is a second look.
    importAnyway: 'Import anyway',
    importAndStartAnyway: (n: number) => `Import & start conversation ${n} anyway`,
    importAndRemindAnyway: (names: string) => `Import & remind ${names} anyway`,
    importOnlyInsteadOfStart: 'Import without starting',
    importOnlyInsteadOfRemind: 'Import without emailing',
    followUpStartLine: (n: number, names: string) =>
      `Then starts conversation ${n} and emails ${names}.`,
    followUpRemindLine: (n: number, names: string) =>
      `Goes into conversation ${n}, which ${names} has not answered. Then emails ${names} a reminder.`,
    // After an import that stopped on a warning: the same next step, by hand.
    continueAndStart: (n: number, names: string) => `Start conversation ${n} & email ${names}`,
    continueAndRemind: (names: string) => `Email ${names} a reminder`,
    importIgnoredSeedQuestions:
      'This payload includes seed questions, but the brief is in converge mode — seed questions are only sent in discover mode. They were saved and will apply if the mode flips.',
    importIgnoredDirectives:
      'This payload includes builder directives, but the brief is in discover mode — directives are only sent in converge mode. They were saved and will apply if the mode flips.',
    importIgnoredSeedQuestionsForecast:
      'This payload includes seed questions, but the brief is in converge mode — seed questions are only sent in discover mode. They will be saved and will apply if the mode flips.',
    importIgnoredDirectivesForecast:
      'This payload includes builder directives, but the brief is in discover mode — directives are only sent in converge mode. They will be saved and will apply if the mode flips.',
    // Brief size vs. the curation budget the comms agent works to (lib/agent/brief-size.ts)
    briefNearSizeLimit: (chars: number, budget: number) =>
      `This brief is ${chars.toLocaleString('en-US')} characters, close to the ${budget.toLocaleString('en-US')} curation budget. Trim or merge decisions when you next curate it.`,
    briefOverSizeLimit: (chars: number, budget: number) =>
      `This brief is ${chars.toLocaleString('en-US')} characters, over the ${budget.toLocaleString('en-US')} curation budget. It still saves. Trim or merge decisions when you can. The next prep will ask for a whole rewrite.`,
    regenFailedTooLarge: (when: string) =>
      `The note from the last conversation failed on ${when}: the model ran out of room writing it. Try "Write note now" under Details.`,
    regenFailed: (when: string) =>
      `The note from the last conversation failed on ${when}. Try "Write note now" under Details.`,
    // #229 paste guard and notes
    pasteNotFromPrep:
      'This paste was not made from a prep, so no notes were folded. They stay visible to Sam and in the next prep.',
    // brief_patch paste (relay project 4): a payload that carries only what changed.
    pasteBothBriefAndPatch: 'A payload carries either "brief" or "brief_patch", not both.',
    pastePatchNotObject: '"brief_patch" must be an object.',
    patchLocksKept: (topics: string[]) =>
      `Locked, left as it is: ${topics.map((t) => `"${t}"`).join(', ')}.`,
    // One sentence per drop that matched nothing, then the hint for a payload that
    // was already imported (a second import finds its drops already gone). The
    // preview under the paste box (preview true) is worded as a forecast and
    // leaves the hint out: nothing has been imported yet.
    patchDropUnmatched: (
      unmatched: {
        decisions: string[]
        features: string[]
        open_risks: string[]
        queued: string[]
      },
      preview: boolean
    ) => {
      const lead = preview ? 'Will not import' : 'Not imported'
      const sentences = [
        ...unmatched.decisions.map(
          (t) => `${lead}: no decision in the brief has the topic "${t}".`
        ),
        ...unmatched.features.map((t) => `${lead}: no feature in the brief reads "${t}".`),
        ...unmatched.open_risks.map((t) => `${lead}: no risk in the brief reads "${t}".`),
        ...unmatched.queued.map((t) => `${lead}: no queued item in the brief reads "${t}".`),
      ]
      if (!preview) {
        sentences.push(
          'If this payload was already imported, the brief is saved: remove "brief_patch" from the JSON to import the rest, and choose Save anyway if asked.'
        )
      }
      return sentences.join(' ')
    },
    // The line under the paste box for a brief_patch payload. In each group the
    // first non-zero count carries the noun and the rest follow without it.
    // `stamped`: the payload carries a prep stamp, so its notes fold even when
    // nothing in the brief changes. Without a stamp nothing folds.
    patchPreview: (s: BriefPatchSummary, stamped: boolean) => {
      const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)
      // [count, label] pairs: the first non-zero one gets "<n> <noun> <label>".
      const group = (noun: [string, string], parts: Array<[number, string]>) => {
        const used = parts.filter(([n]) => n > 0)
        if (used.length === 0) return null
        return used
          .map(([n, label], i) =>
            i === 0 ? `${n} ${plural(n, noun[0], noun[1])} ${label}` : `${n} ${label}`
          )
          .join(', ')
      }
      const groups = [
        group(
          ['decision', 'decisions'],
          [
            [s.decisions_revised, 'revised'],
            [s.decisions_added, 'added'],
            [s.decisions_dropped, 'dropped'],
          ]
        ),
        group(
          ['risk', 'risks'],
          [
            [s.risks_added, 'added'],
            [s.risks_changed, 'changed'],
            [s.risks_dropped, 'dropped'],
          ]
        ),
        group(
          ['feature', 'features'],
          [
            [s.features_added, 'added'],
            [s.features_dropped, 'dropped'],
          ]
        ),
        group(
          ['queued item', 'queued items'],
          [
            [s.queued_added, 'added'],
            [s.queued_dropped, 'dropped'],
          ]
        ),
        group(['shipped item', 'shipped items'], [[s.shipped_added, 'added']]),
        s.fields_replaced.length > 0 ? `${s.fields_replaced.join(', ')} replaced` : null,
      ].filter((g): g is string => g !== null)
      if (groups.length === 0)
        return stamped ? 'Changes: none. The notes still fold.' : 'Changes: none.'
      return `Changes: ${groups.join(' · ')}`
    },
    // A payload with neither "brief" nor "brief_patch" but a config field is read
    // as an empty patch; when its stamp lists notes, say they will fold.
    patchImplicitFolds: (noteCount: number) =>
      `No "brief" or "brief_patch" in this payload: the brief stays as it is, and ${noteCount} note${noteCount === 1 ? '' : 's'} will be folded.`,
    // A whole "brief" drops a decision by leaving it out, so the preview names them.
    wholeRewriteRemoves: (topics: string[]) =>
      `Whole rewrite: removes ${topics.length} decision${topics.length === 1 ? '' : 's'}: ${topics.map((t) => `"${t}"`).join(', ')}`,
    // A paste also drops queued items and open risks by leaving them out (or by name).
    // The preview names them whole; a queued item that moved to shipped, or a risk a
    // folded note settles, is not listed. Items are compared by their text, so one
    // that was only reworded is named too.
    removesQueued: (items: string[]) =>
      `Removes ${items.length} queued item${items.length === 1 ? '' : 's'} not found in shipped (a reworded one counts): ${items.map((t) => `"${t}"`).join(', ')}`,
    removesRisks: (items: string[]) =>
      `Removes ${items.length} open risk${items.length === 1 ? '' : 's'} that no folded note settles (a reworded one counts): ${items.map((t) => `"${t}"`).join(', ')}`,
    // A patch prepped from an older brief version is not compared with the live
    // brief: its drops and additions would read as failures or as "none".
    patchNotEvaluated: 'Changes: not evaluated, because the brief moved.',
    // Shown under the paste box before Import, for the warnings the import raises after the save.
    previewSizeNear: (chars: number, budget: number) =>
      `After this paste the brief will be ${chars.toLocaleString('en-US')} characters, close to the ${budget.toLocaleString('en-US')} curation budget.`,
    previewSizeOver: (chars: number, budget: number) =>
      `After this paste the brief will be ${chars.toLocaleString('en-US')} characters, over the ${budget.toLocaleString('en-US')} curation budget. It will still save, and the next prep will ask for a whole rewrite.`,
    previewUnstamped:
      'This paste was not made from a prep, so no notes will fold. They stay visible to Sam and in the next prep.',
    patchNoBrief: 'This project has no brief yet. The first one must be a whole "brief".',
    configSaveFailedBriefSaved:
      'The brief is saved, but the rest of the payload was not. Click Import again to retry the rest.',
    stalePrepTitle: 'This prep is out of date',
    stalePrepNote: (count: number, liveVersion: number, prepVersion: number) => {
      const parts: string[] = []
      if (count > 0)
        parts.push(
          `${count} note${count === 1 ? ' was' : 's were'} written after the prep was copied`
        )
      if (liveVersion > prepVersion)
        parts.push(`the brief is now v${liveVersion}, the prep was made from v${prepVersion}`)
      return `${parts.join(', and ')}. Nothing was saved. Save anyway keeps your paste; missed notes stay unfolded, so Sam and the next prep still see them.`
    },
    stalePrepMissedNote: (day: string) => `Note from ${day}`,
    saveAnyway: 'Save anyway',
    savingAnyway: 'Saving…',
    writeNoteNow: 'Write note now',
    writeNoteConfirm:
      'This reads the conversation since the last note and writes a short note of what changed (uses metered API). The brief is not rewritten; the note is folded in at your next curated paste.',
    writeNoteSubmit: 'Write note',
    writeNoteWriting: 'Writing…',
    writeNoteCancel: 'Cancel',
    writeNoteNothingNew: 'Nothing new since the last note.',
    // The writer read something new but found nothing bearing on the brief, so
    // it wrote no note (#276). Not an error: the stretch is marked read.
    writeNoteNothingRelevant:
      'Nothing relevant to the brief was said since the last note, so no note was written.',
    writeNoteFailed: "Couldn't write the note — try again.",
    // Copy prep (#229) failed: nothing reached the clipboard.
    copyPrepBriefChanged: "Couldn't copy the prep — the brief changed while loading. Try again.",
    copyPrepFailed: "Couldn't copy the prep — try again.",
    // The prep was copied, but no conversation has added anything since the
    // brief was last curated. Said so the builder doesn't take an unchanged
    // prep for a new one.
    copyPrepNoNewNotes:
      'Prep copied. There are no new notes since the brief was last curated, so it carries only the brief as it stands.',
    // Same, when the prep still carries build reports: then it is not "only the
    // brief", and the reports notice follows.
    copyPrepNoNewNotesWithReports:
      'Prep copied. There are no new notes since the brief was last curated.',
    // The prep carries unfolded build reports from Code (the build repo's
    // Claude Code). The count is every unfolded report, including any a long
    // prep leaves out for length, since the paste folds them all.
    copyPrepReports: (n: number) =>
      n === 1 ? 'Includes 1 build report from Code.' : `Includes ${n} build reports from Code.`,
    // The reports could not be loaded, so nothing reached the clipboard: a
    // prep that silently lacked them would read as "no new build news".
    copyPrepReportsFailed:
      "Couldn't load the build reports, so the prep was not copied. Try again.",
    newSinceCuration: (n: number) => `New since last curation (${n})`,
    // The heading follows what the note was made from (#276).
    noteHeading: (day: string, from: BriefNoteSource) =>
      from === 'email'
        ? `Email of ${day}`
        : from === 'both'
          ? `Conversation and email of ${day}`
          : `Conversation of ${day}`,
    noteDecision: (topic: string, decision: string) => `Decision: ${topic}: ${decision}`,
    noteRiskAdded: (text: string, owner?: string) =>
      `Open risk${owner ? ` (${owner})` : ''}: ${text}`,
    noteRiskResolved: (text: string) => `Resolved: ${text}`,
    noteReportDecided: (decision: string) => `Report decided: ${decision}`,
    noteLockReversal: (topic: string, proposed: string, reason: string) =>
      `Wants to change locked ${topic}: ${proposed} (${reason})`,
    noteThumbsDown: (excerpt: string, reason?: string) =>
      `👎 on Sam’s reply “${excerpt}”${reason ? `: ${reason}` : ''}`,
    // Email-in: who wrote the emails a note covered (each name once, with the
    // days they wrote), and the flag for an email that was cut to fit.
    fromEmail: (who: string) => `From email: ${who}`,
    emailSender: (name: string, days: string) => `${name} (${days})`,
    emailCut: 'One email was too long to read in full. Check the original.',
    importStayHint: 'Brief updated. Read the note above, then continue.',
    importContinueButton: 'Continue to Conversations',
    emptyTitle: 'No brief yet',
    // #194 — version history on the Brief tab
    history: 'History',
    historyEmpty: 'No earlier versions yet. The first save will create one.',
    historyLoading: 'Loading history…',
    historyError: "Couldn't load history — try again.",
    restore: 'Restore',
    confirmRestore: (version: number) =>
      `Restore v${version}? The current brief is kept in history. Restoring an older version can drop a decision locked since then.`,
    confirmRestoreButton: 'Yes, restore',
    cancelRestore: 'Cancel',
    confirmRestoreLockLoss: (version: number, topics: string[]) =>
      `Restore v${version}? This removes the lock on: ${topics.join(', ')}. The current brief is kept in history.`,
    // #197 — contested locks and the lock-loss guard
    contestedBadge: 'Contested',
    contestedTitle: 'The maker confirmed in conversation that they want this changed — you decide',
    contestedLine: (proposed: string, reason: string) => `Maker wants: ${proposed} — ${reason}`,
    contestAccept: 'Accept, keep locked',
    contestAcceptUnlock: 'Accept and unlock',
    contestDismiss: 'Dismiss',
    contestError: "Couldn't save that — try again.",
    lockLossWarning: (topics: string[]) =>
      `This save removes the lock on: ${topics.join(', ')}. Continue?`,
    lockLossConfirm: 'Yes, save',
    lockLossCancel: 'Cancel',
    sourceLabel: (source: string | null) =>
      (
        ({
          create: 'created',
          paste: 'saved by hand',
          regen: 'regenerated',
          restore: 'restored',
          note: 'contest from conversation',
        }) as Record<string, string>
      )[source ?? ''] ?? 'unknown source',
    // Ferry desk — the copy/paste loop that fronts the Brief tab
    stampCopied: 'Prep copied',
    stampPasted: 'Payload pasted',
    stampMaker: 'Last maker activity',
    never: 'never',
    newerThanPaste: 'newer than your paste',
    // One line under the three stamps: is the last paste still the one the
    // maker has to answer? Nothing is shown before the first paste.
    pasteStatus: {
      current: (when: string, version: number | null, who: string | null) =>
        `The paste of ${when}${version != null ? ` (v${version})` : ''} is current: ${who ?? 'the maker'} has not written since.`,
      used: (when: string, who: string | null) =>
        `The paste of ${when} is used: ${who ?? 'the maker'} has written since. Next: copy the prep.`,
      usedPrepCopied: (when: string, who: string | null) =>
        `The paste of ${when} is used, and you copied the prep after ${who ?? 'the maker'} last wrote. Next: paste the new payload.`,
    },
    // Recency dot on each ferry stamp (also its accessible label)
    recency: { newest: 'Most recent', middle: 'In between', oldest: 'Oldest' },
    copyPrep: 'Copy next-convo prep',
    copied: 'Copied!',
    // "Copy what's new" (next to Copy prep): only the notes, build reports and stamp, for a comms conversation that already has the full prep. The line says why it is off.
    copyWhatsNew: "Copy what's new",
    whatsNewBlocked: {
      nothing_new: 'Nothing new since the last import: no new notes or build reports.',
      no_brief: 'No brief yet, so this round needs the whole brief: copy the full prep.',
      over_budget:
        'The brief is over budget, so this round needs the whole brief: copy the full prep.',
      brief_moved:
        'The brief changed outside the last import, so the comms conversation does not hold it: copy the full prep.',
    },
    details: 'Details',
    detailsHint: 'brief · history · write note · attachments',
    escHint: 'Esc back to dashboard',
    openQuestionsTitle: (name: string) => `Open questions for ${name}`,
    openQuestionsFallbackName: 'the maker',
    openQuestionsCopy: 'Copy as markdown',
    openQuestionsCopied: 'Copied!',
    exportOpenRisks: 'Open risks',
    shipped: 'Shipped',
    queued: 'Queued',
    queuedPlaceholder: 'Add a queued item…',
    shippedEditHint: 'Edit shipped batches in the raw JSON view.',
    pastePlaceholder: 'Paste the JSON from your prep chat here…',
    pastedVersion: (v: number) => `v${v}`,
    versionLine: (version: number | null, sessions: number | undefined) =>
      `${version == null ? 'No brief yet' : `Brief v${version}`}${sessions === undefined ? '' : ` · session ${sessions}`}`,
    // Under the paste box, from the payload's _prep_stamp, before Import is clicked.
    // The stale case matches what the server's paste guard then does (stalePrepNote).
    pasteVersionMatches: (v: number) => `Prepped from v${v} · matches the brief`,
    pasteVersionStale: (prepV: number, liveV: number) =>
      `Brief moved from v${prepV} to v${liveV} since this prep. Re-copy the prep and regenerate. Import will stop and ask before saving.`,
  },

  // --- Chat ---
  chat: {
    agentLabel: 'Sam',
    placeholder: 'Type a message...',
    makerEmptyState: 'Send a message to start the conversation.',
    // Shown in place of makerEmptyState when the agent's automatic greeting
    // (kickoff) failed — a blank chat otherwise reads as broken.
    makerKickoffFailed: "Sam couldn't start the conversation just now — say hello to begin.",
    // Canned greeting when the maker returns but the builder has queued nothing
    // new (#214). Addressed to the maker by first name; names nobody else.
    // Without a name the greeting is just "Hi." FR twin lives in makerCopy.fr.chat.
    nothingQueuedGreeting: (makerFirstName: string | null) =>
      `Hi${makerFirstName ? ` ${makerFirstName}` : ''}. Nothing new from my side today. If something's on your mind, tell me and I'll take notes so it gets picked up.`,
    defaultWelcomeMessage: (projectTitle: string) =>
      `Hey! Welcome to ${projectTitle}. I'm here to help figure out what you're looking for — just a casual conversation, no technical knowledge needed.\n\nWhat's the idea you have in mind?`,
  },

  // --- Auth ---
  auth: {
    welcome: 'Welcome',
    signInPrompt: 'Sign in to continue',
    signInGoogle: 'Sign in with Google',
    signInPassword: 'Sign in with password',
    passwordDivider: 'or sign in with a password',
    passwordLabel: 'Password',
    forgotPassword: 'Forgot password?',
    // Reset mail lands in junk often enough that a maker missed it until the
    // link expired. Asking them to move it to the inbox also trains the filter.
    resetEmailSent: (email: string) =>
      `If an account exists for ${email}, a password reset link is on its way. Check your junk/spam folder too — if it's there, move it to your inbox so our emails stop getting filtered.`,
    // Set-password flow in the account menu (links email/password to the signed-in account)
    setPassword: 'Set a password',
    setPasswordHelp:
      'Add an email + password login so you can sign in without choosing a Google account. We recommend a password manager–generated password.',
    setPasswordSuccess: 'Password set. You can now sign in with your email and password.',
    // Custom Firebase email-action handler at /auth/action. Hosted by us so the
    // set-password form lives on ibuild4you.com — password managers key the
    // saved credential to the domain, and Firebase's own page is on
    // <project>.firebaseapp.com.
    actionResetTitle: 'Set a new password',
    actionResetSuccess: 'Password set. You can sign in with it now.',
    actionRedirecting: (seconds: number) =>
      `Taking you to sign in in ${seconds} second${seconds === 1 ? '' : 's'}…`,
    actionExpiredTitle: 'This link has expired',
    actionExpiredBody:
      'Password links are single-use and time-limited. Tap "Forgot password?" on the sign-in page to get a fresh one.',
    actionInvalidTitle: "This link isn't complete",
    actionInvalidBody:
      'Some email apps trim long links. Try opening it again from the original email, or request a new one from the sign-in page.',
    actionUnsupportedTitle: 'Nothing to do here',
    actionUnsupportedBody: 'That link is for an action this app does not use.',
    notApprovedTitle: 'Hang tight!',
    notApprovedMessage: (email: string) =>
      `Thanks for signing up. Your account (${email}) isn't approved yet. We'll let you know when you're in.`,
    notApprovedWrongAccount: 'Signed in with the wrong account? Sign out and try again.',
    unverifiedTitle: 'Confirm your email address',
    unverifiedMessage: (email: string) =>
      `We couldn't confirm that ${email} is yours. Sign out, then tap "Forgot password?" on the sign-in page: setting a password from the emailed link confirms your address.`,
    signOut: 'Sign out',
  },

  // --- About page ---
  about: {
    title: 'What is iBuild4you?',
    intro: 'an experiment in RAAC - Rapid asynchronous assisted communication',
    whatItIs:
      'Initially conceived as an intake process for friends who wanted my help with coding on various projects, I now see this as a generalized conversation platform that enables people to communicate with each other with the assistance of an agent to facilitate the process. I — meaning Nico, the human behind iBuild4you. Now meet our assistant, Sam:',
    whoIsRoanHeading: 'Meet Sam Scribe',
    whoIsRoan:
      'Sam is the assistant in the middle of the conversation — there to help everyone involved think more clearly and understand each other. Nico (and you!) help tune Sam as this evolves.',
    briefHeading: 'The Brief (project?)',
    briefIntro:
      "What was first called a project (could be better) is now called a brief. It's focused on some topic, and evolves as a series of assisted conversations, with some artifacts at times (one of us uploads some files, say). Sam works within the brief to evolve conversations and help them cover the intended scope.",
    rolesIntroHeading: 'Roles in a brief',
    rolesIntro:
      "I'm trying to formulate the right way to frame the different participants in a conversation. For now we're thinking about originator, contributor, reviewer. In the initial framing it was a Maker and a Builder. Feedback encouraged, always.",
    privacyIntroHeading: 'Privacy - in progress',
    privacy:
      "Your brief should only be visible to the people invited to it, but given that this is an early-stage project, with one developer who has a dozen projects or more, don't share things that are too personal here, please!",
    cta: 'Ready to get started?',
    voiceNote: "This page was written by Nico with Sam's help, and edited by hand.",
  },

  // --- Glossary — single source of truth for terminology ---
  // Used by the About page and as tooltip text across the app.
  // Keep `short` ≤ 90 chars so it works as a hover tooltip.
  //
  // NOTE: RAAC vocab (Sam Scribe / Originator / Contributor / Reviewer /
  // Builder-as-downstream) is the UI's vocabulary — chrome badges resolve role
  // labels via lib/roles/display.ts; builder nav uses Sessions / Setup. The
  // assistant is "Sam" in chat (agentLabel) and "Sam Scribe" on the About page.
  glossary: {
    brief: {
      short:
        'The living document at the center of everything — grows every time someone weighs in.',
    },
    originator: {
      term: 'Originator',
      short: 'The person who brought the idea to this brief. Usually the first to write.',
    },
    contributor: {
      term: 'Contributor',
      short: 'Adds their own voice, questions, and context to the brief alongside the originator.',
    },
    reviewer: {
      term: 'Reviewer',
      short:
        "Annotates and validates — flags what's missing or unclear and steers the next session.",
    },
    conversations: {
      short:
        'Read the conversation as it happened, and send the next round when the current one is done.',
    },
    settings: {
      short: 'Who is on this brief, how Sam talks and follows up, and what the brief connects to.',
    },
    needsSetup: {
      term: 'Needs setup',
      short: "This brief hasn't been shared yet — still needs a link sent.",
      detail:
        "No conversation has started yet. Until you share this brief with the person it's for and they send their first message, Sam has nothing to work with.",
      todo: 'Share the brief link with the requester to start their first conversation.',
    },
  },

  // --- Shared modal (components/ui/Modal.tsx), #287. Screen-reader names only.
  // Maker-facing French twin is in lib/copy-maker.ts (common.closeDialog, dialogFallbackLabel). ---
  modal: {
    close: 'Close',
    // Name for a dialog that has neither a title nor a label.
    untitled: 'Dialog',
  },

  // --- Delete confirmation ---
  deleteProject: {
    warning: "This permanently deletes this brief and all its conversations. This can't be undone.",
  },

  // --- Builder message box under the open conversation (#245). English only. ---
  builderChat: {
    joinConversation: 'Join the conversation',
    placeholder: 'Write to the conversation…',
    samReplies: 'Sam replies',
    samRepliesHint:
      'Off: your message is posted in the conversation (everyone sees it). Sam reads it next turn but does not answer now.',
    send: 'Send',
    samReplying: 'Sam is replying…',
    you: '(you)',
  },

  // --- Loop / feedback (#149, #150) ---
  feedback: {
    requiresIdentity: 'This app requires you to be signed in before sending feedback.',
  },

  // --- Builder Settings tab: per-brief agent model (#189). English only. ---
  agentModel: {
    label: 'Agent model',
    default: 'Default',
    options: {
      'claude-sonnet-4-6': 'Sonnet 4.6',
      'claude-sonnet-5-5': 'Sonnet 5.5',
      'claude-opus-5-5': 'Opus 5.5',
    },
    help: 'Which model Sam talks with on this brief. A change applies from the next conversation. Default follows the app-wide setting.',
  },

  // --- Builder console chrome: the side rail and the page heading. English only. ---
  builderShell: {
    back: 'All briefs',
    renameTitle: 'Click to rename',
    // One line under the brief's title saying what the viewer does here.
    roleLine: {
      originator: 'You started this brief',
      contributor: 'You contribute to this brief',
      reviewer: 'You review this brief',
    },
  },

  // --- Builder Settings tab: people, standing settings, archive, delete. English only. ---
  settings: {
    saving: 'Saving…',
    saved: 'Saved',
    saveFailed: 'Could not save.',
    people: {
      heading: 'People',
      summary: (count: number) => `${count} on this brief`,
      summaryNone: 'No one yet',
      empty: 'No one yet. Invite the person this brief is for, and you get a link to send them.',
      invite: 'Invite someone',
      // A member's one second sign-in address (#306), set from the People list.
      alsoSignsInAs: 'Also signs in as',
      addSignInAddress: 'Add sign-in address',
      removeSignInAddress: 'Remove',
      signInAddressLabel: 'Second sign-in address',
      saveSignInAddress: 'Save',
      cancelSignInAddress: 'Cancel',
      mergeConfirm: (alias: string, name: string) =>
        `${alias} has its own row on this brief. Saving removes that row; ${name} keeps access through this one.`,
    },
    sam: {
      heading: 'Sam',
      summary: (language: string, model: string, remindersOn: boolean) =>
        `${language} · ${model} · reminders ${remindersOn ? 'on' : 'off'}`,
      defaultModel: 'Default model',
      language: "Maker's language",
      languageHelp:
        'Sam talks to the maker in this language from the first message, and link previews use it. The brief itself stays in English.',
      reminders: "Remind the maker by email if they don't respond",
      remindersHelp:
        'Up to 3 emails, 2, 5 and 10 days after a new conversation is ready. They stop the moment the maker replies.',
      hideTitle: "Don't show the brief title in link previews",
      hideTitleHelp:
        'When a link to this brief is pasted into a message, the preview card shows its title. Anyone holding the link can see that card, and messaging apps keep old previews.',
      nextRound: 'What Sam opens with next comes with each paste.',
      nextRoundLink: 'See it on Conversations',
    },
    reminders: {
      sent: (count: number) => `${count} of 3 reminders sent this round`,
      last: (day: string) => ` · last ${day}`,
      dueNow: 'Next reminder: due now (goes out on the next daily run)',
      nextIn: (days: number, day: string) =>
        `Next reminder: in about ${days} day${days === 1 ? '' : 's'} (${day})`,
      noMakerEmail: 'No maker email set. Add one to turn reminders on.',
      capReached: 'All 3 reminders sent. Paused until the maker replies.',
      makerReplied: 'The maker has replied. Reminders are paused.',
      nothingShared: 'No conversation shared yet, so there is nothing to remind about.',
    },
    connections: {
      heading: 'Connections',
      noRepo: 'No repo linked',
      repo: 'GitHub repo',
      repoPlaceholder: 'owner/name, for example nicolovejoy/prntd',
      repoHelp:
        "Links this brief to its codebase so decisions can be shared with sibling briefs. Loop feedback uses the app's own repo, set at /admin/apps.",
    },
    archive: {
      heading: 'Archive',
      help: 'Hides this brief from your dashboard. Nothing is lost, and other people on the brief still see it.',
      archivedHelp:
        'This brief is archived: it is hidden from your dashboard. Other people on the brief still see it.',
      action: 'Archive brief',
      undo: 'Unarchive brief',
    },
    delete: {
      heading: 'Delete',
      action: 'Delete brief',
    },
  },

  // --- Builder Conversations tab: the read-only "Next round" panel. English only. ---
  nextRound: {
    heading: 'Next round',
    pasted: (day: string, version: number | null) =>
      version != null ? `From the paste of ${day} · brief v${version}` : `From the paste of ${day}`,
    neverPasted: 'Nothing pasted yet',
    opening: 'Sam opens with',
    openingDefault: 'The standard welcome. No opening message is set.',
    openingKickoff:
      'No new opening message. Sam greets the maker and picks up where they left off.',
    openingNothingQueued:
      'Nothing new pasted since the maker last spoke. Sam posts a short note saying nothing is queued yet.',
    mode: 'Mode',
    modes: {
      discover: 'Discover',
      converge: 'Converge',
    },
    modeHelp: {
      discover: 'broad exploration, with open questions',
      converge: 'pushing for decisions',
    },
    points: {
      discover: 'Questions to weave in',
      converge: 'Steering toward',
    },
    noPoints: 'None set.',
    nudge: 'Nudge email',
    nudgeDrafted: 'Sam drafts it.',
    readOnly: 'Read only. To change any of this, paste a new payload.',
    pasteLink: 'Go to the paste box on Brief',
    // The banner after a paste, when the header is not on Start. The first
    // applies when the paste reached the open conversation, the second when
    // the config waits for the next one.
    importAppliedToOpen: '; agent config applied to the open conversation',
    importAppliesNext: '; agent config applies from the next conversation',
    // The Brief tab's one-press import also ran the next step.
    importStarted: (n: number) => `Payload loaded. Conversation ${n} started.`,
    importStartedEmailed: (to: string) => `Emailed ${to}. Their replies come back to you.`,
    importReminded: (to: string) => `Reminder emailed to ${to}.`,
    importSuppressed: (to: string) => `Dev: would have emailed ${to} (suppressed on preview).`,
    importStartFailed: (n: number, message: string) =>
      `Conversation ${n} was not started: ${message}. Start it here.`,
    importStartEmailFailed: (n: number, message: string) =>
      `Conversation ${n} started, but the email did not send: ${message}. Use Nudge to send a reminder.`,
    importRemindFailed: (message: string) =>
      `The reminder did not send: ${message}. Use Nudge to send it.`,
    // Under the Start conversation modal's buttons.
    startHint: 'What Sam opens with is under Next round on this tab. A new paste changes it.',
  },

  // --- Builder: the last reminder to the maker, on the Conversations header and the
  // dashboard card. English only; maker viewers never see these. ---
  reminderLine: {
    none: 'No reminder sent since the welcome was posted.',
    emailed: (to: string, when: string) => `Reminder emailed to ${to}, ${when}.`,
    copied: (when: string) => `Reminder text copied ${when}. The app did not send it.`,
    automatic: (when: string) => `Automatic reminder emailed ${when}.`,
    // A stamp with no stored method (recorded before 2026-11-23). A send that
    // delivered nothing (all recipients suppressed on preview) records nothing.
    recorded: (when: string) =>
      `Reminder recorded ${when}. The app did not save whether it was emailed or copied.`,
  },

  // --- Admin: Loop feedback inbox bulk actions (#232). English only. ---
  adminFeedback: {
    showArchived: 'Show archived',
    archivedBadge: 'Archived',
    selectRow: 'Select',
    selectAll: 'Select all shown',
    selectedCount: (n: number) => `${n} selected`,
    archiveSelected: 'Archive selected',
    unarchiveSelected: 'Unarchive selected',
    // #305: bulk state change, the same as the per-item status control.
    closeSelected: 'Close selected',
    reopenSelected: 'Reopen selected',
    deleteSelected: 'Delete selected',
    confirmDelete: (n: number) =>
      `Delete ${n} feedback item${n === 1 ? '' : 's'} for good? This cannot be undone. Linked GitHub issues are left alone.`,
    bulkFailed: (failed: number, total: number) => `${failed} of ${total} could not be changed.`,
    statusHeading: 'Status',
    statusFilter: 'Filter by status',
    statusSelect: 'Status',
    statusAll: 'all',
    statusLabels: { open: 'Open', closed: 'Closed' },
    // One-click GitHub issue from the notification email (#281 PR 2).
    makeIssueInProgress: 'An issue for this item is being made right now. Try again in a moment.',
    makeIssueTimeout:
      'GitHub did not answer in time. An issue may have been made: look in the repo before trying again.',
    emailMakeIssueLabel: 'Make GitHub issue',
    makeIssueWorking: 'Making the GitHub issue…',
    makeIssueDone: 'Issue made. Opening it on GitHub…',
    makeIssueDoneLink: 'Open it',
    makeIssueBusy: 'An issue for this item is still being made. Try again in a moment.',
    makeIssueForbidden:
      'You cannot make GitHub issues for this app. An owner of the app can give you access.',
    makeIssueNotFound: 'This feedback item no longer exists, so no issue was made.',
    makeIssueNoRepo:
      'This app has no GitHub repo set, so no issue was made. An admin can set one in the app settings.',
    makeIssueFailed: (message: string) => `No issue was made. ${message}`,
    makeIssueNoUrl: 'The server answered without an issue link.',
    makeIssueHttp: (status: number) => `The server answered ${status}.`,
    makeIssueNetwork: 'Could not reach the server.',
    makeIssueRetry: 'Try again',
  },

  // --- Admin: Loop apps (/admin/apps). Admin screens are English only; the
  // French twins in lib/copy-maker.ts cover maker-facing text, not admin. ---
  adminApps: {
    readKeyHeading: 'Read key',
    readKeyNote:
      'Lets this app’s server read its own feedback through /api/feedback/read. Server-to-server only, never put it in a browser. Sender emails are never returned.',
    readKeyNone: 'No key yet.',
    readKeyMinted: 'Minted',
    readKeyLastUsed: 'last used',
    readKeyNeverUsed: 'never used',
    readKeyMint: 'Mint key',
    readKeyRotate: 'Rotate key',
    readKeyRevoke: 'Revoke',
    readKeyConfirmRotate: 'Rotate the key? The current key stops working immediately.',
    readKeyConfirmRevoke: 'Revoke the key? The host app loses access immediately.',
    readKeyRevealNote: 'Copy it now. It will not be shown again.',
    readKeyCopy: 'Copy',
    readKeyCopied: 'Copied',
    readKeyLoading: 'Loading…',
    readKeyError: 'Could not change the read key.',
    readKeyLoadError: 'Could not load the read key status.',
    cardLabel: 'Loop apps',
    pageTitle: 'Loop apps',
    appFilter: 'App',
    allApps: 'All apps',
    newApp: 'New app',
    slugLabel: 'Slug',
    slugHint: 'Kebab-case, e.g. byside. This is the projectId the widget sends.',
    nameLabel: 'Name',
    repoLabel: 'GitHub repo (optional)',
    repoHint: 'owner/name, used when converting feedback to an issue.',
    create: 'Create app',
    creating: 'Creating…',
    errorInvalidSlug:
      'That slug is not valid. Use lowercase letters, digits and single dashes, up to 64 characters.',
    errorSlugTaken: 'That slug is already in use by another app (as its slug or a legacy slug).',
    errorGeneric: 'Could not create the app.',
    noApps: 'No apps yet.',
    colName: 'Name',
    colSlug: 'Slug',
    colLegacy: 'Legacy slugs',
    colRepo: 'GitHub repo',
    colIdentity: 'Identity required',
    yes: 'yes',
    no: 'no',
    open: 'Open',
    settings: 'Settings',
    requiresIdentity: 'Require a verified identity to send feedback',
    save: 'Save',
    saving: 'Saving…',
    saved: 'Saved',
    saveFailed: 'Save failed.',
    feedbackHeading: 'Feedback',
    notFound: 'App not found.',
    yourApps: 'Your apps',
    accessLabel: 'Your access',
    accessOwner: 'Owner',
    accessCollaborator: 'Collaborator',
    adminsHeading: 'Admins',
    adminsNote:
      'Kept in Garm. Owners can add and remove people; collaborators can read and act on feedback.',
    addAdmin: 'Add',
    removeAdmin: 'Remove',
    roleOwner: 'Owner',
    roleCollaborator: 'Collaborator',
    roleViewer: 'Viewer',
    emailLabel: 'Email',
    addedLabel: 'Added',
    errorLastOwner: 'This is the app’s last owner. Add another owner first.',
    errorAlias: 'That address is an alias in Garm. Use the person’s main address.',
    errorNotOwner: 'Garm says you are not an owner of this app.',
    errorGarmDown: 'Garm is unavailable right now. Nothing was changed.',
    appHidden: 'Garm no longer lists this app, so its admins are not managed here.',
    noAccessApps: 'You do not administer any apps yet.',
  },

  // --- Build status key (Settings tab > Connections, system admin only). English
  // only, like the other admin screens. ---
  buildStatusKey: {
    heading: (repo: string) => `Build status key for ${repo}`,
    needsFullRepo: 'Set the GitHub repo to owner/name to mint a build status key.',
    none: 'No key yet.',
    minted: (day: string) => `Minted ${day}`,
    lastUsed: (day: string) => `last used ${day}`,
    mint: 'Mint',
    mintNew: 'Mint a new key',
    revoke: 'Revoke',
    confirmMintNew: 'Mint a new key? The current key stops working at once.',
    confirmRevoke: 'Revoke the key? Reports from the build repo stop being accepted at once.',
    keyLabel: 'Build status key',
    shownOnce: 'Shown once. Minting again stops the old key at once.',
    opLabel: '1Password command',
    // The key is never part of this line: `read -rs` asks for it without echo,
    // jq builds the item JSON, and op reads it from stdin. Nothing in it is an
    // unquoted zsh glob. `$K` and `$p` are shell and jq variables, not
    // template placeholders (no braces), so they reach the line as written.
    opCommand: (repo: string) =>
      `read -rs "K?Paste key: " && echo && jq -n --arg p "$K" '{title:"ibuild4you-build-status-${repo.replace('/', '-')}",category:"PASSWORD",fields:[{id:"password",type:"CONCEALED",purpose:"PASSWORD",value:$p}]}' | op item create --vault dev-secrets --format json | jq -r '.title + " saved in " + .vault.name'; unset K`,
    opNote: 'Run this, then paste the key at the "Paste key:" prompt.',
    copy: 'Copy',
    copied: 'Copied',
    loading: 'Loading…',
    error: 'Could not change the build status key.',
    loadError: 'Could not load the build status key.',
  },

  // The project's email address (Settings tab > Connections). Builder side, English only.
  projectEmail: {
    heading: 'Project email',
    none: 'No address yet.',
    create: 'Create project email address',
    howTo: 'Keep this address on CC when you email the maker. It never replies.',
    addressLabel: 'Project email address',
    recentHeading: 'Received',
    noneReceived: 'Nothing received yet.',
    showMore: (n: number) => `Show ${n} more`,
    showFewer: 'Show fewer',
    noSubject: '(no subject)',
    // A received email: day (Pacific), who, their role, subject.
    recentRow: (day: string, name: string, role: string, subject: string) =>
      `${day} · ${name} (${role}) · ${subject}`,
    roles: { maker: 'maker', builder: 'builder' },
    droppedNotMember: (n: number) =>
      `${n} ${n === 1 ? 'email was' : 'emails were'} ignored because the sender is not on this project. To have their mail read, add them as a member.`,
    // `from` is empty when the sender was not kept. A resend fails the same
    // check, so the line says what works instead.
    droppedAuthFailed: (n: number, from: string) =>
      `${n} ${n === 1 ? 'email' : 'emails'}${from ? ` from ${from}` : ''} ${n === 1 ? 'was' : 'were'} not read: the sender check failed for ${from ? 'that address' : 'the sender’s address'}. Ask ${from ? 'them' : 'the sender'} to paste what they wrote into the conversation.`,
    // The counts are running totals, so this is told in the past.
    droppedOverLimit: (n: number) =>
      `${n} ${n === 1 ? 'email was' : 'emails were'} not read: the project had reached its daily limit and took no more email that day.`,
    // Shown once under the dropped lines: the Pacific day of the latest one.
    droppedLastAt: (day: string) => `Last one: ${day}.`,
    copy: 'Copy',
    copied: 'Copied',
    loading: 'Loading…',
    error: 'Could not create the project email address.',
    loadError: 'Could not load the project email address.',
    // A row opens the email as the note writer read it (builder only).
    openFrom: (day: string, name: string, role: string) => `${day} · ${name} (${role})`,
    openRepeat:
      'This email repeats an earlier one from the same sender, so the note writer skipped it.',
    openNothingNew: 'Nothing in this email was new: every line was already held.',
    openTruncated: 'This email was longer than the app keeps. The end of it was cut.',
    openQuoted: (label: string) => `Quoted, written by ${label}`,
    openContext: 'Already recorded, shown for context',
    openInside: (by: string) => `Written inside the quote by ${by}`,
    openError: 'Could not load this email.',
  },

  // Round drafts: the app drafts a brief's next round for its owner. Builder side, English only.
  rounds: {
    failureSubject: (title: string) => `No round drafted for ${title}`,
    // `reason` is one of failureReason: lower case, no full stop.
    failureBody: (reason: string) =>
      `No round drafted for this brief: ${reason}. The manual path works as before.`,
    failureReason: {
      no_brief: 'the brief has no content yet',
      // Only a draft stored before the curator could rewrite carries over_budget.
      over_budget: 'the brief is over its size budget',
      rewrite_over_budget: 'the rewritten brief was still over the size budget',
      model_failed: 'the drafting model did not return a usable answer',
      invalid_payload: 'the drafted round was not a valid paste',
      drop_unmatched: 'the drafted round dropped text that is not in the brief',
      no_welcome: 'the drafted round had no welcome message for the maker',
    } satisfies Record<RoundFailCode, string>,
    // The second paragraph of a rewrite_over_budget failure email. Characters.
    failureRewriteSizes: (before: number, after: number, budget: number) =>
      `The brief was ${before.toLocaleString('en-US')} characters before the rewrite and ${after.toLocaleString('en-US')} after it. The budget is ${budget.toLocaleString('en-US')}, so the rewrite is ${(after - budget).toLocaleString('en-US')} over.`,
    // The approval email: what a drafted round asks the owner to approve.
    approval: {
      // One revised decision: the topic, the text it had and the text it gets.
      revised: (topic: string, was: string, now: string) => `${topic}: was "${was}", now "${now}"`,
      subject: (title: string, n: number, name: string) =>
        `Round ready: ${title}, conversation ${n} for ${name}`,
      // What pressing Approve does, as the email's first line.
      firstLine: (kind: 'start' | 'remind', n: number, name: string) =>
        kind === 'start'
          ? `Approve imports this round, starts conversation ${n} and emails ${name} the invitation.`
          : `Approve imports this round into conversation ${n} and emails ${name} a reminder.`,
      // A rewrite round: the curator rewrote the whole over-budget brief.
      subjectRewrite: (title: string, n: number, name: string) =>
        `Round ready, brief rewritten: ${title}, conversation ${n} for ${name}`,
      firstLineRewrite: (kind: 'start' | 'remind', n: number, name: string) =>
        kind === 'start'
          ? `Approve replaces the whole brief with a shorter rewrite, starts conversation ${n} and emails ${name} the invitation.`
          : `Approve replaces the whole brief with a shorter rewrite, imports this round into conversation ${n} and emails ${name} a reminder.`,
      // Sizes are character counts; `budget` is BRIEF_CHAR_BUDGET.
      rewriteSize: (before: number, after: number, budget: number) =>
        `The brief was over its size budget of ${budget.toLocaleString('en-US')} characters, so the curator rewrote all of it: ${before.toLocaleString('en-US')} characters before, ${after.toLocaleString('en-US')} after.`,
      rewriteCountLabels: {
        decisions: 'decisions',
        features: 'features',
        open_risks: 'open risks',
        queued: 'queued items',
        shipped_items: 'shipped items',
      } satisfies Record<RewriteCountKey, string>,
      // `parts` is one "label N to M" per kind, in rewriteCountLabels order.
      rewriteCounts: (parts: string[]) => `Entries before and after: ${parts.join(', ')}.`,
      rewriteChanges:
        'What the rewrite changes (a reworded entry shows as one dropped and one new):',
      rewriteLocksRestored: (topics: string[]) =>
        `Locked decisions the rewrite left out or reworded, kept as they were: ${topics.join(', ')}`,
      // Stands in for the maker's first name when there is none.
      makerFallback: 'the maker',
      // One risk whose owner changed: its text and who has it now.
      reassigned: (text: string, owner: 'maker' | 'builder') => `${text}: now with the ${owner}`,
      // The brief's text fields, as fields_replaced names them.
      fieldLabels: {
        problem: 'Problem',
        target_users: 'Target users',
        constraints: 'Constraints',
        additional_context: 'Additional context',
      },
      newFrom: (name: string) => `New from ${name}:`,
      // One label per list of what the patch changes, in the order shown.
      askedLabels: {
        new_decisions: 'New decisions',
        revised_decisions: 'Revised decisions',
        decisions_dropped: 'Decisions dropped',
        new_queued: 'New queued items',
        queued_dropped: 'Queued items dropped (not found in shipped)',
        new_features: 'New features',
        features_dropped: 'Features dropped',
        new_risks: 'New risks',
        risks_reassigned: 'Risks reassigned',
        risks_dropped: 'Open risks dropped (no note settles them)',
        risks_settled: 'Risks settled by a note',
        shipped_added: 'Shipped',
        shipped_removed: 'Shipped items removed',
        fields_replaced: 'Brief fields replaced',
      } satisfies Record<keyof AskedFor, string>,
      // Above the lists when the round takes open risks or queued items out
      // unanswered. Counts are the whole lists, not the capped ones; a count of
      // 0 leaves its part out.
      dropsLine: (risks: number, queued: number) => {
        const parts: string[] = []
        if (risks > 0) {
          parts.push(`${risks} open ${risks === 1 ? 'risk' : 'risks'} that no note settles`)
        }
        if (queued > 0) {
          parts.push(`${queued} queued ${queued === 1 ? 'item' : 'items'} not found in shipped`)
        }
        return `Approving takes out of the brief: ${parts.join(', ')}. Listed below; an item that was only reworded is listed too.`
      },
      // The last bullet of a dropped list cut at DROP_LIST_CAP.
      dropsMore: (n: number) => `and ${n} more, listed on the Review page`,
      nothingChanges: 'Nothing in the brief changes.',
      // The short block at the top of the round email and the Review page.
      removedHeading: 'Removed from the brief:',
      removedMore: (n: number) => `and ${n} more`,
      concernsLine: (count: number, first: string) =>
        count === 1 ? `Concern: ${first}` : `Concerns: ${count}. First: ${first}`,
      firstQuestion: (name: string, question: string) => `${name} will be asked first: ${question}`,
      pageLabel: 'See the whole round',
      // `parts` is one "label N to M" per kind, in rewriteCountLabels order.
      rewriteCountsLine: (before: number, after: number, parts: string[]) =>
        `Rewritten: ${before.toLocaleString('en-US')} characters before, ${after.toLocaleString('en-US')} after · ${parts.join(', ')}`,
      // The model's own words, shown after the lists code derived.
      curatorSummary: "The curator's summary:",
      // `languageName` is null for English.
      welcomeHeading: (name: string, languageName: string | null) =>
        languageName
          ? `The welcome ${name} will get (in ${languageName}):`
          : `The welcome ${name} will get:`,
      pasteBoxLine: 'The line under the paste box:',
      otherChanges: 'Other changes:',
      sessionMode: (mode: string) => `Session mode: ${mode}`,
      seedQuestions: 'Seed questions:',
      directives: 'Builder directives:',
      context: 'Context:',
      importWarnings: 'Import warnings:',
      concerns: "The curator's concerns:",
      memoryRewritten: (names: string[]) =>
        `Memory files rewritten on approve: ${names.join(', ')}`,
      memoryRefused: 'Memory updates refused:',
      // One refused file. `reason` is one of memoryRefusalReason.
      memoryRefusedItem: (file: string, reason: string) => `${file} (${reason})`,
      memoryRefusalReason: {
        unknown_file: 'not one of the memory files',
        over_file_cap: 'longer than one memory file may be',
        over_total_cap: 'the memory files together would be too long',
      } satisfies Record<MemoryRefusal['reason'], string>,
      contested: (topics: string[]) =>
        `A contested lock is waiting on the brief: ${topics.join(', ')}`,
      // The two link labels. In the text body each is also the line above its
      // URL (linkLine); in the HTML it is the link's own text.
      approveLabel: (name: string) => `Approve and send to ${name}`,
      editLabel: 'Open in the Brief tab to edit',
      linkLine: (label: string) => `${label}:`,
      footer: (version: number, notes: number, reports: number, costUsd: number, draftId: string) =>
        `Made from brief v${version}, ${notes} ${notes === 1 ? 'note' : 'notes'} and ${reports} ${
          reports === 1 ? 'build report' : 'build reports'
        }. Cost $${costUsd.toFixed(2)}. Draft ${draftId}.`,
    },
    // The /rounds/<id> page: the approval link's landing page and the review of a draft.
    page: {
      // The box above the draft that names what approving takes out of the brief.
      dropsHeading: 'Approving takes these out of the brief',
      dropsRisks: 'Open risks no note settles',
      dropsQueued: 'Queued items not found in shipped',
      // Under the heading: the lists compare text, so a reworded item shows up too.
      dropsHint: 'An item that was only reworded is listed too: check the new and shipped lists.',
      // The short block the page opens with. The heading says "the curator's
      // reason for each" only when at least one removed item has a curator sentence.
      removedHeading: 'Removed from the brief',
      removedHeadingReasons: "Removed from the brief (the curator's reason for each)",
      removedKind: { risk: 'Open risk', queued: 'Queued item' },
      editInBrief: 'Open in the Brief tab to edit',
      // The closed sections under the state area.
      sections: {
        decisions: 'Decisions',
        risks: 'Risks',
        queued: 'Queued, features and shipped',
        welcome: 'The welcome',
        settings: 'Directives and settings',
        concerns: (n: number) => `All concerns (${n})`,
        memory: 'Memory files',
        provenance: 'Cost and provenance',
      },
      working: 'Applying the round…',
      savedBrief: (v: number) => `The brief is saved as v${v}.`,
      started: (n: number) => `Conversation ${n} is started.`,
      // `list` is the addresses, joined.
      emailed: (list: string) => `Emailed ${list}.`,
      emailSuppressed: 'No email went out: this site does not send to that address.',
      reminded: (list: string) => `The reminder went to ${list}.`,
      stepNone:
        'The conversation changed after this draft was made, so nothing was started and no one was emailed. Decide the next step on Conversations.',
      failedConfig:
        'The brief is saved, but the conversation settings were not, so nothing was started. Press Draft the round now on the Brief tab for a new draft.',
      failedStart:
        'The brief and the settings are saved, but the conversation did not start. Press Start on Conversations.',
      failedEmail: (n: number) =>
        `Conversation ${n} is started, but the email did not go. Press Nudge on Conversations.`,
      // failedEmail for a round whose step was a reminder.
      failedReminder:
        'The import is done, but the reminder did not go. Press Nudge on Conversations.',
      // `names` is the memory file names, joined.
      memory: (names: string) => `Memory files rewritten: ${names}.`,
      openConversations: 'Open Conversations',
      openBrief: 'Open the Brief tab',
      busy: 'Another approval of this round is still running.',
      stale:
        'The brief moved after this draft was made, so it was not applied. A new draft is being made; this can take a few minutes.',
      rebuilt: 'The new draft is ready. Its email is on its way.',
      rebuiltLink: 'Review the new draft',
      rebuildFailed: (reason: string) => `No new draft was made: ${reason}`,
      // Reasons for rebuildFailed when POST /api/rounds refuses.
      rebuildBusy: 'another draft of this brief is being made.',
      rebuildDailyCap: 'the daily limit on drafts is reached.',
      // Why a draft is closed, one sentence per state that is not pending.
      closed: {
        superseded: 'A paste by hand replaced this draft.',
        dismissed: 'This draft was dismissed.',
        expired: 'This draft is more than seven days old and has expired.',
        stale: 'The brief moved after this draft was made.',
        failed: 'This draft failed and cannot be approved.',
        apply_failed: 'This draft was not applied.',
      } satisfies Record<Exclude<RoundDraftState, 'pending' | 'applying' | 'applied'>, string>,
      interrupted:
        'The approval was interrupted before it finished. Check the brief and Conversations before doing anything else.',
      applyFailed: (message: string) => `Nothing was saved: ${message}`,
      forbidden: 'Only an owner of this brief can approve a round.',
      notFound: 'This draft does not exist.',
      approveButton: 'Approve and send',
      dismissButton: 'Dismiss',
      retry: 'Try again',
      network: 'The request did not go through.',
      // An answer the page cannot read.
      http: (status: number) => `The server answered with status ${status}.`,
    },
    // The Brief tab's line about a drafted round (builders only, so English).
    desk: {
      // `day` is a calendar day in Pacific time, like "Dec 3".
      waiting: (day: string) => `A drafted round waits for your approval, made ${day}.`,
      review: 'Review',
      dismiss: 'Dismiss',
      dismissFailed: 'The dismiss did not go through.',
      draftNow: 'Draft the round now',
      drafting: 'Drafting… this can take a few minutes.',
      ready: 'A draft is ready.',
      alreadyWaiting: 'A draft is already waiting.',
      failed: (message: string) => `No draft was made: ${message}`,
      busy: 'A draft is already being made. Try again in a few minutes.',
      dailyCap: 'Three drafts have been made for this brief today. The next one is possible tomorrow.',
      error: 'The draft did not go through.',
    },
  },

  // --- General ---
  loading: 'Loading...',
}

// Display name formatter: first name + last initial (e.g. "Sam L")
export function formatDisplayName(
  firstName?: string | null,
  lastName?: string | null
): string | null {
  if (!firstName) return null
  if (lastName) return `${firstName} ${lastName.charAt(0)}`
  return firstName
}

// Short maker name for inline references: first name, else the email local-part,
// else a generic fallback. Centralizes the `first || email.split('@')[0] || …`
// ladder repeated across the dashboard, builder view, and the notify cron.
export function getMakerShortName(
  firstName?: string | null,
  email?: string | null,
  fallback = 'maker'
): string {
  return firstName || email?.split('@')[0] || fallback
}
