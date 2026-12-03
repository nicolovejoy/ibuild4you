import type { Firestore } from 'firebase-admin/firestore'
import type { BuildReport } from '@/lib/types'
import { latestReportAt, listUnfoldedReports } from './reports'

// What GET /api/build-status returns to the Brief tab's prep, and what the
// server-side prep reads: the unfolded reports, oldest first, without the
// internal body_hash, and the newest posted_at of all (folded or not), without
// reading every report ever posted. One function so the two cannot differ.
export async function loadReportsForPrep(
  db: Firestore,
  projectId: string
): Promise<{ reports: Omit<BuildReport, 'body_hash'>[]; latest_posted_at: string | null }> {
  const [unfolded, latest_posted_at] = await Promise.all([
    listUnfoldedReports(db, projectId),
    latestReportAt(db, projectId),
  ])
  const reports = unfolded.map((r) => {
    const copy: Partial<BuildReport> = { ...r }
    delete copy.body_hash
    return copy as Omit<BuildReport, 'body_hash'>
  })
  return { reports, latest_posted_at }
}
