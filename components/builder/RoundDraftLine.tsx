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

  // The project says a draft is pending; the draft itself says whether it still is.
  const waiting = data?.draft.state === 'pending' && !dismiss.isSuccess ? data.draft : null

  const handleDismiss = (id: string) => {
    dismiss.mutate(id, {
      onSuccess: () => {
        // The project's pending pointer is now null on the server.
        queryClient.invalidateQueries({ queryKey: ['resolveProject'] })
        queryClient.invalidateQueries({ queryKey: ['projects'] })
      },
    })
  }

  const handleDraft = () => {
    setOutcome(null)
    draftRound.mutate(projectId, {
      onSuccess: (answer) => setOutcome(outcomeOfSuccess(answer)),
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
            {outcome.reviewId && (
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
