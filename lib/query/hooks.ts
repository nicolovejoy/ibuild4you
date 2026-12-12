import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/firebase/api-fetch'
import { queryKeys } from './keys'
import { PERSIST_MAX_AGE } from './persist'
import { copy } from '@/lib/copy'
import type {
  App,
  AppWithAccess,
  AppAdmin,
  ReadKeyStatus,
  Project,
  Session,
  Message,
  Brief,
  BriefNote,
  BuildReport,
  BriefVersion,
  PrepStamp,
  BriefPatchDrop,
  BriefPatchSummary,
  SystemRole,
  ProjectFile,
  FileFolder,
  ProjectMemberSummary,
} from '@/lib/types'
import type { GarmSyncOutcome } from '@/lib/garm-grants'
import type { RoundDraft } from '@/lib/rounds/types'

// --- Current user ---

export type CurrentUser = {
  uid: string
  email: string
  system_roles: SystemRole[]
  first_name: string | null
  last_name: string | null
  account_label: string | null
  locale: import('@/lib/locale').Locale | null
}

export function useCurrentUser({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<CurrentUser>({
    queryKey: queryKeys.currentUser(),
    enabled,
    queryFn: async () => {
      const res = await apiFetch('/api/users/me')
      if (!res.ok) throw new Error('Failed to load user')
      return res.json()
    },
    staleTime: 1000 * 60 * 5, // 5 min — roles rarely change
    gcTime: PERSIST_MAX_AGE, // stored on the device; see lib/query/persist.ts
  })
}

export function useUpdateCurrentUser() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (data: {
      first_name?: string
      last_name?: string
      account_label?: string
      locale?: import('@/lib/locale').Locale
    }) => {
      const res = await apiFetch('/api/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      })
      if (!res.ok) throw new Error('Failed to update user')
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.currentUser() })
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
    },
  })
}

// --- Projects ---

// `enabled` lets the dashboard start this request while the approval check is
// still out, instead of after it (the server checks access on every request).
export function useProjects(options: { enabled?: boolean } = {}) {
  return useQuery<Project[]>({
    queryKey: queryKeys.projects(),
    queryFn: async () => {
      const res = await apiFetch('/api/projects')
      if (!res.ok) throw new Error('Failed to load projects')
      return res.json()
    },
    enabled: options.enabled ?? true,
    staleTime: 60 * 1000, // 60s — list-level data
    gcTime: PERSIST_MAX_AGE, // stored on the device; see lib/query/persist.ts
    // Coming back to the tab refreshes the list once it is over 60s old, so a
    // dashboard left open does not keep showing old times and turns.
    refetchOnWindowFocus: true,
  })
}

export function useCreateProject() {
  const queryClient = useQueryClient()

  return useMutation({
    // No retry (the app default is one). If the first request created the brief
    // and only the answer was lost, a repeat creates a second one (slug "-2").
    retry: false,
    mutationFn: async (payload: { title: string; [key: string]: unknown }) => {
      const res = await apiFetch('/api/projects', {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to create project')
      }
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
    },
  })
}

export function useShareProject() {
  const queryClient = useQueryClient()

  return useMutation({
    // No retry (the app default is one). Every refusal here is final (400, 403,
    // 404, 409 for a removed member), and the retry held the message back about
    // a second (2026-11-24). A repeat after a 500 would be safe; the builder can
    // press Share again.
    retry: false,
    mutationFn: async ({
      project_id,
      email,
      first_name,
      last_name,
      role,
      brief_role,
    }: {
      project_id: string
      email: string
      first_name?: string
      last_name?: string
      role?: string
      brief_role?: string
    }) => {
      const res = await apiFetch('/api/projects/share', {
        method: 'POST',
        body: JSON.stringify({ project_id, email, first_name, last_name, role, brief_role }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to share project')
      }
      return res.json() as Promise<{
        email: string
        project_id: string
        reset_link: string | null
        garm_sync: GarmSyncOutcome
      }>
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.members(variables.project_id) })
    },
  })
}

// Builder-initiated direct email to the maker via Resend (invite / nudge /
// reminder). Server resolves the recipient + body; we just pick the kind.
export function useSendMakerEmail() {
  const queryClient = useQueryClient()

  return useMutation({
    // No retry (the app default is one). The route sends the email before it
    // stamps the project, so a repeat after a failed stamp or a lost answer
    // emails the maker twice.
    retry: false,
    mutationFn: async ({
      project_id,
      kind,
      note,
      to,
    }: {
      project_id: string
      kind: 'invite' | 'nudge' | 'reminder'
      note?: string
      // Restrict the send to one recipient (ShareModal's per-person invite);
      // omitted, invite/nudge fan out to every active maker (#115).
      to?: string
    }) => {
      const res = await apiFetch(`/api/projects/${project_id}/email`, {
        method: 'POST',
        body: JSON.stringify({ kind, note, to }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to send email')
      }
      return res.json() as Promise<{
        ok: true
        results: Array<{ to: string; emailId: string; suppressed: boolean }>
        to: string[]
        suppressed: boolean
      }>
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(variables.project_id) })
      // The builder view reads the project through useResolveProject; without
      // this its "last reminder" line stays on the old value until it goes stale.
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(variables.project_id) })
    },
  })
}

