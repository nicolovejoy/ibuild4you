'use client'

import React, { useId, useMemo, useState } from 'react'
import { Upload, ClipboardCopy, Check, ChevronRight, ChevronDown } from 'lucide-react'
import { LoadingButton } from '@/components/ui/LoadingButton'
import { StatusMessage } from '@/components/ui/StatusMessage'
import { copy } from '@/lib/copy'
import { parseNextConvoPayload, type SessionMode } from '@/lib/api/import-payload'
import { pastePreview, type PasteWarnings } from '@/lib/brief/paste-preview'
import type { BriefContent, BriefNote } from '@/lib/types'
import type { FerryStamp, FerryStamps, StampRecency } from '@/lib/builder/ferry-stamps'
import type { ImportFollowUp } from '@/lib/builder/import-follow-up'
import type { WhatsNewBlock } from '@/lib/builder/whats-new'

// The Brief tab's "ferry desk": copy the prep out (the full prep, or only
// what's new), paste the payload back, Import. Purely presentational — BriefTab
// owns data, mutations and the clipboard; this component only lays it out and
// reports clicks.

type FerryDeskProps = {
  stamps: FerryStamps
  briefVersion: number | null
  briefContent: BriefContent | null // the live brief, for the paste preview; null before it loads or when none
  unfoldedNotes?: BriefNote[] // notes a stamped paste folds: the risks they settle are not named as removed
  sessionMode?: SessionMode // the project's session_mode; undefined while the project loads
  sessionCount: number | undefined // undefined while sessions load: the line omits it
  pasteValue: string
  onPasteChange: (v: string) => void
  pasteError: string | null
  importing: boolean
  // This exact paste already saved its brief and only the rest failed. The brief
  // moved because of it, so the version and preview lines would be untrue.
  pasteBriefSaved?: boolean
  // What the builder read under the box when pressing: null when no preview was
  // showing (the paste's brief is already saved).
  onImport: (shown: PasteWarnings | null) => void
  // What the Import button also does after the import (start the next
  // conversation, or remind the maker). 'none' = plain import, one button.
  followUp?: ImportFollowUp
  onImportOnly?: (shown: PasteWarnings | null) => void // the import alone, when a follow-up is offered
  copyingPrep: boolean
  prepCopied: boolean // 2s "Copied!" flash state owned by parent
  onCopyPrep: () => void
  copyingWhatsNew: boolean // the short prep ("Copy what's new") is being built
  whatsNewCopied: boolean // 2s "Copied!" flash state owned by parent
  onCopyWhatsNew: () => void
  whatsNewBlocked: WhatsNewBlock // why "Copy what's new" is off, or null when it can be pressed
  copyPrepDisabled?: boolean // e.g. while the project is still loading (#215)
  onEscapeEmpty: () => void // parent navigates to /dashboard
  textareaRef?: React.Ref<HTMLTextAreaElement>
  notices?: React.ReactNode // post-import notes, shown right under the actions
  openQuestions?: React.ReactNode // maker-owned open risks card (#220)
  roundDraft?: React.ReactNode // the drafted-round line, under the stamp cards (owners only)
  children: React.ReactNode // Details body
}

// Newest green → oldest red, so the order of the three reads at a glance.
// Full class names (not built from parts) so Tailwind keeps them.
const RECENCY_STYLE: Record<StampRecency, { border: string; dot: string }> = {
  newest: { border: 'border-l-emerald-500', dot: 'bg-emerald-500' },
  middle: { border: 'border-l-amber-500', dot: 'bg-amber-500' },
  oldest: { border: 'border-l-red-500', dot: 'bg-red-500' },
}

function StampCard({
  testId,
  label,
  stamp,
  subLine,
  hot = false,
}: {
  testId: string
  label: string
  stamp: FerryStamp
  subLine?: string
  hot?: boolean
}) {
  const recency = stamp.recency ? RECENCY_STYLE[stamp.recency] : null
  return (
    <div
      data-testid={testId}
      className={`rounded-lg border border-l-4 border-brand-line bg-white px-3 py-2 ${recency?.border ?? ''}`}
    >
      <div className="flex items-center gap-1.5 text-xs text-brand-ink-soft">
        {stamp.recency && recency && (
          <span
            role="img"
            aria-label={copy.brief.recency[stamp.recency]}
            title={copy.brief.recency[stamp.recency]}
            className={`inline-block h-2 w-2 rounded-full ${recency.dot}`}
          />
        )}
        {label}
      </div>
      <div className="text-sm font-medium text-brand-navy">
        {stamp.absolute || copy.brief.never}
      </div>
      {subLine && (
        <div className={`text-xs ${hot ? 'text-brand-navy' : 'text-brand-ink-soft'}`}>{subLine}</div>
      )}
    </div>
  )
}

