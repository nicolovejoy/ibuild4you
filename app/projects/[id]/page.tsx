'use client'

import { useAuth } from '@/lib/hooks/useAuth'
import { useApproval } from '@/lib/hooks/useApproval'
import { ProjectNotFoundError, useClaimProject, useResolveProject } from '@/lib/query/hooks'
import { useRouter, useParams, useSearchParams } from 'next/navigation'
import { useEffect } from 'react'
import { loginHref } from '@/lib/auth/redirect'
import Link from 'next/link'
import { BuilderProjectView } from '@/components/builder/BuilderProjectView'
import { MakerProjectView } from '@/components/maker/MakerProjectView'
import { selectProjectView, isBuilderSideRole } from '@/lib/projects/project-view'
import { useMakerCopy } from '@/components/locale-context'

export default function ProjectPage() {
  const { user, loading: authLoading, isAuthenticated } = useAuth()
  const { approved, loading: approvalLoading } = useApproval()
  const router = useRouter()
  const params = useParams()
  const searchParams = useSearchParams()
  const slugOrId = params.id as string
  const { common, projectPage } = useMakerCopy()

  // Resolve slug or Firestore ID to a project. Response includes viewer_role —
  // no separate /api/projects/role round-trip.
  const {
    data: resolved,
    isLoading: resolving,
    error: resolveError,
  } = useResolveProject(user && approved ? slugOrId : undefined)
  const projectId = resolved?.id
  const role = resolved?.viewer_role ?? null

  const claimProject = useClaimProject()

  useEffect(() => {
    // Keeps the address (and so ?draft=) through sign-in. replace, not push:
    // the login entry does not stay in history.
    if (!authLoading && !isAuthenticated) {
      router.replace(loginHref(window.location.pathname + window.location.search))
    }
  }, [authLoading, isAuthenticated, router])

  useEffect(() => {
    if (!approvalLoading && approved === false && isAuthenticated) router.push('/not-approved')
  }, [approvalLoading, approved, isAuthenticated, router])

  // Auto-claim on mount
  useEffect(() => {
    if (user && approved && projectId) {
      claimProject.mutate(projectId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, user, approved])

  // Show the message when the first lookup failed for good (a 404 is not retried;
  // anything else was retried once), or when a later lookup says 404: the brief is
  // gone or the viewer lost access. A later failure of any other kind keeps the
  // view that already loaded, so a flaky network does not unmount a chat in progress.
  if (
    user &&
    approved &&
    resolveError &&
    (!resolved || resolveError instanceof ProjectNotFoundError)
  ) {
    const notFound = resolveError instanceof ProjectNotFoundError
    return (
      <div className="min-h-screen bg-brand-cream flex items-center justify-center px-4">
        <div className="max-w-md text-center space-y-4">
          <p className="text-brand-slate">
            {notFound ? projectPage.notFound : projectPage.loadFailed}
          </p>
          <Link href="/dashboard" className="text-brand-navy underline underline-offset-2">
            {projectPage.backToDashboard}
          </Link>
        </div>
      </div>
    )
  }

  if (authLoading || approvalLoading || !user || !approved || resolving || !projectId) {
    return (
      <div className="min-h-screen bg-brand-cream flex items-center justify-center">
        <div className="animate-pulse text-brand-slate">{common.loading}</div>
      </div>
    )
  }

  // builder+ (or admin) gets the read-only builder view (#120) by default,
  // and can explicitly join the conversation via ?view=chat (#110).
  const view = selectProjectView(role, searchParams.get('view'))

  if (view === 'builder') {
    return <BuilderProjectView projectId={projectId} />
  }

  return (
    <MakerProjectView
      projectId={projectId}
      userEmail={user.email || ''}
      participantView={isBuilderSideRole(role)}
    />
  )
}