// Correct the originator's email (#12). Re-keys the membership row +
// approved_emails on the server; the corrected address gets access via a fresh
// password-setup link from the invite flow.
export function useChangeRequesterEmail() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ project_id, new_email }: { project_id: string; new_email: string }) => {
      const res = await apiFetch('/api/projects/share', {
        method: 'PATCH',
        body: JSON.stringify({ project_id, new_email }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to update email')
      }
      return res.json() as Promise<{ email: string }>
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.members(variables.project_id) })
    },
  })
}

// --- Project members / roles (3c) ---

export function useProjectMembers(
  projectId: string | undefined,
  enabled = true,
  includeRemoved = false
) {
  return useQuery<ProjectMemberSummary[]>({
    // includeRemoved is part of the key so the two views cache separately;
    // mutations invalidate by the ['members', projectId] prefix, which matches both.
    queryKey: [...queryKeys.members(projectId), includeRemoved],
    enabled: !!projectId && enabled,
    queryFn: async () => {
      const res = await apiFetch(
        `/api/projects/${projectId}/members${includeRemoved ? '?include_removed=1' : ''}`
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to load members')
      }
      const data = (await res.json()) as { members: ProjectMemberSummary[] }
      return data.members
    },
  })
}

export function useSetBriefRole(projectId: string | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ email, brief_role }: { email: string; brief_role: string | null }) => {
      const res = await apiFetch('/api/projects/role', {
        method: 'PATCH',
        body: JSON.stringify({ project_id: projectId, email, brief_role }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to update role')
      }
      return res.json() as Promise<{ ok: boolean; brief_role: string | null }>
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(projectId) })
    },
  })
}

// Change a member's access tier (#106 P1). Distinct axis from brief_role: this
// is the permission level (owner/builder/apprentice/maker). The last active
// owner can't be demoted — the API guards it and surfaces the reason.
export function useSetMemberRole(projectId: string | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ memberId, role }: { memberId: string; role: string }) => {
      const res = await apiFetch(`/api/projects/${projectId}/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to update access tier')
      }
      return res.json() as Promise<{ ok: boolean; role: string }>
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(projectId) })
    },
  })
}

// Set or clear a member's second sign-in address (#306). null clears it. When
// the address already has its own row of the same tier, the server merges that
// row into this one and returns its id.
export function useSetAlsoSignsInAs(projectId: string | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    // No retry (the app default is one). Every refusal is final, and the save
    // is not safe to repeat: after a merge, a retry would meet the removed row.
    retry: false,
    mutationFn: async ({ memberId, address }: { memberId: string; address: string | null }) => {
      const res = await apiFetch(`/api/projects/${projectId}/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify({ also_signs_in_as: address }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to update the second address')
      }
      return res.json() as Promise<{
        ok: boolean
        also_signs_in_as: string | null
        merged_member_id: string | null
      }>
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(projectId) })
    },
  })
}

// Move a member out of a brief (#106 P2) — non-destructive (sets removed_at).
// The last owner can't be removed; the API guards it and surfaces the reason.
export function useRemoveMember(projectId: string | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (memberId: string) => {
      const res = await apiFetch(`/api/projects/${projectId}/members/${memberId}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to remove member')
      }
      return res.json() as Promise<{ ok: boolean }>
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(projectId) })
    },
  })
}

// Restore a moved-out member (#106 P2) — clears removed_at.
export function useRestoreMember(projectId: string | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (memberId: string) => {
      const res = await apiFetch(`/api/projects/${projectId}/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify({ removed: false }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to restore member')
      }
      return res.json() as Promise<{ ok: boolean }>
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(projectId) })
    },
  })
}

export function useUpdateProject() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (data: {
      project_id: string
      welcome_message?: string
      nudge_message?: string
      seed_questions?: string[]
      context?: string
      title?: string
      builder_directives?: string[]
      session_mode?: 'discover' | 'converge'
      requester_first_name?: string
      requester_last_name?: string
      last_nudged_at?: string
      prep_copied_at?: string
      payload_pasted_at?: string
      payload_pasted_version?: number
      last_builder_activity_at?: string
      identity?: string
      auto_reminders_enabled?: boolean
      github_repo?: string
      language?: import('@/lib/locale').Locale
      model?: string | null
      hide_title_in_previews?: boolean
    }) => {
      const res = await apiFetch('/api/projects', {
        method: 'PATCH',
        body: JSON.stringify(data),
      })
      if (!res.ok) {
        const resp = await res.json()
        throw new Error(resp.error || 'Failed to update project')
      }
      return res.json()
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(variables.project_id) })
    },
  })
}

