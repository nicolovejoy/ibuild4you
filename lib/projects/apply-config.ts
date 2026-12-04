import { generateSlug } from '@/lib/utils'
import { isLocale } from '@/lib/locale'
import { applyImportToOpenSession } from '@/lib/sessions/apply-import'
import { isBriefModel, MODEL_ERROR } from '@/lib/agent/model-choices'
import { ensureUniqueSlug } from '@/lib/projects/slug'

// The rules of a project setup update, shared by PATCH /api/projects and the
// round approval. The caller has already checked the role; everything else
// lives here. The result says what to send back: the route maps it 1:1 to a
// JSON response.

export type ProjectConfigResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; status: 400 | 404; body: Record<string, unknown> }

function refuse(status: 400 | 404, body: Record<string, unknown>): ProjectConfigResult {
  return { ok: false, status, body }
}

// `projectData` is the project's stored document when the caller already has
// it; it is read here (and a missing project answered 404) when left out.
export async function applyProjectConfig(
  db: FirebaseFirestore.Firestore,
  project_id: string,
  updates: Record<string, unknown>,
  projectData?: Record<string, unknown>
): Promise<ProjectConfigResult> {
  let existing = projectData
  if (!existing) {
    const projectDoc = await db.collection('projects').doc(project_id).get()
    if (!projectDoc.exists) {
      return refuse(404, { error: 'Project not found' })
    }
    existing = projectDoc.data()
  }

  // Only allow updating specific setup fields; unknown fields are ignored.
  const allowed = ['welcome_message', 'nudge_message', 'seed_questions', 'context', 'title', 'builder_directives', 'session_mode', 'requester_first_name', 'requester_last_name', 'last_nudged_at', 'prep_copied_at', 'payload_pasted_at', 'payload_pasted_version', 'last_builder_activity_at', 'identity', 'github_repo', 'auto_reminders_enabled', 'language', 'hide_title_in_previews', 'model'] as const
  if ('language' in updates && !isLocale(updates.language)) {
    return refuse(400, { error: 'language must be one of: en, fr' })
  }
  if ('hide_title_in_previews' in updates && typeof updates.hide_title_in_previews !== 'boolean') {
    return refuse(400, { error: 'hide_title_in_previews must be a boolean' })
  }
  // Blank or null clears the choice (back to Default); anything else must be an allowed id.
  if ('model' in updates && updates.model !== '' && updates.model !== null && !isBriefModel(updates.model)) {
    return refuse(400, { error: MODEL_ERROR })
  }
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  for (const key of allowed) {
    if (key in updates) {
      patch[key] = updates[key]
    }
  }
  if ('model' in updates && !isBriefModel(updates.model)) patch.model = null
  // Only the copy buttons send last_nudged_at, so the server records it as a
  // copy. The client cannot claim an email, and the email route is the only
  // writer of method 'email'. A copy leaves last_nudged_to and
  // last_nudge_emailed_at alone, so they always describe the last email. The
  // three method and email fields are not in `allowed`.
  if ('last_nudged_at' in updates) {
    patch.last_nudged_method = 'copy'
    // The browser's clock is not compared with server times (the reminder line
    // takes the newest of copies, emails and the cron), so the server's time
    // replaces the client's. Builder activity sent in the same request is the
    // same moment (useNudgeCopy sends both).
    patch.last_nudged_at = patch.updated_at
    if ('last_builder_activity_at' in updates) patch.last_builder_activity_at = patch.updated_at
  }

  // Regenerate slug when title changes
  if (patch.title && typeof patch.title === 'string') {
    patch.slug = await ensureUniqueSlug(db, generateSlug(patch.title), project_id)
  }

  await db.collection('projects').doc(project_id).update(patch)

  // A later payload import: clean and re-arm the open conversation (#214).
  // Best effort; the project update above already succeeded.
  // The answer says what the import did, so the builder's page does not have to
  // guess it from messages that may still be stale. null = the step threw.
  let importApplied: Awaited<ReturnType<typeof applyImportToOpenSession>>['result'] | null | undefined
  let importWelcomePosted: boolean | undefined
  if ('payload_pasted_at' in updates) {
    importApplied = null
    importWelcomePosted = false
    try {
      const outcome = await applyImportToOpenSession(db, project_id, { ...existing, ...patch }, patch.updated_at as string)
      console.log('[projects] apply_import', { project_id, result: outcome.result, welcome_posted: outcome.welcomePosted })
      importApplied = outcome.result
      importWelcomePosted = outcome.welcomePosted
    } catch (err) {
      console.error('[projects] apply_import_failed', err)
    }
  }

  return {
    ok: true,
    body: {
      id: project_id,
      ...patch,
      ...(importApplied !== undefined
        ? { import_applied: importApplied, import_welcome_posted: importWelcomePosted }
        : {}),
    },
  }
}
