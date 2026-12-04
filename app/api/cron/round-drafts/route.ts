import { NextResponse } from 'next/server'
import { getAdminDb } from '@/lib/api/firebase-server-helpers'
import { isAuthorizedCron } from '@/lib/api/cron-auth'
import { newCuratorClient } from '@/lib/rounds/curator'
import { runRoundDraftsCron } from '@/lib/rounds/cron'

// A draft is a single Opus call, which can run for minutes. The runner stops
// starting new briefs after CRON_BUDGET_MS so the last one fits.
export const maxDuration = 300

// Daily cron (see vercel.json, "0 14 * * *" = 06:00 PT in winter): drafts the
// next round for each brief with `round_autodraft` on. The rules are in
// lib/rounds/cron.ts; this route only checks the cron secret and reports.
export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // One brief's throw is caught inside the runner. A throw that reaches here
  // (the first query, Firestore down) gets a named line, as notify-digest does.
  let summary: Awaited<ReturnType<typeof runRoundDraftsCron>>
  try {
    summary = await runRoundDraftsCron(getAdminDb(), {
      now: new Date(),
      client: newCuratorClient(),
    })
  } catch (err) {
    console.log(
      JSON.stringify({
        event: 'round_cron_failed',
        error: err instanceof Error ? err.message : String(err),
      })
    )
    return NextResponse.json({ error: 'round_cron_failed' }, { status: 500 })
  }
  console.log(JSON.stringify({ event: 'round_cron_done', ...summary }))
  return NextResponse.json(summary, { status: 200 })
}
