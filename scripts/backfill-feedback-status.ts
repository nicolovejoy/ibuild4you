// One-off backfill for Loop states (#281). Rewrites every feedback row's
// status to open or closed (lib/feedback/status.ts has the mapping), and
// archives rows stored as spam that are not archived yet. Leaves updated_at
// alone: this is a migration, not an edit. Prints counts only, never ids,
// bodies or emails. Safe to run twice: the second run finds nothing to change.
// Each write is conditional on the row not having changed since it was read, so
// a reply or edit that lands mid-run is never overwritten.
//
// Dry run (read-only key; vite-node resolves the @/ alias through vitest.config.ts):
//   op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/backfill-feedback-status.ts
// Apply: the same with a full-access key and `-- --apply` at the end (see the
// plan's "After merge" for the write command).
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { statusBackfillPatch } from '@/lib/feedback/status'

const BATCH_SIZE = 400

async function main() {
  const apply = process.argv.includes('--apply')
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT
  if (!sa) {
    console.error(
      'Set FIREBASE_SERVICE_ACCOUNT (run via scripts/with-prod-env-ro.mjs or with-prod-env.mjs)'
    )
    process.exit(1)
  }
  if (!getApps().length) initializeApp({ credential: cert(JSON.parse(sa)) })
  const db = getFirestore()

  const snap = await db.collection('feedback').select('status', 'archived_at').get()
  const now = new Date().toISOString()
  const moves = new Map<string, number>() // "acknowledged -> open" → count
  const writes: Array<{
    ref: FirebaseFirestore.DocumentReference
    patch: Record<string, string>
    updateTime: FirebaseFirestore.Timestamp
  }> = []
  let archived = 0
  for (const doc of snap.docs) {
    const data = doc.data()
    const patch = statusBackfillPatch(data, now)
    const from = typeof data.status === 'string' ? data.status : '(missing)'
    const label = patch ? `${from} -> ${patch.status}` : `${from} (unchanged)`
    moves.set(label, (moves.get(label) ?? 0) + 1)
    if (!patch) continue
    if (patch.archived_at) archived++
    writes.push({ ref: doc.ref, patch, updateTime: doc.updateTime })
  }

  console.log(
    `feedback rows: ${snap.size}; to change: ${writes.length}; spam to archive: ${archived}`
  )
  for (const [label, n] of [...moves].sort()) console.log(`  ${label}: ${n}`)

  if (!apply) {
    console.log('Dry run. Re-run with -- --apply and a full-access key to write.')
    return
  }
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    const batch = db.batch()
    for (const w of writes.slice(i, i + BATCH_SIZE)) {
      batch.update(w.ref, w.patch, { lastUpdateTime: w.updateTime })
    }
    try {
      await batch.commit()
    } catch (err) {
      // A refused precondition (a row changed during the run) fails the whole
      // batch. Only the error code is printed: the message can hold a row id.
      const code = (err as { code?: unknown }).code ?? 'unknown'
      console.error(
        `A batch of writes failed (error code ${code}). Code 9 means a row changed during the run. Batches before it (${i} change(s)) were applied. Running the script again is safe.`
      )
      process.exit(1)
    }
  }
  console.log(`Applied ${writes.length} change(s).`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