export function useGenerateWelcome() {
  return useMutation({
    mutationFn: async (projectId: string) => {
      const res = await apiFetch('/api/projects/welcome', {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to generate welcome message')
      }
      return res.json() as Promise<{ welcome_message: string }>
    },
  })
}

// AI "prep" call for the dispatch card — drafts the maker nudge + a one-line
// builder focus summary in one shot. Idempotent server-side (returns cached when
// config is unchanged), so it's safe to fire eagerly on mount / after a save.
export function useGeneratePrep() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ project_id, force }: { project_id: string; force?: boolean }) => {
      const res = await apiFetch(`/api/projects/${project_id}/prep/generate`, {
        method: 'POST',
        body: JSON.stringify({ force: force ?? false }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to prep next session')
      }
      return res.json() as Promise<{
        focus: string
        nudge_message: string
        cached?: boolean
        fallback?: boolean
      }>
    },
    onSuccess: (data, variables) => {
      // Only refresh the project cache when something actually changed — avoids a
      // refetch loop when the eager mount-fire hits the cached path.
      if (!data.cached) {
        queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
        queryClient.invalidateQueries({ queryKey: queryKeys.project(variables.project_id) })
        queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(variables.project_id) })
      }
    },
  })
}

export function useDeleteProject() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (projectId: string) => {
      const res = await apiFetch(`/api/projects?project_id=${projectId}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to delete project')
      }
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
    },
  })
}

// Archive/unarchive a brief from the caller's own dashboard (per-viewer).
export function useArchiveProject() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ project_id, archived }: { project_id: string; archived: boolean }) => {
      const res = await apiFetch('/api/projects/archive', {
        method: 'PATCH',
        body: JSON.stringify({ project_id, archived }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to update archive state')
      }
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
      // The one-project lookup carries viewer_archived too (Settings tab). It is
      // keyed by slug or id, so refresh every one rather than guess the key.
      queryClient.invalidateQueries({ queryKey: ['resolveProject'] })
    },
  })
}

export function useClaimProject() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (project_id: string) => {
      const res = await apiFetch('/api/projects/claim', {
        method: 'POST',
        body: JSON.stringify({ project_id }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to claim project')
      }
      return res.json()
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
    },
  })
}

// The project lookup answered 404: no such brief, or the viewer has no role on it.
export class ProjectNotFoundError extends Error {
  constructor() {
    super('Project not found')
    this.name = 'ProjectNotFoundError'
  }
}

// Resolve a slug or Firestore ID to a single project. The response includes
// `viewer_role`, so callers no longer need a separate /api/projects/role hit.
export function useResolveProject(slugOrId: string | undefined) {
  return useQuery<Project>({
    queryKey: queryKeys.resolveProject(slugOrId),
    queryFn: async () => {
      const res = await apiFetch(`/api/projects?slug=${encodeURIComponent(slugOrId!)}`)
      if (res.status === 404) throw new ProjectNotFoundError()
      if (!res.ok) throw new Error('Failed to load project')
      return res.json()
    },
    enabled: !!slugOrId,
    staleTime: 60 * 1000,
    // A 404 is final; anything else keeps the app's one retry.
    // `failureCount < 1` mirrors the app default `retry: 1` in lib/query/query-client.ts.
    retry: (failureCount, error) => !(error instanceof ProjectNotFoundError) && failureCount < 1,
  })
}

// Single-project lookup by ID. Delegates to useResolveProject — the endpoint
// accepts either a slug or a Firestore doc ID.
export function useProject(projectId: string | undefined) {
  return useResolveProject(projectId)
}

export function useBrief(projectId: string | undefined) {
  return useQuery<Brief | null>({
    queryKey: queryKeys.brief(projectId),
    queryFn: async () => {
      const res = await apiFetch(`/api/briefs?project_id=${projectId}`)
      if (!res.ok) throw new Error('Failed to load brief')
      return res.json()
    },
    enabled: !!projectId,
  })
}

// #194: archived brief versions for the Brief tab's History list. Fetched only
// when the list is opened (enabled flag) — most visits never need it.
export function useBriefVersions(projectId: string | undefined, enabled: boolean) {
  return useQuery<BriefVersion[]>({
    queryKey: queryKeys.briefVersions(projectId),
    queryFn: async () => {
      const res = await apiFetch(`/api/briefs/versions?project_id=${projectId}`)
      if (!res.ok) throw new Error('Failed to load brief history')
      const data = await res.json()
      return data.versions as BriefVersion[]
    },
    enabled: !!projectId && enabled,
  })
}

// #229: PUT /api/briefs answers 409 when a pasted prep is stale (a note
// written after the prep was copied, or a newer brief). The Brief tab catches
// this to list the missed notes and offer Save anyway.
export interface StalePrepInfo {
  error: 'stale_prep'
  unlisted_notes: { id: string; created_at: string }[]
  live_version: number
  prep_version: number
}

export class StalePrepError extends Error {
  info: StalePrepInfo
  constructor(info: StalePrepInfo) {
    super('stale_prep')
    this.name = 'StalePrepError'
    this.info = info
  }
}

// A brief_patch whose drop entries matched nothing in the live brief. Nothing
// was saved; the Brief tab shows copy.brief.patchDropUnmatched(unmatched, false).
export class PatchDropUnmatchedError extends Error {
  unmatched: Required<BriefPatchDrop>
  constructor(unmatched: Required<BriefPatchDrop>) {
    super('patch_drop_unmatched')
    this.name = 'PatchDropUnmatchedError'
    this.unmatched = unmatched
  }
}

export function useUpdateBrief() {
  const queryClient = useQueryClient()

  return useMutation({
    // No retry (the app default is one). Every refusal the server gives is final, and a save is
    // not safe to repeat: if the first request saved and only the answer was lost, a retry meets a 409 or unmatched drops.
    retry: false,
    mutationFn: async ({
      project_id,
      content,
      patch,
      source,
      prep_stamp,
      force,
    }: {
      project_id: string
      // Exactly one of content (a whole brief) or patch (a brief_patch).
      content?: unknown
      patch?: unknown
      source?: 'restore'
      prep_stamp?: PrepStamp | null
      force?: boolean
    }) => {
      const res = await apiFetch('/api/briefs', {
        method: 'PUT',
        body: JSON.stringify({
          project_id,
          ...(content !== undefined && { content }),
          ...(patch !== undefined && { patch }),
          ...(source && { source }),
          ...(prep_stamp && { prep_stamp }),
          ...(force && { force: true }),
        }),
      })
      if (!res.ok) {
        const data = await res.json()
        if (res.status === 409 && data?.error === 'stale_prep')
          throw new StalePrepError(data as StalePrepInfo)
        if (res.status === 400 && data?.error === 'patch_no_brief')
          throw new Error(copy.brief.patchNoBrief)
        if (res.status === 400 && data?.error === 'patch_drop_unmatched') {
          throw new PatchDropUnmatchedError(data.unmatched as Required<BriefPatchDrop>)
        }
        throw new Error(data.error || 'Failed to update brief')
      }
      return res.json() as Promise<
        Brief & {
          folded?: string[]
          size_warning?: string | null
          size_chars?: number
          // Only for a patch
          patch_summary?: BriefPatchSummary
          locks_kept?: string[]
        }
      >
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.brief(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.briefVersions(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.briefNotes(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.buildReports(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
    },
  })
}

// #229: notes not yet folded into the brief, for the Brief tab's read-only
// "New since last curation" list (builder+).
export function useBriefNotes(projectId: string | undefined) {
  return useQuery<{ brief_id: string | null; brief_version: number; notes: BriefNote[] }>({
    queryKey: queryKeys.briefNotes(projectId),
    enabled: !!projectId,
    queryFn: async () => {
      const res = await apiFetch(`/api/briefs/notes?project_id=${projectId}`)
      if (!res.ok) throw new Error('Failed to load brief notes')
      return res.json()
    },
  })
}

// The build reports not yet folded into the brief, for "Copy what's new"'s
// disabled state. The copy itself reads them fresh.
export function useBuildReports(projectId: string | undefined) {
  return useQuery<{ reports: BuildReport[]; latest_posted_at: string | null }>({
    queryKey: queryKeys.buildReports(projectId),
    enabled: !!projectId,
    queryFn: async () => {
      const res = await apiFetch(`/api/build-status?project_id=${projectId}`)
      if (!res.ok) throw new Error('Failed to load build reports')
      return res.json()
    },
  })
}

// --- Sessions ---

export function useCreateSession() {
  const queryClient = useQueryClient()

  return useMutation({
    // No retry (the app default is one). The route closes every active
    // conversation and opens a new one, so a repeat after a lost answer closes
    // the one just opened and opens another.
    retry: false,
    mutationFn: async ({ project_id }: { project_id: string }) => {
      const res = await apiFetch('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ project_id }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to create session')
      }
      return res.json() as Promise<Session>
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.project(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.resolveProject(variables.project_id) })
      queryClient.invalidateQueries({ queryKey: queryKeys.projects() })
    },
  })
}

export function useSessions(projectId: string | undefined) {
  return useQuery<Session[]>({
    queryKey: queryKeys.sessions(projectId),
    queryFn: async () => {
      const res = await apiFetch(`/api/sessions?project_id=${projectId}`)
      if (!res.ok) throw new Error('Failed to load sessions')
      return res.json()
    },
    enabled: !!projectId,
  })
}

// --- Messages ---

export function useDeleteMessage() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ messageId }: { messageId: string; sessionId: string }) => {
      const res = await apiFetch(`/api/messages?message_id=${messageId}`, {
        method: 'DELETE',
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to delete message')
      }
      return res.json()
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.messages(variables.sessionId) })
    },
  })
}

// Maker rates an agent message 👍/👎 (#130). rating null clears. `reason` is
// the optional "what was off?" sent with a 👎.
export function useRateMessage() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      messageId,
      rating,
      reason,
    }: {
      messageId: string
      sessionId: string
      rating: 'up' | 'down' | null
      reason?: string
    }) => {
      const res = await apiFetch('/api/messages', {
        method: 'PATCH',
        body: JSON.stringify({ message_id: messageId, rating, ...(reason && { reason }) }),
      })
      if (!res.ok) {
        const data = await res.json()
        throw new Error(data.error || 'Failed to rate message')
      }
      return res.json()
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.messages(variables.sessionId) })
    },
  })
}

export function useMessages(sessionId: string | undefined) {
  return useQuery<Message[]>({
    queryKey: queryKeys.messages(sessionId),
    queryFn: async () => {
      const res = await apiFetch(`/api/messages?session_id=${sessionId}`)
      if (!res.ok) throw new Error('Failed to load messages')
      return res.json()
    },
    enabled: !!sessionId,
    staleTime: 0, // realtime listener (useRealtimeMessages) owns freshness
  })
}

// --- Files ---

export function useProjectFiles(projectId: string | undefined) {
  return useQuery<ProjectFile[]>({
    queryKey: queryKeys.files(projectId),
    queryFn: async () => {
      const res = await apiFetch(`/api/files?project_id=${projectId}`)
      if (!res.ok) throw new Error('Failed to load files')
      return res.json()
    },
    enabled: !!projectId,
  })
}

// Three-step upload flow (bypasses Vercel's ~4.5MB function-body cap):
//   1. POST /api/files/init   → { file_id, upload_url } and a pending Firestore doc
//   2. PUT  upload_url        → bytes go straight to S3
//   3. POST /api/files/:id/confirm → flips status to 'ready', returns ProjectFile
async function uploadOne(file: File, projectId: string, sessionId?: string): Promise<ProjectFile> {
  const initRes = await apiFetch('/api/files/init', {
    method: 'POST',
    body: JSON.stringify({
      project_id: projectId,
      session_id: sessionId,
      filename: file.name,
      content_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
    }),
  })
  if (!initRes.ok) {
    const data = await initRes.json().catch(() => ({}))
    throw new Error(data?.error || `Upload init failed (${initRes.status})`)
  }
  const { file_id, upload_url } = await initRes.json()

  const putRes = await fetch(upload_url, {
    method: 'PUT',
    body: file,
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
  })
  if (!putRes.ok) {
    throw new Error(`Direct S3 upload failed (${putRes.status})`)
  }

  const confirmRes = await apiFetch(`/api/files/${file_id}/confirm`, { method: 'POST' })
  if (!confirmRes.ok) {
    const data = await confirmRes.json().catch(() => ({}))
    throw new Error(data?.error || `Upload confirm failed (${confirmRes.status})`)
  }
  return confirmRes.json() as Promise<ProjectFile>
}

// Atomic upload semantics: every file runs to completion independently. The
// mutation always resolves with both lists; one bad file no longer aborts the
// batch and orphans the successful uploads. Callers decide how to surface
// `failed` (typically: send the message with the successful subset, restore
// the failed files to the picker for retry).
export type UploadFilesResult = {
  uploaded: ProjectFile[]
  failed: { file: File; error: string }[]
}

export function useUploadFiles() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      projectId,
      sessionId,
      files,
    }: {
      projectId: string
      sessionId?: string
      files: File[]
    }): Promise<UploadFilesResult> => {
      const settled = await Promise.allSettled(files.map((f) => uploadOne(f, projectId, sessionId)))
      const uploaded: ProjectFile[] = []
      const failed: { file: File; error: string }[] = []
      settled.forEach((s, i) => {
        if (s.status === 'fulfilled') {
          uploaded.push(s.value)
        } else {
          failed.push({
            file: files[i],
            error: s.reason instanceof Error ? s.reason.message : String(s.reason),
          })
        }
      })
      return { uploaded, failed }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.files(variables.projectId) })
    },
  })
}

export function useDeleteFile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ fileId }: { fileId: string; projectId: string }): Promise<void> => {
      const res = await apiFetch(`/api/files/${fileId}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Delete failed (${res.status})`)
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.files(variables.projectId) })
    },
  })
}

// --- Artifacts (#83): pin/describe a file, add a linked artifact ---

// Update pinned and/or description on a file/artifact (builder+).
export function useUpdateFileMeta() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      fileId,
      pinned,
      description,
    }: {
      fileId: string
      projectId: string
      pinned?: boolean
      description?: string
    }): Promise<void> => {
      const body: Record<string, unknown> = {}
      if (pinned !== undefined) body.pinned = pinned
      if (description !== undefined) body.description = description
      const res = await apiFetch(`/api/files/${fileId}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Update failed (${res.status})`)
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.files(variables.projectId) })
    },
  })
}

// Create a linked artifact (builder+) — an external URL, no file bytes.
export function useCreateLink() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: {
      projectId: string
      url: string
      filename?: string
      description?: string
      folderId?: string | null
    }): Promise<void> => {
      const res = await apiFetch('/api/files/link', {
        method: 'POST',
        body: JSON.stringify({
          project_id: input.projectId,
          url: input.url,
          filename: input.filename,
          description: input.description,
          folder_id: input.folderId ?? null,
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Add link failed (${res.status})`)
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.files(variables.projectId) })
    },
  })
}

