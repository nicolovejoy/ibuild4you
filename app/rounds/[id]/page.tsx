'use client'

import { useAuth } from '@/lib/hooks/useAuth'
import { useApproval } from '@/lib/hooks/useApproval'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useRef, useState } from 'react'
import { HttpError, useDismissRound, useRoundDraft } from '@/lib/query/hooks'
import { SectionHeader } from '@/components/section-header'
import { ApproveOnArrival } from '@/components/rounds/ApproveOnArrival'
import { RoundResultSummary } from '@/components/rounds/RoundResultSummary'
import { RoundTop } from '@/components/rounds/RoundTop'
import { RoundSections } from '@/components/rounds/RoundSections'
import { approvalMakerName } from '@/lib/rounds/approval-email'
import { APPROVE_PARAM, closedSentence } from '@/lib/rounds/approve-outcome'
import { roundTop } from '@/lib/rounds/round-top'
import { copy } from '@/lib/copy'
import { loginHref } from '@/lib/auth/redirect'

const t = copy.rounds.page

// One round draft. The approval email's Approve link opens it with ?approve=1:
// opening it changes nothing, and once the visitor is signed in
// ApproveOnArrival makes the one POST that approves. Without the param it is
// the Review page: the draft, and Approve and Dismiss buttons while it is
// pending. The API decides access: only an owner of the brief sees anything.
export default function RoundPage() {
  const { id } = useParams<{ id: string }>()
  const { user, loading: authLoading, isAuthenticated } = useAuth()
  const { approved, loading: approvalLoading } = useApproval()
  const router = useRouter()

  useEffect(() => {
    // Keeps approve=1 and the #fragment through sign-in. Read from window: an effect runs after
    // Next has written the address to history, as on the Loop app page. replace, not push, as on the Loop app
    // page: the login entry does not stay in history.
    if (!authLoading && !isAuthenticated) {
      router.replace(
        loginHref(window.location.pathname + window.location.search + window.location.hash)
      )
    }
  }, [authLoading, isAuthenticated, router])

  useEffect(() => {
    if (!approvalLoading && approved === false && isAuthenticated) router.push('/not-approved')
  }, [approvalLoading, approved, isAuthenticated, router])

  if (authLoading || approvalLoading) {
    return (
      <div className="min-h-screen bg-brand-cream flex items-center justify-center">
        <div className="animate-pulse text-brand-slate">{copy.loading}</div>
      </div>
    )
  }

  if (!user || !approved) return null

  // useSearchParams needs a Suspense boundary for the build.
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-brand-cream flex items-center justify-center">
          <div className="animate-pulse text-brand-slate">{copy.loading}</div>
        </div>
      }
    >
      <RoundBody id={id} />
    </Suspense>
  )
}

function RoundBody({ id }: { id: string }) {
  const searchParams = useSearchParams()
  // Whether the link asked to approve. Read once, before ApproveOnArrival
  // strips the param from the address. Read from the router, not window: back
  // from sign-in through router.replace, Next writes the new address to
  // history only after this first render, so window still shows the login page.
  const [arrival] = useState(() => searchParams.get(APPROVE_PARAM) === '1')
  const { data, isLoading, error } = useRoundDraft(id)
  const dismiss = useDismissRound()
  // The Review page's Approve button mounts ApproveOnArrival.
  const [approving, setApproving] = useState(false)

  const status = error instanceof HttpError ? error.status : null
  const draft = data?.draft
  const project = data?.project
  const heading = draft?.email?.subject ?? project?.title ?? ''
  // The project page takes a slug or an id.
  const slug = project?.slug ?? draft?.project_id ?? ''

  // A refused dismiss: a 409 needs no words, the draft is read again and
  // shows its state.
  let dismissError: string | null = null
  if (dismiss.error instanceof HttpError) {
    if (dismiss.error.status === 403) dismissError = t.forbidden
    else if (dismiss.error.status === 404) dismissError = t.notFound
    else if (dismiss.error.status !== 409) dismissError = t.http(dismiss.error.status)
  } else if (dismiss.error) {
    dismissError = t.network
  }

  const box = 'bg-white rounded-lg border border-gray-200 p-4 text-sm'
  const button =
    'px-3 py-1.5 text-sm border border-gray-200 rounded text-brand-charcoal hover:border-brand-navy hover:text-brand-navy disabled:opacity-30 disabled:cursor-not-allowed transition-colors'

  const makerName = approvalMakerName(project?.requester_first_name)
  const top = draft ? roundTop(draft) : null

  // The email links to items and sections (#removed-2, #concerns). The draft is
  // fetched after sign-in, so the browser's own jump found nothing: once it is
  // here, open the section holding the target and bring it into view. It runs
  // once per page load: Approve and Dismiss refetch the draft, and a second run
  // would scroll the reader back and reopen a section they closed.
  const handledFragment = useRef(false)
  useEffect(() => {
    if (!draft || handledFragment.current) return
    handledFragment.current = true
    const target = window.location.hash.slice(1)
    if (!target) return
    const el = document.getElementById(target)
    if (!el) return
    const details = el instanceof HTMLDetailsElement ? el : el.closest('details')
    if (details) details.open = true
    el.scrollIntoView?.({ block: 'start' })
  }, [draft])

  // Approve and Dismiss.
  const buttons = () => (
    <div className="flex items-center gap-3">
      <button type="button" onClick={() => setApproving(true)} className={button}>
        {t.approveButton}
      </button>
      <button
        type="button"
        onClick={() => dismiss.mutate(id)}
        disabled={dismiss.isPending}
        className={button}
      >
        {t.dismissButton}
      </button>
      {dismissError && (
        <p role="alert" className="text-xs text-red-500">
          {dismissError}
        </p>
      )}
    </div>
  )

  return (
    <div className="min-h-screen bg-brand-cream">
      <SectionHeader backHref="/dashboard" title={heading} />
      <main className="max-w-3xl mx-auto px-4 py-6 space-y-4">
        {isLoading && <div className="text-center text-gray-400 py-6">{copy.loading}</div>}
        {/* Nothing else for a caller who is not an owner: no draft content. */}
        {status === 403 && (
          <div role="alert" className="text-center text-red-500 py-6">
            {t.forbidden}
          </div>
        )}
        {status === 404 && (
          <div role="alert" className="text-center text-red-500 py-6">
            {t.notFound}
          </div>
        )}
        {error && status !== 403 && status !== 404 && (
          <div role="alert" className="text-center text-red-500 py-6">
            {t.network}
          </div>
        )}
        {draft && top && (
          <>
            <RoundTop
              top={top}
              withReasons={top.removed.some((r) => r.fromCurator)}
              makerName={makerName}
            />
            {arrival || approving ? (
              <ApproveOnArrival draftId={id} projectId={draft.project_id} slug={slug} />
            ) : draft.state === 'pending' ? (
              <>
                {buttons()}
                <a
                  href={`/projects/${slug}?tab=brief&draft=${id}`}
                  className="inline-block text-xs text-brand-navy underline"
                >
                  {t.editInBrief}
                </a>
              </>
            ) : draft.state === 'applied' && draft.result ? (
              <RoundResultSummary result={draft.result} slug={slug} />
            ) : (
              <div role="status" className={`${box} text-brand-charcoal`}>
                {closedSentence(draft.state, draft.apply_error?.code)}
              </div>
            )}
            <RoundSections draft={draft} draftId={id} makerName={makerName} />
          </>
        )}
      </main>
    </div>
  )
}
