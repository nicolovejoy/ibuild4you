// The login page sends the visitor to `redirectTo` after sign-in, so only a
// same-site path is allowed here: an off-site value would make the sign-in
// page an open redirect.
const MAX_REDIRECT_LENGTH = 2048

export function safeRedirectPath(raw: string | null | undefined, fallback = '/dashboard'): string {
  if (!raw) return fallback
  if (raw.length > MAX_REDIRECT_LENGTH) return fallback
  if (raw[0] !== '/') return fallback
  // "//host" and "/\host" are read by browsers as another site.
  if (raw[1] === '/' || raw[1] === '\\') return fallback
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return fallback
  }
  return raw
}

// The sign-in page address that returns to `returnTo` (a path and query).
export function loginHref(returnTo: string): string {
  return `/auth/login?redirectTo=${encodeURIComponent(returnTo)}`
}
