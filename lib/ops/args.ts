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

// The first argument a script does not take, as a usage message, or null when
// every one is fine. Only arguments starting with `--` are looked at (values
// such as `3` or `off`, and a bare `--`, pass). The `--flag=value` form is
// refused outright: flagValue reads only `--flag value`, so `--table=off`
// would otherwise be silently ignored.
export function unknownFlag(argv: string[], known: string[]): string | null {
  for (const arg of argv) {
    if (!arg.startsWith('--') || arg === '--') continue
    const eq = arg.indexOf('=')
    if (eq >= 0) return `Write ${arg} as ${arg.slice(0, eq)} ${arg.slice(eq + 1)}.`
    if (!known.includes(arg.slice(2))) return `Unknown argument: ${arg}.`
  }
  return null
}
