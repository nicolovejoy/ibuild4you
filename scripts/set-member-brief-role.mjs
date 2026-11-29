#!/usr/bin/env node
// Set (or clear) one member's stored brief_role on one brief. Dry run by
// default; pass --apply to write. Exists because nobody can edit their own
// project_members row in the app, so an owner's stray brief_role (which wins
// over the role when the dashboard picks a section) needs a script.
//
// Usage (write-capable key; see the prod-creds memory, run by Nico):
//   FIREBASE_SERVICE_ACCOUNT="$(op document get ibuild4you-firestore-admin --vault dev-secrets)" node scripts/set-member-brief-role.mjs --slug l6-shapes-positions-game --email someone@example.com --brief-role null
//   ... --apply
//
// --brief-role takes originator | reviewer | contributor | null (null clears it).
import { initializeApp, cert } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const slug = arg('slug')
const email = arg('email')?.trim().toLowerCase()
const raw = arg('brief-role')
const apply = process.argv.includes('--apply')

const ALLOWED = ['originator', 'reviewer', 'contributor', 'null']
if (!slug || !email || !ALLOWED.includes(raw)) {
  console.error('Need --slug, --email and --brief-role (originator|reviewer|contributor|null)')
  process.exit(1)
}
const briefRole = raw === 'null' ? null : raw

const sa = process.env.FIREBASE_SERVICE_ACCOUNT
if (!sa) {
  console.error('Set FIREBASE_SERVICE_ACCOUNT')
  process.exit(1)
}
initializeApp({ credential: cert(JSON.parse(sa)) })
const db = getFirestore()

const projects = await db.collection('projects').where('slug', '==', slug).get()
if (projects.size !== 1) {
  console.error(`Expected one project with slug ${slug}, found ${projects.size}`)
  process.exit(1)
}
const projectId = projects.docs[0].id

const members = await db
  .collection('project_members')
  .where('project_id', '==', projectId)
  .where('email', '==', email)
  .get()
if (members.size !== 1) {
  console.error(`Expected one member row for ${email} on ${slug}, found ${members.size}`)
  process.exit(1)
}
const row = members.docs[0]
const before = row.data().brief_role ?? null
console.log(`${slug} / ${email}: role=${row.data().role} brief_role ${before} -> ${briefRole}`)

if (before === briefRole) {
  console.log('Nothing to change.')
} else if (!apply) {
  console.log('Dry run. Add --apply to write.')
} else {
  await row.ref.update({ brief_role: briefRole })
  console.log('Written.')
}
