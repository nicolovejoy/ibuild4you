'use client'

import { useAuth } from '@/lib/hooks/useAuth'
import { useApproval } from '@/lib/hooks/useApproval'
import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Plus, FolderOpen, Copy, Check, Settings, ChevronRight, ChevronDown, Archive, ArchiveRestore } from 'lucide-react'
import { SiteHeader } from '@/components/site-header'
import { useApps, useProjects, useCreateProject, useCurrentUser, useArchiveProject } from '@/lib/query/hooks'
import { LoadingButton } from '@/components/ui/LoadingButton'
import { Card, CardBody } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { StatusMessage } from '@/components/ui/StatusMessage'
import { Skeleton } from '@/components/ui/Skeleton'
import { Modal } from '@/components/ui/Modal'
import type { Project } from '@/lib/types'
import { regenFailureNotice } from '@/lib/agent/brief-size'
import { getTurnIndicator } from '@/lib/turn-indicator'
import { TurnBadge } from '@/components/ui/TurnBadge'
import { BriefBadge } from '@/components/ui/BriefBadge'
import { RoleGlyph } from '@/components/ui/RoleGlyph'
import { briefIdentity } from '@/lib/brief-identity'
import { copy, formatDisplayName, getMakerShortName } from '@/lib/copy'
import { formatRelativeTime } from '@/lib/copy-maker'
import { useLocale, useMakerCopy } from '@/components/locale-context'
import { viewerBriefRole } from '@/lib/roles/display'
import { groupBriefs, shouldFlatten, type SectionKey } from '@/lib/dashboard/group-briefs'
import { makerNewerThanPaste } from '@/lib/builder/ferry-stamps'
import { latestReminder, reminderText } from '@/lib/builder/reminder-line'
import { isBuilderSideRole } from '@/lib/projects/project-view'
import { parseNewProjectPayload } from '@/lib/api/import-payload'
import { parseLooseJson } from '@/lib/utils'
import { buildNewProjectPrompt } from '@/lib/agent/new-project-prompt'

export default function DashboardPage() {
  const { user, loading: authLoading, isAuthenticated } = useAuth()
  const { approved, loading: approvalLoading } = useApproval()
  const { data: currentUser } = useCurrentUser()
  // Start the brief list alongside the approval check; ProjectList reads the
  // same query once the page renders.
  useProjects({ enabled: isAuthenticated })
  const router = useRouter()
  const m = useMakerCopy()
  // Only ask once signed in and approved; admins already have the Admin link.
  const isAdminUser = currentUser?.system_roles?.includes('admin') ?? false
  const { data: myApps } = useApps({ enabled: isAuthenticated && approved === true && !isAdminUser })

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      router.push('/auth/login')
    }
  }, [authLoading, isAuthenticated, router])

  useEffect(() => {
    if (!approvalLoading && approved === false && isAuthenticated) {
      router.push('/not-approved')
    }
  }, [approvalLoading, approved, isAuthenticated, router])

  if (authLoading || approvalLoading) {
    return (
      <div className="min-h-screen bg-brand-cream flex items-center justify-center">
        <div className="animate-pulse text-brand-slate">{m.common.loading}</div>
      </div>
    )
  }

  if (!user || !approved) return null

  const isAdmin = currentUser?.system_roles?.includes('admin') ?? false

  // Theme dashboard by who's looking at it. Admin/builders get the dark
  // slate "operator console" that matches the builder side rail. Pure makers
  // keep the warm cream — their dashboard is just "briefs I was invited into".
  const pageBg = isAdmin ? 'bg-slate-900' : 'bg-brand-cream'
  const headingColor = isAdmin ? 'text-white' : 'text-gray-900'
  const adminBtnColor = isAdmin
    ? 'text-slate-400 hover:text-white hover:bg-slate-800'
    : 'text-gray-400 hover:text-brand-navy hover:bg-gray-100'

  return (
    <div className={`min-h-screen ${pageBg}`}>
      <SiteHeader />

      <main className="max-w-4xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-6">
          <h2 className={`text-2xl font-semibold ${headingColor}`}>{m.dashboard.title}</h2>
          {isAdmin && (
            <div className="flex items-center gap-2">
              <Link
                href="/admin"
                className={`p-2 rounded-lg transition-colors ${adminBtnColor}`}
                title="Admin"
              >
                <Settings className="h-5 w-5" />
              </Link>
              <NewProjectButton />
            </div>
          )}
        </div>
        {!isAdmin && (myApps?.length ?? 0) > 0 && (
          <p className="mb-4 text-sm">
            <Link href="/admin/apps" className="text-brand-navy hover:underline">
              {copy.adminApps.yourApps}
            </Link>
          </p>
        )}
        <ProjectList isAdmin={isAdmin} />
      </main>
    </div>
  )
}

