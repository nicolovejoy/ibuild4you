// Where a prod read script writes. `out` is the --out value or undefined; the
// default is <cwd>/.superpowers/<defaultName>. Refused unless one directory of
// the resolved path is named exactly `.superpowers` (git-ignored), so a read
// script cannot drop prod data into a tracked place.
import path from 'node:path'

export function resolveOutFile(
  out: string | undefined,
  defaultName: string,
  cwd: string
): { ok: true; path: string } | { ok: false; message: string } {
  const resolved = path.resolve(cwd, out ?? path.join('.superpowers', defaultName))
  // The last segment is the file name, so only the directories are checked.
  const directories = path.dirname(resolved).split(path.sep)
  if (!directories.includes('.superpowers')) {
    return {
      ok: false,
      message: `--out must be inside a .superpowers directory (git-ignored): ${resolved}`,
    }
  }
  return { ok: true, path: resolved }
}
