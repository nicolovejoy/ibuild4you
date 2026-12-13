// READ-ONLY: writes one conversation of a project (its messages, the brief
// notes made from it, and the email-only notes written during it) to a
// git-ignored file. The file holds the maker's words, so it goes only inside a
// .superpowers directory, and nothing from a message or a note is printed:
// stdout gets one line of counts, and a failed read prints only the error's
// name. Nothing here writes to Firestore.
//
//   --project SLUG       the project's slug (required)
//   --conversation N     which conversation, a whole number from 1 up (required);
//                        counted among the non-archived sessions in created order
//   --out PATH           where to write; must be inside a .superpowers directory
//                        (default .superpowers/conversation-<slug>-<n>.txt)
//
// Usage (run from the main checkout; vite-node resolves the @/ alias through vitest.config.ts):
//   op run --env-file=.env.ops.tpl -- node scripts/with-prod-env-ro.mjs npx vite-node --config vitest.config.ts scripts/read-conversation.ts -- --project l6-shapes-positions-game --conversation 35
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { resolveOutFile } from '@/lib/ops/out-file'
import {
  conversationByNumber,
  conversationFileText,
  notesForConversation,
  type ExportMessage,
  type ExportNote,
  type ExportSession,
} from '@/lib/sessions/conversation-export'

const USAGE = `Usage:
  read-conversation.ts --project SLUG --conversation N [--out PATH]
  --conversation is a whole number from 1 up (counted among the non-archived sessions)
  --out must be inside a .superpowers directory (default .superpowers/conversation-SLUG-N.txt)`

function usage(message?: string): never {
  if (message) console.error(message + '\n')
  console.error(USAGE)
  process.exit(1)
}

// undefined when the flag is absent. A flag with no value, or whose value
// starts with `--` (the next flag), is a usage error.
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0) return undefined
  const value = process.argv[i + 1]
  if (value === undefined || value.startsWith('--')) usage(`--${name} needs a value.`)
  return value
}

// Parse and check every argument before anything touches Firebase.
const slug = arg('project')
if (!slug) usage('Pass --project.')
const conversationArg = arg('conversation')
if (!conversationArg || !/^\d+$/.test(conversationArg) || Number(conversationArg) < 1)
  usage('--conversation is a whole number from 1 up.')
const number = Number(conversationArg)

const outFile = resolveOutFile(arg('out'), `conversation-${slug}-${number}.txt`, process.cwd())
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

let text: string
let counts: { messages: number; own: number; unattached: number }
try {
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

  // 2. Its sessions. No orderBy: conversationByNumber sorts them.
  const sessionSnap = await db.collection('sessions').where('project_id', '==', projectId).get()
  const sessions = sessionSnap.docs.map(
    (doc) => ({ ...doc.data(), id: doc.id }) as unknown as ExportSession
  )
  const picked = conversationByNumber(sessions, number)
  if (!picked) {
    const visible = sessions.filter((s) => s.status !== 'archived').length
    console.error(`No conversation ${number}: this brief has ${visible} conversations.`)
    process.exit(1)
  }

  // 3. The conversation's messages.
  const messageSnap = await db.collection('messages').where('session_id', '==', picked.session.id).get()
  const messages = messageSnap.docs.map((doc) => doc.data() as unknown as ExportMessage)

  // 4. The notes of every brief of the project, in one list.
  const briefSnap = await db.collection('briefs').where('project_id', '==', projectId).get()
  const notes: ExportNote[] = []
  for (const brief of briefSnap.docs) {
    const noteSnap = await brief.ref.collection('notes').get()
    for (const doc of noteSnap.docs) notes.push({ ...doc.data(), id: doc.id } as unknown as ExportNote)
  }
  const forConversation = notesForConversation(notes, picked.session, picked.next)

  text = conversationFileText({
    slug,
    number,
    total: picked.total,
    session: picked.session,
    messages,
    notes: forConversation,
  })
  counts = {
    messages: messages.length,
    own: forConversation.own.length,
    unattached: forConversation.unattached.length,
  }
} catch (error) {
  // Only the error's name: a message could quote document text.
  console.error(`Read failed: ${error instanceof Error ? error.name : 'unknown'}`)
  process.exit(1)
}

mkdirSync(dirname(outFile.path), { recursive: true })
writeFileSync(outFile.path, text)
console.log(
  `Wrote ${outFile.path}: ${counts.messages} messages, ${counts.own} notes, ${counts.unattached} email-only notes.`
)
