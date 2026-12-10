// The next-convo prep, built on the server with no browser.
//
// The Brief tab's "Copy next-convo prep" button reads four routes and calls
// buildNextConvoPrompt. This does the same reads against Firestore, through
// the same functions those routes call, and returns the user content and the
// stamp. It does not change the Brief tab: the one rule for each read lives in
// one place, so the two cannot drift apart.
//
//   GET /api/briefs/notes   -> getLatestBriefDoc + listUnfoldedNotes
//   GET /api/briefs         -> getLatestBriefDoc (the content)
//   GET /api/build-status   -> loadReportsForPrep
//   GET /api/sessions       -> listVisibleSessions (archived left out)

import type { Firestore } from 'firebase-admin/firestore'
import type { BriefContent, BriefNote, BuildReport, PrepStamp } from '@/lib/types'
import { getLatestBriefDoc } from '@/lib/api/latest-brief'
import { listUnfoldedNotes } from '@/lib/api/brief-notes'
import { loadReportsForPrep } from '@/lib/build-status/prep-reports'
import { listVisibleSessions } from '@/lib/sessions/list'
import { hasBriefContent } from '@/lib/brief/has-content'
import { briefSizeChars } from './brief-size'
import { toLocale } from '@/lib/locale'
import {
  buildNextConvoUserContent,
  prepModeLine,
  prepSizeMode,
  type PrepSizeMode,
} from './next-convo-prompt'

export interface ServerPrep {
  // buildNextConvoUserContent(...): the part of the prep after the system prompt.
  userContent: string
  // Built by code, like the page does: the live version and EVERY unfolded
  // note and report id (a paste folds exactly the ids the stamp carries).
  stamp: Required<PrepStamp>
  // False when the project has no brief or an empty one (the note writer makes
  // an empty doc to hang notes on). A caller that needs a brief stops here.
  // To tell the two apart: stamp.brief_version is 0 only when there is no doc.
  hasBriefContent: boolean
  // 'no_brief' stops the round. 'over_budget' makes the round a rewrite.
  sizeMode: PrepSizeMode
  modeLine: string
  // Compact size of the brief as the prep counts it (0 with no content).
  briefSizeChars: number
  projectTitle: string
  sessionCount: number
  // The inputs behind the text, for a caller that wants to look inside.
  currentBrief: BriefContent | null
  notes: BriefNote[]
  reports: Omit<BuildReport, 'body_hash'>[]
  // The newest posted_at of ALL reports, folded ones included. It is not a
  // sign of new work: for that, look at notes.length and reports.length.
  latestReportAt: string | null
}

// Throws when the project is missing ('project_not_found') or when any read
// fails. The Brief tab is more forgiving (it leaves the "Sessions so far" line
// out when the session read fails); a server caller should not draft from a
// partial read, so it gets the error.

export async function buildPrepForProject(db: Firestore, projectId: string): Promise<ServerPrep> {
  const projectDoc = await db.collection('projects').doc(projectId).get()
  if (!projectDoc.exists) throw new Error('project_not_found')
  const project = projectDoc.data() as { title?: string; language?: unknown }
  const projectTitle = project.title ?? ''

  // One brief document gives the version and the content, so they cannot
  // disagree (the page has to re-read when its two reads disagree). The
  // unfolded notes hang under that same document.
  const briefDoc = await getLatestBriefDoc(db, projectId)
  const briefVersion = briefDoc ? ((briefDoc.data().version as number) || 0) : 0
  const liveContent = briefDoc ? (briefDoc.data().content as BriefContent | undefined) : undefined
  const currentBrief = liveContent && hasBriefContent(liveContent) ? liveContent : null
  const notes = briefDoc ? await listUnfoldedNotes(db, briefDoc.id) : []

  const [{ reports, latest_posted_at }, sessions] = await Promise.all([
    loadReportsForPrep(db, projectId),
    listVisibleSessions(db, projectId),
  ])
  const sessionCount = sessions.length

  const stamp: Required<PrepStamp> = {
    brief_version: briefVersion,
    note_ids: notes.map((n) => n.id),
    report_ids: reports.map((r) => r.id),
  }

  const userContent = buildNextConvoUserContent({
    currentBrief,
    notes,
    stamp,
    // The prep only reads the fields the server returns, which leave body_hash out.
    reports: reports as BuildReport[],
    latestReportAt: latest_posted_at,
    projectTitle,
    sessionCount,
    language: toLocale(project.language),
  })

  return {
    userContent,
    stamp,
    hasBriefContent: currentBrief !== null,
    sizeMode: prepSizeMode(currentBrief),
    modeLine: prepModeLine(currentBrief),
    briefSizeChars: currentBrief ? briefSizeChars(currentBrief) : 0,
    projectTitle,
    sessionCount,
    currentBrief,
    notes,
    reports,
    latestReportAt: latest_posted_at,
  }
}