export function FerryDesk({
  stamps,
  briefVersion,
  briefContent,
  unfoldedNotes,
  sessionMode,
  sessionCount,
  pasteValue,
  onPasteChange,
  pasteError,
  importing,
  pasteBriefSaved = false,
  onImport,
  followUp = { kind: 'none' },
  onImportOnly,
  copyingPrep,
  prepCopied,
  onCopyPrep,
  copyingWhatsNew,
  whatsNewCopied,
  onCopyWhatsNew,
  whatsNewBlocked,
  copyPrepDisabled = false,
  onEscapeEmpty,
  textareaRef,
  notices,
  openQuestions,
  roundDraft,
  children,
}: FerryDeskProps) {
  // Collapsed by default: the ferry loop is the page; the brief, history,
  // regen and attachments are one labelled click away.
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()

  const { copied, pasted, maker } = stamps
  const pastedSub = [pasted.relative, pasted.version != null ? copy.brief.pastedVersion(pasted.version) : '']
    .filter(Boolean)
    .join(' · ')
  const makerSub = [
    maker.who,
    maker.relative,
    maker.newerThanPaste ? copy.brief.newerThanPaste : '',
  ]
    .filter(Boolean)
    .join(' · ')

  // Whether the last paste is still the one the maker has to answer. The
  // 'used' states are the builder's move, so they are set in stronger ink.
  const pasteStatusLine =
    stamps.pasteStatus === 'current'
      ? copy.brief.pasteStatus.current(pasted.absolute, pasted.version, maker.who)
      : stamps.pasteStatus === 'used'
        ? copy.brief.pasteStatus.used(pasted.absolute, maker.who)
        : stamps.pasteStatus === 'used_prep_copied'
          ? copy.brief.pasteStatus.usedPrepCopied(pasted.absolute, maker.who)
          : null

  // Which brief version the pasted payload was prepped from, shown before
  // Import, and not while an import runs, so a stale paste is visible up
  // front. Nothing when the box is empty, the JSON doesn't parse yet, or
  // there is no prep stamp.
  const pasteVersionLine = useMemo(() => {
    if (pasteValue.trim() === '' || briefVersion == null) return null
    const parsed = parseNextConvoPayload(pasteValue)
    if (!parsed.ok || !parsed.value.stamp) return null
    const prepV = parsed.value.stamp.brief_version
    return prepV < briefVersion
      ? { text: copy.brief.pasteVersionStale(prepV, briefVersion), stale: true }
      : { text: copy.brief.pasteVersionMatches(prepV), stale: false }
  }, [pasteValue, briefVersion])

  // What the pasted payload will change, shown before Import.
  const preview = useMemo(
    () => pastePreview(pasteValue, briefContent, briefVersion, sessionMode, unfoldedNotes),
    [pasteValue, briefContent, briefVersion, sessionMode, unfoldedNotes]
  )

  // The lines under the box describe a paste not yet imported. While an import
  // runs they would be recomputed against the brief that import just saved (its
  // save refetches the brief before the project PATCH answers) and flash a false
  // "Brief moved …" until the box clears. The builder read them before pressing.
  const showPasteLines = !importing
  // The two lines that judge the paste against the live brief.
  const showPasteCheck = showPasteLines && !pasteBriefSaved
  // The warnings the builder read, for the press. Nothing was read while the
  // paste's brief is already saved.
  const shownAtPress = showPasteCheck ? preview.warnings : null
  // A warning line turns the Import button amber and says "anyway". The lines are
  // hidden while an import runs, but the button keeps what the press was made
  // with: the preview, recomputed against the brief the import just saved, could
  // read differently.
  const previewWarns = !pasteBriefSaved && preview.lines.some((l) => l.warn)
  const [warnedAtPress, setWarnedAtPress] = useState<boolean | null>(null)
  const showsWarning = importing && warnedAtPress !== null ? warnedAtPress : previewWarns
  const press = (run: (shown: PasteWarnings | null) => void) => {
    setWarnedAtPress(previewWarns)
    run(shownAtPress)
  }

  // The page-level useEscapeBack ignores keydowns inside a textarea, so the
  // paste box handles Escape itself: empty box → leave, filled box → blur
  // (so a stray Esc never throws away a pasted payload). stopPropagation
  // keeps any outer Escape listener from firing a second time.
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    if (pasteValue.trim() === '') onEscapeEmpty()
    else (e.target as HTMLTextAreaElement).blur()
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <span data-testid="brief-version" className="text-base font-semibold text-brand-navy">
          {copy.brief.versionLine(briefVersion, sessionCount)}
        </span>
        <kbd className="rounded border border-brand-line-strong px-1.5 py-0.5 font-sans text-xs text-gray-400">
          {copy.brief.escHint}
        </kbd>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StampCard
          testId="stamp-copied"
          label={copy.brief.stampCopied}
          stamp={copied}
          subLine={copied.relative}
        />
        <StampCard
          testId="stamp-pasted"
          label={copy.brief.stampPasted}
          stamp={pasted}
          subLine={pastedSub}
        />
        <StampCard
          testId="stamp-maker"
          label={copy.brief.stampMaker}
          stamp={maker}
          subLine={makerSub}
          hot={maker.newerThanPaste}
        />
      </div>

      {roundDraft}

      {pasteStatusLine && (
        <p
          data-testid="paste-status"
          className={`text-sm ${stamps.pasteStatus === 'current' ? 'text-brand-ink-soft' : 'font-medium text-brand-navy'}`}
        >
          {pasteStatusLine}
        </p>
      )}

      <textarea
        ref={textareaRef}
        value={pasteValue}
        onChange={(e) => onPasteChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={copy.brief.pastePlaceholder}
        aria-label={copy.brief.pastePlaceholder}
        className="w-full min-h-[55vh] rounded-lg border border-brand-line-strong bg-white p-3 font-mono text-sm focus:border-brand-navy focus:outline-none"
      />

      {showPasteCheck && pasteVersionLine && (
        <p
          data-testid="paste-version"
          className={`text-sm ${pasteVersionLine.stale ? 'font-medium text-amber-700' : 'text-brand-ink-soft'}`}
        >
          {pasteVersionLine.text}
        </p>
      )}

      {showPasteCheck &&
        preview.lines.map((line) => (
          <p
            key={line.id}
            data-testid={`paste-${line.id}`}
            className={`text-sm ${line.warn ? 'font-medium text-amber-700' : 'text-brand-ink-soft'}`}
          >
            {line.text}
          </p>
        ))}

      {/* What the one press also does, in place of the Start window's review. */}
      {showPasteLines && followUp.kind !== 'none' && pasteValue.trim() !== '' && (
        <p data-testid="paste-follow-up" className="text-sm text-brand-ink-soft">
          {followUp.kind === 'start'
            ? copy.brief.followUpStartLine(followUp.sessionNumber, followUp.names)
            : copy.brief.followUpRemindLine(followUp.sessionNumber, followUp.names)}
        </p>
      )}

      {pasteError && <StatusMessage type="error" message={pasteError} />}

      <div className="flex flex-wrap items-center gap-3">
        <LoadingButton
          variant={showsWarning ? 'warning' : 'primary'}
          icon={Upload}
          loading={importing}
          disabled={pasteValue.trim() === ''}
          onClick={() => press(onImport)}
        >
          {followUp.kind === 'start'
            ? showsWarning
              ? copy.brief.importAndStartAnyway(followUp.sessionNumber)
              : copy.brief.importAndStart(followUp.sessionNumber)
            : followUp.kind === 'remind'
              ? showsWarning
                ? copy.brief.importAndRemindAnyway(followUp.names)
                : copy.brief.importAndRemind(followUp.names)
              : showsWarning
                ? copy.brief.importAnyway
                : copy.brief.importButton}
        </LoadingButton>
        <LoadingButton
          variant="secondary"
          icon={prepCopied ? Check : ClipboardCopy}
          loading={copyingPrep}
          disabled={copyPrepDisabled || copyingWhatsNew}
          onClick={onCopyPrep}
        >
          {prepCopied ? copy.brief.copied : copy.brief.copyPrep}
        </LoadingButton>
        <LoadingButton
          variant="secondary"
          icon={whatsNewCopied ? Check : ClipboardCopy}
          loading={copyingWhatsNew}
          disabled={copyPrepDisabled || copyingPrep || importing || whatsNewBlocked !== null}
          title={
            !importing && whatsNewBlocked ? copy.brief.whatsNewBlocked[whatsNewBlocked] : undefined
          }
          onClick={onCopyWhatsNew}
        >
          {whatsNewCopied ? copy.brief.copied : copy.brief.copyWhatsNew}
        </LoadingButton>
        {followUp.kind !== 'none' && onImportOnly && (
          <button
            type="button"
            onClick={() => press(onImportOnly)}
            disabled={importing || pasteValue.trim() === ''}
            className="text-sm text-brand-ink-soft hover:text-brand-navy hover:underline disabled:opacity-40 disabled:no-underline"
          >
            {followUp.kind === 'start' ? copy.brief.importOnlyInsteadOfStart : copy.brief.importOnlyInsteadOfRemind}
          </button>
        )}
      </div>

      {/* Why the short prep is off. Not while the project loads (then every copy is off),
          and not while an import runs (the brief is refetched before the project, so the
          reason would be false for a moment). */}
      {!copyPrepDisabled && !importing && whatsNewBlocked && (
        <p data-testid="whats-new-blocked" className="text-xs text-brand-ink-soft">
          {copy.brief.whatsNewBlocked[whatsNewBlocked]}
        </p>
      )}

      {/* Next to the Import button on purpose: after an import with ignored
          fields the box clears, and this is where the builder is looking. */}
      {notices && <div className="space-y-2">{notices}</div>}

      {openQuestions}

      <div className="border-t border-brand-line pt-3">
        <div className="flex items-baseline gap-3">
          <button
            type="button"
            onClick={() => setDetailsOpen((open) => !open)}
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            className="flex items-center gap-1 self-center text-sm font-medium text-brand-navy"
          >
            {detailsOpen ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
            {copy.brief.details}
          </button>
          {!detailsOpen && <span className="text-xs text-gray-400">{copy.brief.detailsHint}</span>}
        </div>
        {/* Hidden, not unmounted: collapsing must not throw away an
            in-progress BriefEditor edit or BriefHistory state. */}
        <div id={detailsId} className={detailsOpen ? 'mt-3' : 'hidden'}>
          {children}
        </div>
      </div>
    </div>
  )
}
