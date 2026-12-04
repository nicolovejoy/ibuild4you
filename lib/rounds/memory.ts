// The curator's memory: three plain-text files per brief at
// projects/{id}/curator_memory/{name}, each rewritten whole and versioned.
// The old text moves to curator_memory/{name}/versions/{version}, as brief
// versions do.
import type { Firestore } from 'firebase-admin/firestore'
import {
  MEMORY_FILE_CAP,
  MEMORY_NAMES,
  MEMORY_TOTAL_CAP,
  type MemoryName,
  type MemoryRefusal,
  type MemoryUpdate,
} from './types'

function memoryDocs(db: Firestore, projectId: string) {
  return db.collection('projects').doc(projectId).collection('curator_memory')
}

// A file that does not exist yet reads as empty text (a brief before seeding).
export async function readCuratorMemory(
  db: Firestore,
  projectId: string
): Promise<Record<MemoryName, string>> {
  const snaps = await Promise.all(
    MEMORY_NAMES.map((name) => memoryDocs(db, projectId).doc(name).get())
  )
  const memory = { about: '', voice: '', promises: '' }
  MEMORY_NAMES.forEach((name, i) => {
    const text = snaps[i].exists ? snaps[i].data()?.text : ''
    memory[name] = typeof text === 'string' ? text : ''
  })
  return memory
}

// Writes the whole new text of one file and returns its new version (the first
// write is 1). The current text, if there is one, is archived first under its
// own version number.
export async function writeCuratorMemory(
  db: Firestore,
  projectId: string,
  file: MemoryName,
  text: string,
  by: 'curator' | 'seed' | 'builder',
  now: string
): Promise<number> {
  const ref = memoryDocs(db, projectId).doc(file)
  // One transaction, so two writes to a file cannot both read the same version.
  return db.runTransaction(async (tx) => {
    const current = await tx.get(ref)
    const currentData = current.exists ? current.data() : undefined
    const oldVersion = typeof currentData?.version === 'number' ? currentData.version : 0

    if (currentData) {
      tx.set(ref.collection('versions').doc(String(oldVersion)), currentData)
    }
    const version = oldVersion + 1
    tx.set(ref, { text, updated_at: now, updated_by: by, version })
    return version
  })
}

// Pure. Sorts the model's `memory_updates` into accepted and refused. An update
// with an unknown file name or a non-text body is refused `unknown_file`; one
// over the per-file cap, `over_file_cap`. Then the total of the three files
// with the accepted updates in place may not pass the total cap: an update that
// would push it over is refused `over_total_cap`, in order, so an earlier
// update that shrinks a file makes room for a later one. A later update to the
// same file replaces an earlier one.
export function checkMemoryUpdates(
  current: Record<MemoryName, string>,
  raw: unknown
): { accepted: MemoryUpdate[]; refused: MemoryRefusal[] } {
  const refused: MemoryRefusal[] = []
  if (!Array.isArray(raw)) return { accepted: [], refused }

  const texts = { ...current }
  const accepted = new Map<MemoryName, string>()

  for (const entry of raw) {
    const file = entry?.file
    const text = entry?.text
    if (
      typeof file !== 'string' ||
      !(MEMORY_NAMES as readonly string[]).includes(file) ||
      typeof text !== 'string'
    ) {
      refused.push({ file: typeof file === 'string' ? file : '', reason: 'unknown_file' })
      continue
    }
    const name = file as MemoryName
    if (text.length > MEMORY_FILE_CAP) {
      refused.push({ file: name, reason: 'over_file_cap' })
      continue
    }
    const total = MEMORY_NAMES.reduce((sum, n) => sum + (n === name ? text : texts[n]).length, 0)
    if (total > MEMORY_TOTAL_CAP) {
      refused.push({ file: name, reason: 'over_total_cap' })
      continue
    }
    texts[name] = text
    accepted.set(name, text)
  }

  return { accepted: [...accepted].map(([file, text]) => ({ file, text })), refused }
}
