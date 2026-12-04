'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useQueryClient } from '@tanstack/react-query'
import { LoadingButton } from '@/components/ui/LoadingButton'
import { copy } from '@/lib/copy'
import { HttpError, useDismissRound, useDraftRound, useRoundDraft } from '@/lib/query/hooks'

// The Brief tab's line about a drafted round (owners only; BuilderProjectView
// decides). When a draft waits it says so, with Review and Dismiss. The button
// asks the server for a draft now and answers in place, one sentence per outcome.

const t = copy.rounds.desk

// What POST /api/rounds said, ready to show. A draft id means a Review link.
type Outcome = { text: string; reviewId?: string }

// A calendar day in Pacific time, like "Dec 3": the clock Nico's work happens on.
function pacificDay(iso: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: 'numeric',
  }).format(new Date(iso))
}

// useDraftRound throws an HttpError for a non-2xx answer; a 200 comes back as data.
function outcomeOfSuccess(data: Record<string, unknown>): Outcome {
  if (data.state === 'pending' && typeof data.draft_id === 'string') {
    return { text: data.reused === true ? t.alreadyWaiting : t.ready, reviewId: data.draft_id }
  }
  if (data.state === 'failed') return { text: t.failed(String(data.message ?? '')) }
  return { text: t.error }
}

function outcomeOfError(error: unknown): Outcome {
  if (error instanceof HttpError && error.status === 409) return { text: t.busy }
  if (error instanceof HttpError && error.status === 429) return { text: t.dailyCap }
  return { text: t.error }
}

const LINK_CLASS = 'text-sm font-medium text-brand-navy underline'

export function RoundDraftLine({
  projectId,
  pendingId,
}: {
  projectId: string
  pendingId: string | null | undefined
}) {
  const queryClient = useQueryClient()
  const { data } = useRoundDraft(pendingId ?? null)
  const dismiss = useDismissRound()
  const draftRound = useDraftRound()
  // null until a press has been answered; cleared when the next press starts
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  // The project says a draft is pending; the draft itself says whether it still
  // is. A dismiss refetches the draft (useDismissRound), which then reads
  // dismissed, so no flag about the dismiss is kept here: it would also hide the
  // next pending draft.
  const waiting = data?.draft.state === 'pending' ? data.draft : null
  // A 409 means the draft is no longer pending: the refetch shows what it is, and
  // that needs no sentence. Any other failure does, and only under the draft
  // it was for: the pointer may have moved to another draft since.
  const dismissFailed =
    dismiss.isError &&
    !(dismiss.error instanceof HttpError && dismiss.error.status === 409) &&
    dismiss.variables === waiting?.id

  // The project's pending pointer changed: read it again.
  const refreshProject = () => {
    queryClient.invalidateQueries({ queryKey: ['resolveProject'] })
    queryClient.invalidateQueries({ queryKey: ['projects'] })
  }

  const handleDismiss = (id: string) => {
    // The pointer is null on the server once the dismiss went through.
    dismiss.mutate(id, { onSuccess: refreshProject })
  }

  const handleDraft = () => {
    setOutcome(null)
    draftRound.mutate(projectId, {
      onSuccess: (answer) => {
        const next = outcomeOfSuccess(answer)
        setOutcome(next)
        // A pending draft is now the project's pointer: the waiting line shows it.
        if (next.reviewId) refreshProject()
      },
      onError: (error) => setOutcome(outcomeOfError(error)),
    })
  }

  return (
    <div data-testid="round-draft-line" className="space-y-2">
      {waiting && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-medium text-brand-navy">
            {t.waiting(pacificDay(waiting.created_at))}
          </p>
          <Link href={`/rounds/${waiting.id}`} className={LINK_CLASS}>
            {t.review}
          </Link>
          <button
            type="button"
            onClick={() => handleDismiss(waiting.id)}
            disabled={dismiss.isPending}
            className="text-sm text-brand-ink-soft hover:text-brand-navy hover:underline disabled:opacity-40 disabled:no-underline"
          >
            {t.dismiss}
          </button>
          {dismissFailed && <p className="text-sm text-red-700">{t.dismissFailed}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <LoadingButton
          variant="secondary"
          size="sm"
          loading={draftRound.isPending}
          loadingText={t.drafting}
          onClick={handleDraft}
        >
          {t.draftNow}
        </LoadingButton>
        {outcome && (
          <p className="text-sm text-brand-ink-soft">
            {outcome.text}
            {/* The waiting line has the Review link when it shows this draft. */}
            {outcome.reviewId && outcome.reviewId !== waiting?.id && (
              <>
                {' '}
                <Link href={`/rounds/${outcome.reviewId}`} className={LINK_CLASS}>
                  {t.review}
                </Link>
              </>
            )}
          </p>
        )}
      </div>
    </div>
  )
}
