#!/usr/bin/env node
// READ-ONLY. Is a Loop host app's signed identity working? For one app slug it
// prints the app's canonical slug and legacy slugs, the key ids (never a secret
// value) and active_kid in loop_signing_secrets, and how many of its feedback
// rows are verified and not, with the newest created_at (UTC) of each and the
// counts for the last 7 days. No address and no report text.
//
// Usage:
//   op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs node scripts/inspect-loop-identity.mjs l6-music
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const slugArg = process.argv[2]
if (!slugArg) { console.error('Usage: node scripts/inspect-loop-identity.mjs <appSlug>'); process.exit(1) }

const sa = process.env.FIREBASE_SERVICE_ACCOUNT
if (!sa) { console.error('No FIREBASE_SERVICE_ACCOUNT (run via with-prod-env-ro.mjs)'); process.exit(1) }
const account = JSON.parse(sa)
if (!getApps().length) initializeApp({ credential: cert(account) })
const db = getFirestore()
console.log(`firebase project: ${account.project_id}`)

// The app: by its own slug, else as a legacy slug of another app.
let appDoc = await db.collection('apps').doc(slugArg).get()
if (appDoc.exists) {
  console.log(`app: "${slugArg}" is a canonical slug`)
} else {
  const legacy = await db.collection('apps').where('legacy_slugs', 'array-contains', slugArg).limit(1).get()
  if (legacy.empty) { console.log(`app: no app has "${slugArg}" as its slug or a legacy slug`); process.exit(0) }
  appDoc = legacy.docs[0]
  console.log(`app: "${slugArg}" is a LEGACY slug of "${appDoc.id}"`)
}
const slug = appDoc.id
const app = appDoc.data()
console.log(`legacy_slugs: ${JSON.stringify(app.legacy_slugs ?? [])}`)
// Print only fields whose name suggests the identity requirement; values are booleans.
for (const [k, v] of Object.entries(app)) {
  if (/identity/i.test(k) && typeof v === 'boolean') console.log(`app.${k}: ${v}`)
}

const secret = await db.collection('loop_signing_secrets').doc(slug).get()
if (!secret.exists) {
  console.log(`loop_signing_secrets/${slug}: no doc`)
} else {
  const d = secret.data()
  console.log(`loop_signing_secrets/${slug}: key ids ${JSON.stringify(Object.keys(d.keys ?? {}).sort())}, active_kid ${JSON.stringify(d.active_kid ?? null)}`)
}

// Sam's prompt and the note writer read the canonical slug AND every legacy
// slug (feedbackIdsForBrief), so rows still stored under a legacy slug count.
// "verified" here is the rule the prompt's sender label uses (senderOf in
// lib/agent/prototype-feedback.ts): the stored flag, or a signed-in sender.
const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
const isClosed = (r) => r.status === 'closed'
// Archived rows and stored spam are hidden from the inbox and from Sam (isHiddenFeedback).
const isHidden = (r) => Boolean(r.archived_at) || r.status === 'spam'
const isVerified = (r) =>
  r.submitter_email_verified === true || (typeof r.submitter_uid === 'string' && r.submitter_uid.length > 0)
const report = (label, list) => {
  const times = list.map((r) => String(r.created_at ?? '')).filter(Boolean).sort()
  const recent = times.filter((t) => t > weekAgo).length
  const notClosed = list.filter((r) => !isClosed(r) && !isHidden(r)).length
  console.log(`  ${label}: ${list.length} (open and shown to Sam: ${notClosed}; hidden: ${list.filter(isHidden).length}; last 7 days: ${recent}), oldest ${times[0] ?? 'none'}, newest ${times.at(-1) ?? 'none'}`)
}
for (const id of [slug, ...(app.legacy_slugs ?? [])]) {
  const rows = (await db.collection('feedback').where('project_id', '==', id).get()).docs.map((d) => d.data())
  console.log(`feedback rows stored under "${id}": ${rows.length}`)
  report('verified', rows.filter(isVerified))
  report('not verified, with an address', rows.filter((r) => !isVerified(r) && r.submitter_email))
  report('not verified, no address', rows.filter((r) => !isVerified(r) && !r.submitter_email))
  const statuses = {}
  for (const r of rows) statuses[String(r.status ?? '(none)')] = (statuses[String(r.status ?? '(none)')] ?? 0) + 1
  console.log(`  statuses: ${JSON.stringify(statuses)}`)
}
