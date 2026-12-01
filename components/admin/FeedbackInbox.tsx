'use client'

import { useSearchParams } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, Save, Check, Github, MessageCircle, X } from 'lucide-react'
import { useApps } from '@/lib/query/hooks'
import { apiFetch } from '@/lib/firebase/api-fetch'
import { copy } from '@/lib/copy'
import { FEEDBACK_STATUSES, normalizeFeedbackStatus } from '@/lib/feedback/status'
import { MAKE_ISSUE_PARAM, MAKE_ISSUE_VALUE } from '@/lib/feedback/issue-link'
import { MakeIssueOnArrival } from './MakeIssueOnArrival'
import type { Feedback, FeedbackReply, FeedbackStatus, FeedbackType } from '@/lib/types'

const TYPES: FeedbackType[] = ['bug', 'idea', 'other']

const STATUS_STYLES: Record<FeedbackStatus, string> = {
  open: 'bg-blue-100 text-blue-700',
  closed: 'bg-gray-200 text-gray-600',
}

// The feedback list. Used by /admin/feedback (all apps, with an app select) and
// /admin/apps/[slug] (pinned to one app via projectId). Needs a Suspense
// boundary above it because of useSearchParams.
export function FeedbackInbox({
  projectId: pinnedProjectId,
  canDelete = false,
}: {
  projectId?: string
  canDelete?: boolean
}) {
  const [items, setItems] = useState<Feedback[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedApp, setSelectedApp] = useState('')
  const { data: apps } = useApps()
  const projectId = pinnedProjectId ?? selectedApp
  const [status, setStatus] = useState<FeedbackStatus | ''>('')
  const [type, setType] = useState<FeedbackType | ''>('')
  // #143: notification emails link here with ?focus=<feedbackId>; host dashboards
  // deep-link with ?id=<feedbackId>. Either works. With make=issue (below) the
  // item's issue is made on arrival. When that item
  // is in the loaded set we scroll it into view + flash a highlight ring. If the
  // active status filter hides it, this is simply a no-op (guarded in the row).
  const searchParams = useSearchParams()
  const focusId = searchParams.get('id') || searchParams.get('focus') || ''
  // The email's "Make GitHub issue" link (#281 PR 2): ?id=<id>&make=issue.
  // Read once at first render; MakeIssueOnArrival strips make=issue from the
  // address bar, and the box must stay.
  const [makeIssueFor] = useState(() =>
    searchParams.get(MAKE_ISSUE_PARAM) === MAKE_ISSUE_VALUE ? searchParams.get('id') || '' : ''
  )

  // #232: archived rows are hidden unless asked for; selection drives the bulk bar.
  // A deep link may point at an archived row, so a focus id starts with archived shown.
  const [showArchived, setShowArchived] = useState(Boolean(focusId))
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkError, setBulkError] = useState<string | null>(null)
  const [refetchCount, setRefetchCount] = useState(0)
  const queryString = useMemo(() => {
    const params = new URLSearchParams()
    if (projectId.trim()) params.set('projectId', projectId.trim())
    if (status) params.set('status', status)
    if (type) params.set('type', type)
    if (showArchived) params.set('include_archived', '1')
    const s = params.toString()
    return s ? `?${s}` : ''
  }, [projectId, status, type, showArchived])

  // Selection belongs to the rows on screen: drop it when the filters change.
  useEffect(() => {
    setSelected(new Set())
    setBulkError(null)
  }, [queryString])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    ;(async () => {
      try {
        const res = await apiFetch(`/api/admin/feedback${queryString}`)
        if (!res.ok) throw new Error('Failed to load feedback')
        const data = (await res.json()) as Feedback[]
        if (!cancelled) setItems(data)
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [queryString, refetchCount])

  const handleUpdated = (updated: Feedback) => {
    setItems((prev) => prev.map((f) => (f.id === updated.id ? updated : f)))
  }

  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id))
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(items.map((i) => i.id)))

  // One request per selected id; a non-ok response counts as failed.
  const runBulk = async (request: (id: string) => Promise<Response>) => {
    const ids = Array.from(selected)
    setBulkBusy(true)
    setBulkError(null)
    const results = await Promise.allSettled(
      ids.map(async (id) => {
        const res = await request(id)
        if (!res.ok) throw new Error('failed')
      })
    )
    const failed = results.filter((r) => r.status === 'rejected').length
    setSelected(new Set())
    if (failed > 0) setBulkError(copy.adminFeedback.bulkFailed(failed, ids.length))
    setBulkBusy(false)
    setRefetchCount((n) => n + 1)
  }
  const setArchived = (archived: boolean) =>
    runBulk((id) =>
      apiFetch(`/api/admin/feedback/${id}`, { method: 'PATCH', body: JSON.stringify({ archived }) })
    )
  const setSelectedStatus = (status: FeedbackStatus) =>
    runBulk((id) =>
      apiFetch(`/api/admin/feedback/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) })
    )
  // Each state button shows only when it would change something in the selection.
  const selectedStatuses = new Set(
    items.filter((i) => selected.has(i.id)).map((i) => normalizeFeedbackStatus(i.status))
  )
  const deleteSelected = () => {
    if (!window.confirm(copy.adminFeedback.confirmDelete(selected.size))) return
    runBulk((id) => apiFetch(`/api/admin/feedback/${id}`, { method: 'DELETE' }))
  }

  return (
    <div className="space-y-4">
      {makeIssueFor && <MakeIssueOnArrival feedbackId={makeIssueFor} onUpdated={handleUpdated} />}
      <div className="bg-white rounded-lg border border-gray-200 p-3 flex flex-wrap gap-3 items-end">
        {!pinnedProjectId && (
          <label className="flex flex-col text-xs text-brand-slate">
            <span className="mb-1 uppercase tracking-wide">{copy.adminApps.appFilter}</span>
            <select
              value={selectedApp}
              onChange={(e) => setSelectedApp(e.target.value)}
              className="px-2 py-1 text-sm border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-navy"
            >
              <option value="">{copy.adminApps.allApps}</option>
              {(apps ?? []).map((a) => (
                <option key={a.slug} value={a.slug}>
                  {a.name} ({a.slug})
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex flex-col text-xs text-brand-slate">
          <span className="mb-1 uppercase tracking-wide">{copy.adminFeedback.statusHeading}</span>
          <select
            aria-label={copy.adminFeedback.statusFilter}
            value={status}
            onChange={(e) => setStatus(e.target.value as FeedbackStatus | '')}
            className="px-2 py-1 text-sm border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-navy"
          >
            <option value="">{copy.adminFeedback.statusAll}</option>
            {FEEDBACK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {copy.adminFeedback.statusLabels[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col text-xs text-brand-slate">
          <span className="mb-1 uppercase tracking-wide">Type</span>
          <select
            value={type}
            onChange={(e) => setType(e.target.value as FeedbackType | '')}
            className="px-2 py-1 text-sm border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-navy"
          >
            <option value="">all</option>
            {TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-brand-slate self-center">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
          />
          {copy.adminFeedback.showArchived}
        </label>
        <div className="ml-auto text-xs text-gray-400 self-center">
          {loading ? 'Loading...' : `${items.length} item${items.length === 1 ? '' : 's'}`}
        </div>
      </div>

      {error && <div className="text-center text-red-500 py-6">{error}</div>}

      {items.length > 0 && (
        <div className="sticky top-[57px] z-10 shadow-sm bg-white rounded-lg border border-gray-200 p-3 flex flex-wrap gap-3 items-center text-sm">
          {/* Sticky below the page header (SectionHeader: h-14 plus its border). */}
          <label className="flex items-center gap-2 text-xs text-brand-slate">
            <input type="checkbox" checked={allSelected} onChange={toggleAll} />
            {copy.adminFeedback.selectAll}
          </label>
          {selected.size > 0 && (
            <>
              <span className="text-xs text-brand-charcoal">
                {copy.adminFeedback.selectedCount(selected.size)}
              </span>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setArchived(true)}
                className="px-3 py-1 text-sm border border-gray-200 rounded hover:border-brand-navy hover:text-brand-navy disabled:opacity-30"
              >
                {copy.adminFeedback.archiveSelected}
              </button>
              {selectedStatuses.has('open') && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setSelectedStatus('closed')}
                  className="px-3 py-1 text-sm border border-gray-200 rounded hover:border-brand-navy hover:text-brand-navy disabled:opacity-30"
                >
                  {copy.adminFeedback.closeSelected}
                </button>
              )}
              {selectedStatuses.has('closed') && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setSelectedStatus('open')}
                  className="px-3 py-1 text-sm border border-gray-200 rounded hover:border-brand-navy hover:text-brand-navy disabled:opacity-30"
                >
                  {copy.adminFeedback.reopenSelected}
                </button>
              )}
              {showArchived && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setArchived(false)}
                  className="px-3 py-1 text-sm border border-gray-200 rounded hover:border-brand-navy hover:text-brand-navy disabled:opacity-30"
                >
                  {copy.adminFeedback.unarchiveSelected}
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={deleteSelected}
                  className="px-3 py-1 text-sm border border-red-200 text-red-600 rounded hover:border-red-500 disabled:opacity-30"
                >
                  {copy.adminFeedback.deleteSelected}
                </button>
              )}
            </>
          )}
          {bulkError && <span className="text-xs text-red-500">{bulkError}</span>}
        </div>
      )}

      {!loading && !error && items.length === 0 && (
        <div className="text-center text-gray-400 py-12 bg-white rounded-lg border border-gray-200">
          No feedback yet.
        </div>
      )}

      <div className="space-y-3">
        {items.map((item) => (
          <FeedbackRow
            key={item.id}
            item={item}
            onUpdated={handleUpdated}
            focused={item.id === focusId}
            selected={selected.has(item.id)}
            onToggleSelected={() => toggleOne(item.id)}
          />
        ))}
      </div>
    </div>
  )
}

function FeedbackRow({
  item,
  onUpdated,
  focused = false,
  selected,
  onToggleSelected,
}: {
  item: Feedback
  onUpdated: (f: Feedback) => void
  focused?: boolean
  selected: boolean
  onToggleSelected: () => void
}) {
  const [status, setStatus] = useState<FeedbackStatus>(item.status)
  const [notes, setNotes] = useState<string>(item.internal_notes ?? '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [convertingGh, setConvertingGh] = useState(false)
  const [clearingGh, setClearingGh] = useState(false)
  const [ghErr, setGhErr] = useState<string | null>(null)

  // #143: on arrival via ?focus=, scroll this card into view and flash a ring.
  // One-shot ran-ref so it can't re-fire on re-renders / list updates.
  const rowRef = useRef<HTMLDivElement>(null)
  const flashedRef = useRef(false)
  const [ringOn, setRingOn] = useState(false)
  useEffect(() => {
    if (!focused || flashedRef.current) return
    flashedRef.current = true
    rowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setRingOn(true)
    const t = setTimeout(() => setRingOn(false), 2500)
    return () => clearTimeout(t)
  }, [focused])

  const handleConvertToGithub = async () => {
    setConvertingGh(true)
    setGhErr(null)
    try {
      const res = await apiFetch(`/api/admin/feedback/${item.id}/to-github`, { method: 'POST' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'GitHub conversion failed')
      }
      const updated = (await res.json()) as Feedback
      onUpdated(updated)
    } catch (e) {
      setGhErr(e instanceof Error ? e.message : 'GitHub conversion failed')
    } finally {
      setConvertingGh(false)
    }
  }

  // Clears a stale link (e.g. the GitHub issue was deleted) so "Convert to
  // GitHub issue" is offered again instead of pointing at a 404.
  const handleClearGithub = async () => {
    setClearingGh(true)
    setGhErr(null)
    try {
      const res = await apiFetch(`/api/admin/feedback/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ github_issue_url: null }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Clear failed')
      }
      const updated = (await res.json()) as Feedback
      onUpdated(updated)
    } catch (e) {
      setGhErr(e instanceof Error ? e.message : 'Clear failed')
    } finally {
      setClearingGh(false)
    }
  }

  const isDirty = status !== item.status || (notes || '') !== (item.internal_notes ?? '')

  const handleSave = async () => {
    setSaving(true)
    setErr(null)
    try {
      const res = await apiFetch(`/api/admin/feedback/${item.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          internal_notes: notes.trim() ? notes : null,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Save failed')
      }
      const updated = (await res.json()) as Feedback
      onUpdated(updated)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      ref={rowRef}
      className={`bg-white rounded-lg border p-4 space-y-3 transition-shadow ${
        ringOn ? 'border-brand-navy ring-2 ring-brand-navy' : 'border-gray-200'
      }`}
    >
      <div className="flex items-baseline justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            aria-label={copy.adminFeedback.selectRow}
            checked={selected}
            onChange={onToggleSelected}
          />
          {item.archived_at && (
            <span className="px-2 py-0.5 rounded-full font-medium bg-gray-100 text-gray-500">
              {copy.adminFeedback.archivedBadge}
            </span>
          )}
          <span
            className={`px-2 py-0.5 rounded-full font-medium ${STATUS_STYLES[item.status]}`}
            title="Current saved status"
          >
            {copy.adminFeedback.statusLabels[item.status]}
          </span>
          <span className="text-gray-500 uppercase tracking-wide">{item.type}</span>
          <span className="text-gray-400">·</span>
          <span className="text-gray-500 font-mono">{item.project_id}</span>
        </div>
        <div className="text-xs text-gray-500">{formatDate(item.created_at)}</div>
      </div>

      <p className="text-sm text-brand-charcoal whitespace-pre-wrap">{item.body}</p>

      <div className="text-xs text-gray-500 flex flex-wrap gap-x-4 gap-y-1">
        <span>
          {item.submitter_email || 'anonymous'}
          {item.submitter_email_verified && (
            <span className="ml-1 text-green-600" title="Submitter email verified via a host-signed identity assertion (#149)">
              ✓ verified
            </span>
          )}
        </span>
        {item.page_url && (
          <a
            href={item.page_url}
            target="_blank"
            rel="noreferrer noopener"
            className="text-brand-navy hover:underline inline-flex items-center gap-1"
          >
            <ExternalLink className="h-3 w-3" />
            {truncate(item.page_url, 60)}
          </a>
        )}
        {item.viewport && <span>{item.viewport}</span>}
      </div>

      <div className="grid sm:grid-cols-[auto,1fr,auto] gap-2 items-start pt-2 border-t border-gray-100">
        <select
          aria-label={copy.adminFeedback.statusSelect}
          value={status}
          onChange={(e) => setStatus(e.target.value as FeedbackStatus)}
          className="px-2 py-1 text-sm border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-navy"
        >
          {FEEDBACK_STATUSES.map((s) => (
            <option key={s} value={s}>
              {copy.adminFeedback.statusLabels[s]}
            </option>
          ))}
        </select>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Internal notes (not shown to submitter)"
          rows={2}
          className="px-2 py-1 text-sm border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-brand-navy resize-y"
        />
        <div className="flex items-center gap-2 self-stretch">
          {saved ? (
            <Check className="h-4 w-4 text-green-500" />
          ) : (
            <button
              onClick={handleSave}
              disabled={!isDirty || saving}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-200 rounded text-brand-charcoal hover:border-brand-navy hover:text-brand-navy disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              title="Save changes"
            >
              <Save className="h-4 w-4" />
              Save
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 pt-2 border-t border-gray-100">
        {item.github_issue_url ? (
          <>
            <a
              href={item.github_issue_url}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1 text-xs text-brand-navy hover:underline"
            >
              <Github className="h-3 w-3" />
              Open GitHub issue
            </a>
            <button
              type="button"
              onClick={handleClearGithub}
              disabled={clearingGh}
              className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-red-500 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              title="Clear this link (e.g. the GitHub issue was deleted) — does not touch the issue itself"
            >
              <X className="h-3 w-3" />
              {clearingGh ? 'Clearing…' : 'Clear linked issue'}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={handleConvertToGithub}
            disabled={convertingGh}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs border border-gray-200 rounded text-brand-charcoal hover:border-brand-navy hover:text-brand-navy disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            title="Create a GitHub issue from this feedback"
          >
            <Github className="h-3 w-3" />
            {convertingGh ? 'Creating…' : 'Convert to GitHub issue'}
          </button>
        )}
        {/* A Convert error is stale once the row has an issue link (e.g. made elsewhere). */}
        {ghErr && !item.github_issue_url && <span className="text-xs text-red-500">{ghErr}</span>}
      </div>
      {err && <p className="text-xs text-red-500">{err}</p>}
      <RepliesThread feedbackId={item.id} />
    </div>
  )
}

function RepliesThread({ feedbackId }: { feedbackId: string }) {
  const [replies, setReplies] = useState<FeedbackReply[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    ;(async () => {
      try {
        const res = await apiFetch(`/api/admin/feedback/${feedbackId}/replies`)
        if (!res.ok) throw new Error('Failed to load replies')
        const data = (await res.json()) as FeedbackReply[]
        if (!cancelled) setReplies(data)
      } catch (e) {
        if (!cancelled) setErr(e instanceof Error ? e.message : 'Failed to load')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [feedbackId])

  // Quiet UI when there's nothing to show — no spinner, no empty state.
  // Replies are the exception, not the norm.
  if (loading) return null
  if (err) {
    return <p className="text-xs text-red-500 mt-2">Replies: {err}</p>
  }
  if (replies.length === 0) return null

  return (
    <div className="pt-3 mt-1 border-t border-gray-100 space-y-2">
      <div className="flex items-center gap-1.5 text-xs text-brand-slate">
        <MessageCircle className="h-3.5 w-3.5" />
        <span className="font-medium">
          {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
        </span>
      </div>
      <ul className="space-y-2">
        {replies.map((r) => (
          <li
            key={r.id}
            className={`text-sm rounded border px-3 py-2 ${
              r.from === 'submitter'
                ? 'bg-blue-50/40 border-blue-100'
                : 'bg-gray-50 border-gray-200'
            }`}
          >
            <div className="flex items-baseline justify-between gap-2 text-xs text-gray-500 mb-1">
              <span>
                <span className="font-medium text-brand-charcoal">
                  {r.from === 'submitter' ? r.from_email || 'submitter' : 'admin'}
                </span>
                {r.via_email && <span className="ml-1 text-gray-400">via email</span>}
              </span>
              <span>{formatDate(r.created_at)}</span>
            </div>
            <p className="text-brand-charcoal whitespace-pre-wrap">{r.body}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso)
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}
