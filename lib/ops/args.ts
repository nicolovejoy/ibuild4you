// The value of a named flag for the prod read scripts, from an argv array.
// An absent flag is ok with no value. A flag with no value after it, or whose
// next argument starts with `--` (the next flag), is an error.
export function flagValue(
  argv: string[],
  name: string
): { ok: true; value: string | undefined } | { ok: false; message: string } {
  const i = argv.indexOf(`--${name}`)
  if (i < 0) return { ok: true, value: undefined }
  const value = argv[i + 1]
  if (value === undefined || value.startsWith('--')) return { ok: false, message: `--${name} needs a value.` }
  return { ok: true, value }
}
