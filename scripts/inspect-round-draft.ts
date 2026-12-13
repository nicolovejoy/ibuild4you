// Read-only look at a project's round drafts and its live brief's size, written
// to a git-ignored file. Prints numbers and names only, never the brief's or a
// maker's words (an invalid_payload message is withheld; see
// lib/rounds/inspect-report.ts). Nothing here writes to Firestore.
//
//   --slug S    the project's slug (required)
//   --limit N   how many of the latest drafts to show, 1 to 50 (default 5)
//   --out PATH  where to write; must be inside a .superpowers directory
//               (default .superpowers/round-draft-<slug>.txt)
//
// Usage (run from the main checkout; vite-node resolves the @/ alias through vitest.config.ts):
//   op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/inspect-round-draft.ts -- --slug l6-shapes-positions-game
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { resolveOutFile } from '@/lib/ops/out-file'
import { draftReportLines, sizeTableLines } from '@/lib/rounds/inspect-report'
import { briefSizeTable } from '@/lib/rounds/size-table'
import type { RoundDraft } from '@/lib/rounds/types'

const USAGE = `Usage:
  inspect-round-draft.ts --slug S [--limit N] [--out PATH]
  --limit is a whole number from 1 to 50 (default 5)
  --out must be inside a .superpowers directory (default .superpowers/round-draft-S.txt)`

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function usage(message?: string): never {
  if (message) console.error(message + '\n')
  console.error(USAGE)
  process.exit(1)
}

// Parse and check every argument before anything touches Firebase.
const slug = arg('slug')
if (!slug) usage('Pass --slug.')
const limitArg = arg('limit') ?? '5'
const limit = Number(limitArg)
if (!/^\d+$/.test(limitArg) || limit < 1 || limit > 50)
  usage('--limit is a whole number from 1 to 50.')

const outFile = resolveOutFile(arg('out'), `round-draft-${slug}.txt`, process.cwd())
if (!outFile.ok) {
  console.error(outFile.message)
  process.exit(1)
}

// Credentials load only now, after the arguments passed.
const { initializeApp, cert, getApps } = await import('firebase-admin/app')
const { getFirestore } = await import('firebase-admin/firestore')

const sa = process.env.FIREBASE_SERVICE_ACCOUNT
if (!sa) {
  console.error('No FIREBASE_SERVICE_ACCOUNT (run via with-prod-env-ro.mjs)')
  process.exit(1)
}
const account = JSON.parse(sa)
if (!getApps().length) initializeApp({ credential: cert(account) })
const db = getFirestore()

// 1. The project, by exact slug.
const found = await db.collection('projects').where('slug', '==', slug).get()
if (found.size !== 1) {
  console.error(`"${slug}": ${found.size} projects with that slug.`)
  process.exit(1)
}
const projectId = found.docs[0].id
const project = found.docs[0].data()

// 2. Its drafts. No orderBy (no composite index exists for one): sort here.
const draftSnap = await db.collection('round_drafts').where('project_id', '==', projectId).get()
const drafts = draftSnap.docs
  .map((doc) => ({ id: doc.id, data: doc.data() as Partial<RoundDraft> }))
  .sort((a, b) => (b.data.created_at ?? '').localeCompare(a.data.created_at ?? ''))
  .slice(0, limit)

// 3. Its brief. With several, the one updated last.
const briefSnap = await db.collection('briefs').where('project_id', '==', projectId).get()
const briefDocs = [...briefSnap.docs].sort((a, b) =>
  String(b.data().updated_at ?? '').localeCompare(String(a.data().updated_at ?? ''))
)
const brief = briefDocs[0]

const calls = project.round_draft_calls_today as { day?: string; count?: number } | null | undefined
const callsText = calls ? `${calls.day ?? '-'} ${calls.count ?? 0}` : '-'

const lines: string[] = [
  `READ-ONLY inspection, ${new Date().toISOString()}`,
  `Firebase project: ${account.project_id}`,
  `${slug}: round_drafts ${draftSnap.size}, showing the latest ${drafts.length}`,
  `round_autodraft ${project.round_autodraft === true}  round_draft_pending_id ${project.round_draft_pending_id ? 'set' : 'none'}  calls today ${callsText}`,
  '',
]
if (drafts.length === 0) lines.push('no drafts')
drafts.forEach((draft, i) => {
  if (i > 0) lines.push('')
  lines.push(...draftReportLines(draft.id, draft.data))
})
lines.push('')
if (!brief) {
  lines.push('no brief document')
} else {
  const data = brief.data()
  lines.push(
    `brief ${brief.id}  version ${data.version ?? '-'}  updated_at ${data.updated_at ?? '-'}  (briefs found: ${briefDocs.length})`
  )
  lines.push(...sizeTableLines(briefSizeTable(data.content)))
}

mkdirSync(dirname(outFile.path), { recursive: true })
writeFileSync(outFile.path, lines.join('\n') + '\n')
console.log(`Wrote ${outFile.path} (${drafts.length} drafts).`)
