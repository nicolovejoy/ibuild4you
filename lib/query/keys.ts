// Centralized React Query key factories. Keep all keys behind these helpers
// so invalidation is grep-able and the same query never has two key shapes.

export const queryKeys = {
  currentUser: () => ['currentUser'] as const,
  projects: () => ['projects'] as const,
  project: (idOrSlug: string | undefined) => ['project', idOrSlug] as const,
  resolveProject: (slugOrId: string | undefined) => ['resolveProject', slugOrId] as const,
  brief: (projectId: string | undefined) => ['brief', projectId] as const,
  briefVersions: (projectId: string | undefined) => ['briefVersions', projectId] as const,
  briefNotes: (projectId: string | undefined) => ['briefNotes', projectId] as const,
  buildReports: (projectId: string | undefined) => ['build-reports', projectId] as const,
  sessions: (projectId: string | undefined) => ['sessions', projectId] as const,
  members: (projectId: string | undefined) => ['members', projectId] as const,
  messages: (sessionId: string | undefined) => ['messages', sessionId] as const,
  files: (projectId: string | undefined) => ['files', projectId] as const,
  folders: (projectId: string | undefined) => ['folders', projectId] as const,
  apps: () => ['apps'] as const,
  app: (slug: string | undefined) => ['app', slug] as const,
  appAdmins: (slug: string | undefined) => ['app-admins', slug] as const,
  appReadKey: (slug: string | undefined) => ['app-read-key', slug] as const,
  buildStatusKey: (projectId: string | undefined) => ['build-status-key', projectId] as const,
  projectEmailIn: (projectId: string | undefined) => ['project-email-in', projectId] as const,
  projectEmailMessage: (projectId: string | undefined, emailId: string | null) =>
    ['project-email-message', projectId, emailId] as const,
  fileUrl: (fileId: string | undefined) => ['fileUrl', fileId] as const,
  roundDraft: (id: string | null) => ['round-draft', id] as const,
}