// --- File folders (#23b) ---

export function useProjectFolders(projectId: string | undefined) {
  return useQuery<FileFolder[]>({
    queryKey: queryKeys.folders(projectId),
    queryFn: async () => {
      const res = await apiFetch(`/api/folders?project_id=${projectId}`)
      if (!res.ok) throw new Error('Failed to load folders')
      return res.json()
    },
    enabled: !!projectId,
  })
}

export function useCreateFolder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      projectId,
      name,
    }: {
      projectId: string
      name: string
    }): Promise<FileFolder> => {
      const res = await apiFetch('/api/folders', {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId, name }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Create folder failed (${res.status})`)
      }
      return res.json()
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.folders(variables.projectId) })
    },
  })
}

export function useRenameFolder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      folderId,
      name,
    }: {
      folderId: string
      projectId: string
      name: string
    }): Promise<void> => {
      const res = await apiFetch(`/api/folders/${folderId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Rename failed (${res.status})`)
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.folders(variables.projectId) })
    },
  })
}

export function useDeleteFolder() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ folderId }: { folderId: string; projectId: string }): Promise<void> => {
      const res = await apiFetch(`/api/folders/${folderId}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Delete folder failed (${res.status})`)
      }
    },
    onSuccess: (_data, variables) => {
      // Files may have moved back to unfiled — refresh both.
      queryClient.invalidateQueries({ queryKey: queryKeys.folders(variables.projectId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.files(variables.projectId) })
    },
  })
}

export function useMoveFile() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      fileId,
      folderId,
    }: {
      fileId: string
      projectId: string
      folderId: string | null
    }): Promise<void> => {
      const res = await apiFetch(`/api/files/${fileId}`, {
        method: 'PATCH',
        body: JSON.stringify({ folder_id: folderId }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data?.error || `Move failed (${res.status})`)
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.files(variables.projectId) })
    },
  })
}

export function useFileUrl(fileId: string | undefined) {
  return useQuery<string>({
    queryKey: queryKeys.fileUrl(fileId),
    queryFn: async () => {
      const res = await apiFetch(`/api/files/${fileId}`)
      if (!res.ok) throw new Error('Failed to load file')
      const blob = await res.blob()
      return URL.createObjectURL(blob)
    },
    enabled: !!fileId,
    staleTime: 1000 * 60 * 30, // 30 min — file content doesn't change
  })
}

// --- Loop apps (admin) ---

// Error that carries the HTTP status, so a page can redirect on 403 or say
// Garm is down on 503 (garm_unavailable).
export class HttpError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message)
  }
}

// `enabled` lets callers on shared pages (dashboard, user menu) wait for sign-in.
export function useApps(options: { enabled?: boolean } = {}) {
  return useQuery<AppWithAccess[]>({
    queryKey: queryKeys.apps(),
    queryFn: async () => {
      const res = await apiFetch('/api/admin/apps')
      if (!res.ok) throw new HttpError('Failed to load apps', res.status)
      return (await res.json()).apps
    },
    enabled: options.enabled ?? true,
    staleTime: 60 * 1000,
  })
}

export function useApp(slug: string | undefined) {
  return useQuery<AppWithAccess>({
    queryKey: queryKeys.app(slug),
    retry: false,
    queryFn: async () => {
      const res = await apiFetch(`/api/admin/apps/${slug}`)
      if (!res.ok) throw new HttpError('Failed to load app', res.status)
      return (await res.json()).app
    },
    enabled: !!slug,
    staleTime: 60 * 1000,
  })
}

export function useCreateApp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (payload: {
      slug: string
      name: string
      github_repo?: string
      feedback_requires_identity?: boolean
    }): Promise<App> => {
      const res = await apiFetch('/api/admin/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `Create failed (${res.status})`)
      return data.app
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.apps() })
    },
  })
}

export function useUpdateApp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      slug,
      ...patch
    }: {
      slug: string
      name?: string
      github_repo?: string
      feedback_requires_identity?: boolean
    }): Promise<App> => {
      const res = await apiFetch(`/api/admin/apps/${slug}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error || `Update failed (${res.status})`)
      return data.app
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.apps() })
      queryClient.invalidateQueries({ queryKey: queryKeys.app(variables.slug) })
    },
  })
}

