// Reads and seeds the round curator's memory for one brief: three plain-text
// files (about, voice, promises) at projects/{id}/curator_memory/{name}.
// The read and write rules (versions, the 4,000 and 10,000 character caps) live
// in lib/rounds/memory.ts; this script only calls them.
//
//   get      --slug S                      print the three files, each with its version and updated_by
//   put      --slug S --file F --from PATH [--by seed|builder] [--apply]
//                                          show the text and its length; writes only with --apply
//   history  --slug S --file F             list the versions of one file
//
// F is about, voice or promises. `put` without --apply changes nothing.
//
// Usage (vite-node resolves the @/ alias through vitest.config.ts; `get` and
// `history` are read-only, so use the read-only wrapper for them):
//   op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/curator-memory.ts -- get --slug l6-shapes-positions-game
// `put --apply` writes, so it needs the read-write wrapper your runbook names.
import { readFileSync } from 'node:fs'
import { MEMORY_FILE_CAP, MEMORY_NAMES, MEMORY_TOTAL_CAP, type MemoryName } from '@/lib/rounds/types'
import { checkMemoryUpdates, readCuratorMemory, writeCuratorMemory } from '@/lib/rounds/memory'

const USAGE = `Usage:
  curator-memory.ts get --slug S
  curator-memory.ts put --slug S --file about|voice|promises --from PATH [--by seed|builder] [--apply]
  curator-memory.ts history --slug S --file about|voice|promises`

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const flag = (name: string) => process.argv.includes(`--${name}`)

function usage(message?: string): never {
  if (message) console.error(message + '\n')
  console.error(USAGE)
  process.exit(1)
}

// Parse and check every argument before anything touches Firebase.
const command = process.argv.find((a) => a === 'get' || a === 'put' || a === 'history')
const slug = arg('slug')
const fileArg = arg('file')
const from = arg('from')
const by = arg('by') ?? 'seed'
const apply = flag('apply')

if (!command) usage()
if (!slug) usage('Pass --slug.')
if (command !== 'get' && !(MEMORY_NAMES as readonly string[]).includes(fileArg ?? '')) {
  usage('Pass --file about, voice or promises.')
}
if (command === 'put') {
  if (!from) usage('Pass --from PATH.')
  if (by !== 'seed' && by !== 'builder') usage('--by is seed or builder.')
}
// Read the file now, so a wrong path fails at once with no credentials needed.
let putText = ''
if (command === 'put') {
  try {
    putText = readFileSync(from!, 'utf8')
  } catch (err) {
    usage(`Cannot read --from ${from}: ${err instanceof Error ? err.message : String(err)}`)
  }
}
const file = fileArg as MemoryName

// Credentials load only now, after the arguments passed.
const { initializeApp, cert, getApps } = await import('firebase-admin/app')
const { getFirestore } = await import('firebase-admin/firestore')

const sa = process.env.FIREBASE_SERVICE_ACCOUNT
if (!sa) {
  console.error('No FIREBASE_SERVICE_ACCOUNT (run via with-prod-env-ro.mjs)')
  process.exit(1)
}
if (!getApps().length) initializeApp({ credential: cert(JSON.parse(sa)) })
const db = getFirestore()

// An exact slug only: a memory write must not land on a guessed brief.
const found = await db.collection('projects').where('slug', '==', slug).get()
if (found.size !== 1) {
  console.error(`"${slug}": ${found.size} projects with that slug.`)
  process.exit(1)
}
const projectId = found.docs[0].id
const memoryDocs = db.collection('projects').doc(projectId).collection('curator_memory')

if (command === 'get') {
  for (const name of MEMORY_NAMES) {
    const snap = await memoryDocs.doc(name).get()
    const d = snap.data()
    console.log(`\n=== ${name} ===`)
    if (!d) {
      console.log('(not written yet; the curator reads it as empty)')
      continue
    }
    console.log(`version ${d.version}, updated_by ${d.updated_by}, updated_at ${d.updated_at}, ${String(d.text ?? '').length} characters\n`)
    console.log(d.text)
  }
} else if (command === 'history') {
  const current = await memoryDocs.doc(file).get()
  const archived = await memoryDocs.doc(file).collection('versions').get()
  const rows = archived.docs.map((v) => v.data())
  if (current.exists) rows.push(current.data()!)
  rows.sort((a, b) => Number(a.version) - Number(b.version))
  if (!rows.length) console.log(`${file}: no versions`)
  for (const r of rows) {
    const live = current.exists && r.version === current.data()!.version ? ' (current)' : ''
    console.log(`v${r.version}${live}  ${r.updated_at}  by ${r.updated_by}  ${String(r.text ?? '').length} characters`)
  }
} else {
  const text = putText
  console.log(text)
  console.log(`\n--- ${file}: ${text.length} characters (cap ${MEMORY_FILE_CAP} per file, ${MEMORY_TOTAL_CAP} for the three)`)

  // The same check the curator's own updates go through.
  const current = await readCuratorMemory(db, projectId)
  const { refused } = checkMemoryUpdates(current, [{ file, text }])
  if (refused.length) {
    console.error(`Refused: ${refused[0].reason}. Nothing written.`)
    process.exit(1)
  }
  if (!apply) {
    console.log('Dry run. Add --apply to write it.')
  } else {
    const version = await writeCuratorMemory(db, projectId, file, text, by as 'seed' | 'builder', new Date().toISOString())
    console.log(`Written: ${file} is now version ${version}, updated_by ${by}.`)
  }
}
