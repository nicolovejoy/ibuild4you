// The short top of a drafted round, shared by the approval email and the
// Review page. Pure and free of server-only imports: the page uses it.
export const REASON_MAX_WORDS = 15

// One line: every run of whitespace is one space, trimmed.
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

// The text as one line, cut to `max` words; a cut text ends in "…".
export function cutWords(text: string, max: number): string {
  const words = oneLine(text).split(' ').filter((w) => w !== '')
  if (words.length <= max) return words.join(' ')
  return `${words.slice(0, max).join(' ')}…`
}