// --- App admins (live from Garm) ---

export function useAppAdmins(slug: string | undefined) {
  return useQuery<AppAdmin[]>({
    queryKey: queryKeys.appAdmins(slug),
    queryFn: async () => {
      const res = await apiFetch(`/api/admin/apps/${slug}/admins`)
      if (!res.ok) {
        // Carry the server's code (e.g. `app_hidden`) so the panel can tell it apart.
        const data = await res.json().catch(() => ({}))
        throw new HttpError(data?.error || 'Failed to load admins', res.status)
      }
      return (await res.json()).admins
    },
    enabled: !!slug,
    retry: false,
  })
}

export function useGrantAppAdmin(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (payload: { email: string; role: 'owner' | 'collaborator' }) => {
      const res = await apiFetch(`/api/admin/apps/${slug}/admins`, {
        method: 'POST',
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Grant failed', res.status)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.appAdmins(slug) }),
    // No retry (the app default is one). Every Garm refusal is final, and a
    // grant or revoke should not be sent twice (#311).
    retry: false,
  })
}

export function useRevokeAppAdmin(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (payload: { email: string }) => {
      const res = await apiFetch(`/api/admin/apps/${slug}/admins`, {
        method: 'DELETE',
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Revoke failed', res.status)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.appAdmins(slug) }),
    // No retry (the app default is one). Every Garm refusal is final, and a
    // grant or revoke should not be sent twice (#311).
    retry: false,
  })
}

// --- App read key (host-facing feedback read) ---

export function useAppReadKey(slug: string | undefined) {
  return useQuery<ReadKeyStatus>({
    queryKey: queryKeys.appReadKey(slug),
    queryFn: async () => {
      const res = await apiFetch(`/api/admin/apps/${slug}/read-key`)
      if (!res.ok) throw new HttpError('Failed to load read key', res.status)
      return res.json()
    },
    enabled: !!slug,
    retry: false,
  })
}

// Minting again replaces the live key (that is Rotate). The key is in this
// response only; the caller holds it in component state. gcTime 0 drops the
// mutation (and the key in its result) from the cache as soon as it settles.
export function useMintAppReadKey(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    gcTime: 0,
    mutationFn: async (): Promise<{ key: string; created_at: string; rotated: boolean }> => {
      const res = await apiFetch(`/api/admin/apps/${slug}/read-key`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Mint failed', res.status)
      return data
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.appReadKey(slug) }),
  })
}