function NewProjectButton() {
  // Import-only: a brief is created from a pasted new-project JSON payload
  // (the "Copy new-brief prep" → Claude → paste loop). The old hand-filled
  // form was retired in the 2026-10 pare-down.
  const [showForm, setShowForm] = useState(false)
  const [jsonInput, setJsonInput] = useState('')
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [prepCopied, setPrepCopied] = useState(false)
  const createProject = useCreateProject()
  const router = useRouter()

  const handleCopyPrep = async () => {
    await navigator.clipboard.writeText(buildNewProjectPrompt())
    setPrepCopied(true)
    setTimeout(() => setPrepCopied(false), 2000)
  }

  const resetAndClose = () => {
    setJsonInput('')
    setJsonError(null)
    setPrepCopied(false)
    setShowForm(false)
  }

  const handleImport = async () => {
    setJsonError(null)
    const parsed = parseNewProjectPayload(jsonInput)
    if (!parsed.ok) {
      setJsonError(parsed.error)
      return
    }

    try {
      const result = await createProject.mutateAsync(parsed.value)
      resetAndClose()
      router.push(`/projects/${result.slug || result.id}?tab=conversations`)
    } catch {
      // error is available via createProject.error
    }
  }

  const jsonPreview = (() => {
    if (!jsonInput.trim()) return null
    try {
      const obj = parseLooseJson(jsonInput) as {
        title?: string
        requester_email?: string
        session_mode?: string
        seed_questions?: unknown
        builder_directives?: unknown
        welcome_message?: string
        session_opener?: string
        brief?: unknown
      }
      if (!obj?.title) return null
      const fields: string[] = []
      if (obj.requester_email) fields.push(obj.requester_email)
      if (obj.session_mode) fields.push(obj.session_mode)
      if (Array.isArray(obj.seed_questions)) fields.push(`${obj.seed_questions.length} seed questions${obj.seed_questions.length > 0 && obj.session_mode === 'converge' ? ' (not sent in converge mode)' : ''}`)
      if (Array.isArray(obj.builder_directives)) fields.push(`${obj.builder_directives.length} directives${obj.builder_directives.length > 0 && (obj.session_mode ?? 'discover') === 'discover' ? ' (not sent in discover mode)' : ''}`)
      if (obj.welcome_message || obj.session_opener) fields.push('welcome message')
      if (obj.brief && typeof obj.brief === 'object') fields.push('brief seeded')
      return { title: obj.title, fields }
    } catch { return null }
  })()

  return (
    <>
      <LoadingButton variant="primary" icon={Plus} onClick={() => setShowForm(true)}>
        New brief
      </LoadingButton>

      <Modal isOpen={showForm} onClose={resetAndClose} title="New brief">
        <div className="space-y-4">
          <div>
            <button
              type="button"
              onClick={handleCopyPrep}
              className="flex items-center gap-1.5 text-xs text-gray-600 hover:text-brand-navy mb-2"
            >
              {prepCopied ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5" />}
              {prepCopied ? 'Copied!' : 'Copy new-brief prep'}
            </button>
            <label htmlFor="project-json" className="block text-sm font-medium text-gray-700 mb-1">
              Paste new-brief JSON
            </label>
            <textarea
              id="project-json"
              value={jsonInput}
              onChange={(e) => { setJsonInput(e.target.value); setJsonError(null) }}
              placeholder={'{\n  "_payload_type": "new-project",\n  "title": "Sam\'s Cafe App",\n  "requester_email": "sam@example.com",\n  ...\n}'}
              rows={10}
              className="w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm text-xs font-mono focus:outline-none focus:ring-2 focus:ring-brand-navy focus:border-brand-navy"
              autoFocus
            />
            <p className="text-xs text-gray-500 mt-1">
              Copy the new-brief prep, paste into Claude to discuss the setup, then paste the returned JSON here. Only &quot;title&quot; is required.
            </p>
            <Link
              href="/dashboard/docs/start-a-brief"
              className="inline-block text-xs text-brand-navy underline mt-1"
            >
              {copy.dashboard.payloadReference}
            </Link>
          </div>

          {jsonPreview && (
            <div className="bg-gray-50 rounded-md px-3 py-2 text-sm">
              <p className="font-medium text-gray-800">{jsonPreview.title}</p>
              {jsonPreview.fields.length > 0 && (
                <p className="text-xs text-gray-500 mt-0.5">{jsonPreview.fields.join(' · ')}</p>
              )}
            </div>
          )}

          {jsonError && <StatusMessage type="error" message={jsonError} />}
          {createProject.error && (
            <StatusMessage type="error" message={createProject.error.message} />
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={resetAndClose}
              className="px-4 py-2 text-sm text-gray-600 hover:text-gray-800"
            >
              Cancel
            </button>
            <LoadingButton
              variant="primary"
              loading={createProject.isPending}
              loadingText="Creating..."
              disabled={!jsonInput.trim()}
              onClick={handleImport}
            >
              Import & create
            </LoadingButton>
          </div>
        </div>
      </Modal>
    </>
  )
}

function ProjectList({ isAdmin }: { isAdmin: boolean }) {
  const { data: projects, isLoading, error } = useProjects()
  const router = useRouter()
  const archiveProject = useArchiveProject()
  const { locale } = useLocale()
  const d = useMakerCopy().dashboard
  const ago = (iso: string) => formatRelativeTime(iso, locale)

  if (isLoading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-20 w-full rounded-lg" />
        <Skeleton className="h-20 w-full rounded-lg" />
      </div>
    )
  }

  if (error) {
    return <StatusMessage type="error" message={d.loadFailed} />
  }

  if (!projects?.length) {
    return (
      <EmptyState
        icon={FolderOpen}
        title={d.emptyTitle}
        description={isAdmin ? copy.dashboard.emptyAdmin : d.emptyMaker}
      />
    )
  }

  const renderCard = (project: Project) => {
    const turn = getTurnIndicator(project, project.viewer_role ?? null, locale)
    // Ferry-desk bookkeeping (prep copied / pasted stamps, "new since paste")
    // is builder-side only — a maker never sees it. The pill only fires on a
    // live brief: a finished or archived one has nothing left to ferry.
    const builderSide = isAdmin || isBuilderSideRole(project.viewer_role ?? null)
    const hot =
      builderSide &&
      project.status === 'active' &&
      !project.viewer_archived &&
      makerNewerThanPaste(project)
    const lastReminder = latestReminder(project)
    return (
      <Card key={project.id} style={{ borderLeft: `6px solid ${briefIdentity(project.id).color}` }}>
        <CardBody>
          <div className="flex items-center justify-between">
            <div
              className="flex-1 cursor-pointer"
              onClick={() => router.push(`/projects/${project.slug || project.id}`)}
            >
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <BriefBadge id={project.id} showCode size={18} />
                {project.viewer_role && (
                  // Per-brief role as a studio-family glyph (the mode channel) —
                  // reads the stored brief_role (#44 Phase 0 threaded it through),
                  // falling back to the access-tier default. Replaces the old text
                  // badge: a glyph carries the at-a-glance signal without the
                  // "Reviewer everywhere" clutter for the operator-of-everything.
                  <RoleGlyph
                    role={viewerBriefRole(project.viewer_role, project.viewer_brief_role)}
                    size={16}
                  />
                )}
                <h3 className="font-medium text-gray-900">{project.title}</h3>
                {turn && (
                  <TurnBadge turn={turn} className={`text-xs px-2 py-0.5 rounded-full font-medium ${turn.className}`} />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-gray-500">
                {project.requester_email && (
                  <span className="text-brand-slate">
                    {makerDisplayName(project) || project.requester_email?.split('@')[0]}
                  </span>
                )}
                {isAdmin && project.session_count !== undefined && project.session_count > 0 && (
                  <span className="text-gray-400">
                    {project.session_count} session{project.session_count === 1 ? '' : 's'}
                  </span>
                )}
                {project.brief_version != null && (
                  <span className="text-gray-400">
                    {d.brief}
                    {(project.brief_feature_count ?? 0) > 0 && (
                      <> &middot; {d.features(project.brief_feature_count ?? 0)}</>
                    )}
                    {(project.brief_decision_count ?? 0) > 0 && (
                      <> &middot; {d.decisions(project.brief_decision_count ?? 0)}</>
                    )}
                    {builderSide && (project.brief_maker_question_count ?? 0) > 0 && (
                      <>
                        {' '}&middot;{' '}
                        {d.makerQuestions(
                          project.brief_maker_question_count ?? 0,
                          project.requester_first_name || d.makerFallbackName,
                        )}
                      </>
                    )}
                    {builderSide && (project.thumbs_down_count ?? 0) > 0 && (
                      <>
                        {' '}&middot;{' '}
                        <span className="text-rose-600" title={d.thumbsDownTitle(project.thumbs_down_count ?? 0)}>
                          {d.thumbsDown(project.thumbs_down_count ?? 0)}
                        </span>
                      </>
                    )}
                  </span>
                )}
                {builderSide && regenFailureNotice(project, project.brief_updated_at) && (
                  <span className="text-rose-600">{d.briefNotUpdating}</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-gray-400 mt-1">
                {project.last_maker_message_at && (
                  <span className={hot ? 'text-brand-navy font-medium' : undefined}>
                    {d.activityMaker(makerShortName(project), ago(project.last_maker_message_at))}
                    {hot && (
                      <span className="ml-1.5 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-brand-navy text-white">
                        {d.newerThanPaste}
                      </span>
                    )}
                  </span>
                )}
                {project.last_maker_email_at && (
                  <span>{d.activityMakerEmail(makerShortName(project), ago(project.last_maker_email_at))}</span>
                )}
                {builderSide && project.prep_copied_at && (
                  <span>{d.prepCopiedAt(ago(project.prep_copied_at))}</span>
                )}
                {builderSide && project.payload_pasted_at && (
                  <span>{d.payloadPastedAt(ago(project.payload_pasted_at))}</span>
                )}
                {project.last_message_at && project.last_message_by === 'agent' && (
                  <span>{d.activityAgent(ago(project.last_message_at))}</span>
                )}
                {project.last_builder_activity_at && (
                  <span>{d.builderActivity(ago(project.last_builder_activity_at))}</span>
                )}
                {!project.last_maker_message_at && !project.last_maker_email_at && project.shared_at && (
                  <span>{d.sharedAt(ago(project.shared_at))}</span>
                )}
                {builderSide ? (
                  // Builders see the last reminder with its method and Pacific time.
                  lastReminder.kind !== 'none' && <span>{reminderText(lastReminder)}</span>
                ) : (
                  project.last_nudged_at && <span>{d.nudgedAt(ago(project.last_nudged_at))}</span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* Archive is self-service — any viewer can hide a brief from their
                  own dashboard (per-viewer; doesn't affect others). */}
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  archiveProject.mutate({ project_id: project.id, archived: !project.viewer_archived })
                }}
                disabled={archiveProject.isPending}
                className="p-1.5 text-gray-400 hover:text-brand-navy hover:bg-gray-100 rounded disabled:opacity-50"
                title={project.viewer_archived ? d.unarchive : d.archive}
              >
                {project.viewer_archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </CardBody>
      </Card>
    )
  }

  // Group into role/turn-state sections (#44). When grouping earns nothing
  // (one bucket, or a small total), fall back to the flat activity-sorted list
  // exactly as before — only multi-bucket dashboards get section headers.
  const sections = groupBriefs(projects, locale)

  return (
    <>
      {shouldFlatten(sections) ? (
        <div className="space-y-3">{projects.map(renderCard)}</div>
      ) : (
        <div className="space-y-8">
          {sections.map((section) => {
            if (section.briefs.length === 0) {
              // Role sections show a one-line "your queue is clear" hint; the
              // cross-role Awaiting + the two bottom folders stay silent when empty.
              if (!section.emptyHint) return null
              return (
                <div key={section.key}>
                  <SectionHeader title={section.title} count={0} isAdmin={isAdmin} accent={section.key === 'awaiting'} />
                  <p className={`text-sm ${isAdmin ? 'text-slate-500' : 'text-gray-400'}`}>
                    {section.emptyHint}
                  </p>
                </div>
              )
            }
            return (
              <CollapsibleSection
                key={section.key}
                sectionKey={section.key}
                title={section.title}
                count={section.briefs.length}
                isAdmin={isAdmin}
                accent={section.key === 'awaiting'}
                defaultOpen={DEFAULT_SECTION_OPEN[section.key]}
              >
                <div className="space-y-3">{section.briefs.map(renderCard)}</div>
              </CollapsibleSection>
            )
          })}
        </div>
      )}

    </>
  )
}

function SectionHeader({
  title,
  count,
  isAdmin,
  accent,
}: {
  title: string
  count: number
  isAdmin: boolean
  accent?: boolean
}) {
  // "Awaiting you" is the action list — give it an amber accent + dot so the eye
  // lands there first. Other sections get a quieter but still bold treatment.
  const titleColor = accent
    ? isAdmin
      ? 'text-amber-300'
      : 'text-amber-600'
    : isAdmin
      ? 'text-slate-200'
      : 'text-gray-800'
  const countColor = accent
    ? isAdmin
      ? 'bg-amber-400/15 text-amber-300'
      : 'bg-amber-100 text-amber-700'
    : isAdmin
      ? 'bg-slate-700/60 text-slate-300'
      : 'bg-gray-200 text-gray-600'
  return (
    <div className={`flex items-center gap-2 mb-3 pb-1.5 border-b ${isAdmin ? 'border-slate-700/60' : 'border-gray-200'}`}>
      {accent && <span className="h-2 w-2 rounded-full bg-amber-400 shrink-0" />}
      <h3 className={`text-sm font-bold uppercase tracking-widest ${titleColor}`}>{title}</h3>
      {count > 0 && (
        <span className={`text-xs font-semibold rounded-full px-2 py-0.5 ${countColor}`}>{count}</span>
      )}
    </div>
  )
}

// Default open/collapsed per section: live work expanded, the two bottom
// folders collapsed. A viewer's manual toggle overrides this and persists.
const DEFAULT_SECTION_OPEN: Record<SectionKey, boolean> = {
  awaiting: true,
  yours: true,
  reviewing: true,
  contributing: true,
  done: false,
  archived: false,
}

const SECTION_OPEN_PREFIX = 'dashboard:section:'

// A collapsible section with a chevron header. Open state persists per section
// in localStorage so a viewer's choice survives reloads. Initialized from the
// default to avoid an SSR/client hydration mismatch, then synced from storage.
function CollapsibleSection({
  sectionKey,
  title,
  count,
  isAdmin,
  accent,
  defaultOpen,
  children,
}: {
  sectionKey: SectionKey
  title: string
  count: number
  isAdmin: boolean
  accent?: boolean
  defaultOpen: boolean
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  useEffect(() => {
    try {
      const stored = localStorage.getItem(SECTION_OPEN_PREFIX + sectionKey)
      if (stored !== null) setOpen(stored === '1')
    } catch {
      // localStorage unavailable — keep the default
    }
  }, [sectionKey])

  const toggle = () =>
    setOpen((prev) => {
      const next = !prev
      try {
        localStorage.setItem(SECTION_OPEN_PREFIX + sectionKey, next ? '1' : '0')
      } catch {
        // ignore persistence failures
      }
      return next
    })

  const Chevron = open ? ChevronDown : ChevronRight
  const titleColor = accent
    ? isAdmin ? 'text-amber-300' : 'text-amber-600'
    : isAdmin ? 'text-slate-200' : 'text-gray-800'
  const countColor = accent
    ? isAdmin ? 'bg-amber-400/15 text-amber-300' : 'bg-amber-100 text-amber-700'
    : isAdmin ? 'bg-slate-700/60 text-slate-300' : 'bg-gray-200 text-gray-600'

  return (
    <div>
      <button
        onClick={toggle}
        className={`flex items-center gap-2 mb-3 pb-1.5 border-b w-full ${isAdmin ? 'border-slate-700/60' : 'border-gray-200'}`}
      >
        <Chevron className={`h-4 w-4 shrink-0 ${isAdmin ? 'text-slate-400' : 'text-gray-400'}`} />
        {accent && <span className="h-2 w-2 rounded-full bg-amber-400 shrink-0" />}
        <h3 className={`text-sm font-bold uppercase tracking-widest ${titleColor}`}>{title}</h3>
        <span className={`text-xs font-semibold rounded-full px-2 py-0.5 ${countColor}`}>{count}</span>
      </button>
      {open && children}
    </div>
  )
}

function makerDisplayName(project: Project): string | null {
  return formatDisplayName(project.requester_first_name, project.requester_last_name)
}

function makerShortName(project: Project): string {
  return getMakerShortName(project.requester_first_name, project.requester_email)
}
