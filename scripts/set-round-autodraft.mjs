#!/usr/bin/env node
// Turn the daily round-draft check on or off for one brief (projects.round_autodraft).
// Dry run by default; pass --apply to write. The switch lives only in Firestore,
// so this script is the way to flip it. It prints the current value, the new
// value and how many active owners the brief has (never an address), because
// the approval email goes to every owner and `on` is meant for a brief with one.
//
// Usage (write-capable key; see the prod-creds memory, run by Nico):
//   FIREBASE_SERVICE_ACCOUNT="$(op document get ibuild4you-firestore-admin --vault dev-secrets)" node scripts/set-round-autodraft.mjs l6-shapes-positions-game on
//   ... --apply
//
// `on` refuses unless the brief has exactly one active owner; --allow-owners
// overrides that. `off` never refuses (it is the emergency stop).
import { initializeApp, cert } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const [slug, mode] = positional
const apply = process.argv.includes('--apply')
const allowOwners = process.argv.includes('--allow-owners')

if (positional.length !== 2 || !slug || (mode !== 'on' && mode !== 'off')) {
  console.error(
    'Usage: node scripts/set-round-autodraft.mjs <slug> on|off [--apply] [--allow-owners]'
  )
  process.exit(1)
}
const next = mode === 'on'

const sa = process.env.FIREBASE_SERVICE_ACCOUNT
if (!sa) {
  console.error('Set FIREBASE_SERVICE_ACCOUNT')
  process.exit(1)
}
const serviceAccount = JSON.parse(sa)
initializeApp({ credential: cert(serviceAccount) })
const db = getFirestore()
// The preview and production keys both work and the rest of the output looks
// the same, so say which Firebase project this is. The project id is not a
// secret; nothing else from the key is printed.
console.log(`Firebase project: ${serviceAccount.project_id}`)

const projects = await db.collection('projects').where('slug', '==', slug).get()
if (projects.size !== 1) {
  console.error(`Expected one project with slug ${slug}, found ${projects.size}`)
  process.exit(1)
}
const project = projects.docs[0]

// Active owner rows: role owner and no removed_at.
const members = await db
  .collection('project_members')
  .where('project_id', '==', project.id)
  .where('role', '==', 'owner')
  .get()
const owners = members.docs.filter((d) => !d.data().removed_at).length

const before = project.data().round_autodraft === true
console.log(`${slug}: round_autodraft ${before} -> ${next}; active owners: ${owners}`)

if (next && owners !== 1 && !allowOwners) {
  console.error(`Expected one owner, found ${owners}. Pass --allow-owners to switch on anyway.`)
  process.exit(1)
}

if (before === next) {
  console.log('Nothing to change.')
} else if (!apply) {
  console.log('Dry run. Add --apply to write.')
} else {
  await project.ref.update({ round_autodraft: next })
  console.log('Written.')
}