export function useRevokeAppReadKey(slug: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const res = await apiFetch(`/api/admin/apps/${slug}/read-key`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Revoke failed', res.status)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.appReadKey(slug) }),
  })
}

// --- Build status key (per repo, minted from a brief's Settings tab) ---

export interface BuildStatusKeyStatus extends ReadKeyStatus {
  repo: string
}

export function useBuildStatusKey(projectId: string | undefined) {
  return useQuery<BuildStatusKeyStatus>({
    queryKey: queryKeys.buildStatusKey(projectId),
    queryFn: async () => {
      const res = await apiFetch(`/api/build-status/key?project_id=${projectId}`)
      if (!res.ok) throw new HttpError('Failed to load build status key', res.status)
      return res.json()
    },
    enabled: !!projectId,
    retry: false,
  })
}

// Minting again replaces the live key. The key is in this response only; the
// caller holds it in component state. gcTime 0 drops the mutation (and the key
// in its result) from the cache as soon as it settles.
export function useMintBuildStatusKey() {
  const queryClient = useQueryClient()
  return useMutation({
    gcTime: 0,
    mutationFn: async (
      projectId: string
    ): Promise<{ repo: string; key: string; created_at: string; rotated: boolean }> => {
      const res = await apiFetch(`/api/build-status/key?project_id=${projectId}`, {
        method: 'POST',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Mint failed', res.status)
      return data
    },
    onSuccess: (_data, projectId) =>
      queryClient.invalidateQueries({ queryKey: queryKeys.buildStatusKey(projectId) }),
  })
}

export function useRevokeBuildStatusKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (projectId: string) => {
      const res = await apiFetch(`/api/build-status/key?project_id=${projectId}`, {
        method: 'DELETE',
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Revoke failed', res.status)
    },
    onSuccess: (_data, projectId) =>
      queryClient.invalidateQueries({ queryKey: queryKeys.buildStatusKey(projectId) }),
  })
}

// --- Project email (email-in): the address and what arrived at it ---

export interface ProjectEmailIn {
  address: string | null
  // The newest 10, newest first. `preview` is the start of what the sender
  // typed ('' when nothing typed was kept); the rest is read by opening the email.
  recent: {
    id: string
    from_name: string
    from_role: 'maker' | 'builder'
    received_at: string
    subject: string
    preview: string
  }[]
  dropped: {
    not_member: number
    auth_failed: number
    over_limit: number
    last_at: string | null // when the latest one was dropped
    last_auth_failed_from: string | null
  }
}

export function useProjectEmailIn(projectId: string | undefined) {
  return useQuery<ProjectEmailIn>({
    queryKey: queryKeys.projectEmailIn(projectId),
    queryFn: async () => {
      const res = await apiFetch(`/api/projects/email-in?project_id=${projectId}`)
      if (!res.ok) throw new HttpError('Failed to load project email', res.status)
      return res.json()
    },
    enabled: !!projectId,
    retry: false,
  })
}

// One received email as the note writer read it (GET /api/projects/email-in/message).
// Lines of kind 'new' were not held before, 'context' were already held, 'inside'
// were written into a quote by `by`; a '' text is a blank line.
export interface ProjectEmailMessage {
  id: string
  from_name: string
  from_role: 'maker' | 'builder'
  received_at: string
  subject: string
  truncated: boolean
  repeat: boolean
  typed: string
  quotes: {
    header: string
    author: 'member' | 'outsider' | 'unknown'
    label: string
    lines: { text: string; kind: 'new' | 'context' | 'inside'; by: string | null }[]
  }[]
}

// Fetches only once a row is chosen (emailId set).
export function useProjectEmailMessage(projectId: string, emailId: string | null) {
  return useQuery<ProjectEmailMessage>({
    queryKey: queryKeys.projectEmailMessage(projectId, emailId),
    queryFn: async () => {
      const res = await apiFetch(
        `/api/projects/email-in/message?project_id=${encodeURIComponent(projectId)}&email_id=${encodeURIComponent(emailId ?? '')}`
      )
      if (!res.ok) throw new HttpError('Failed to load project email', res.status)
      return res.json()
    },
    enabled: !!emailId,
    retry: false,
  })
}

// Creating is safe to repeat: a project that already has an address gets it back.
export function useCreateProjectEmailIn(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (): Promise<{ address: string }> => {
      const res = await apiFetch('/api/projects/email-in', {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Could not create the address', res.status)
      return data
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.projectEmailIn(projectId) }),
  })
}

// --- Round drafts ---

// What GET /api/rounds/[id] answers: the draft, and its brief's name for the page.
export type RoundDraftView = {
  draft: RoundDraft & { id: string }
  project: { slug: string | null; title: string | null; requester_first_name: string | null }
}

// One round draft, for an owner of its brief. A 403 or 404 is an HttpError,
// so the page can say which; no retry, as either answer is final.
export function useRoundDraft(id: string | null) {
  return useQuery<RoundDraftView>({
    queryKey: queryKeys.roundDraft(id),
    queryFn: async () => {
      const res = await apiFetch(`/api/rounds/${id}`)
      if (!res.ok) throw new HttpError('Failed to load the draft', res.status)
      return res.json()
    },
    enabled: !!id,
    retry: false,
  })
}

// Drafts the brief's next round now. No retry: each call is a curator call,
// and a retry must not spend a second one.
export function useDraftRound() {
  return useMutation({
    mutationFn: async (projectId: string): Promise<Record<string, unknown>> => {
      const res = await apiFetch('/api/rounds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project_id: projectId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Could not draft the round', res.status)
      return data
    },
    retry: false,
  })
}

// Turns a pending draft down. Settled either way, the draft is read again: a
// 409 means it is no longer pending, and the page shows what it is now.
export function useDismissRound() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string): Promise<{ draft_id: string; state: 'dismissed' }> => {
      const res = await apiFetch(`/api/rounds/${id}/dismiss`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new HttpError(data?.error || 'Could not dismiss the draft', res.status)
      return data
    },
    retry: false,
    onSettled: (_data, _error, id) =>
      queryClient.invalidateQueries({ queryKey: queryKeys.roundDraft(id) }),
  })
}
