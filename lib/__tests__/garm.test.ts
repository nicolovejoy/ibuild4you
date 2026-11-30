import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { garmCheck, resolveCanonicalEmail, resolveAliasQuietly, _resetGarmCache } from '../garm'

// =============================================================================
// Garm authorization client (Garm 1/4). Fail-closed gate over the /gnipahellir
// check endpoint. Contract: POST {email, project, min_role} → {allowed, role}.
// Gate on `allowed` only; `role` is display-only.
//
// fetch is mocked — no network, no real Garm. Covers: allowed / denied /
// cache-hit within TTL / fetch-failure → closed / timeout signal + no-store /
// strict allowed / unknown-role coercion / email normalization / fail-open opt-in.
// =============================================================================

// Minimal view of the fetch options we assert on (typed so .mock.calls[n][1]
// isn't an empty tuple).
type FetchOpts = {
  method: string
  headers: Record<string, string>
  body: string
  cache: string
  signal: AbortSignal
}

function mockFetchOnce(body: unknown, { ok = true, status = 200 } = {}) {
  return vi.fn(async (_url: string, _opts: FetchOpts) => ({
    ok,
    status,
    json: async () => body,
  }))
}

// Grab the (url, opts) of a mock fetch call, asserting it happened.
function callArgs(f: ReturnType<typeof mockFetchOnce>, i = 0): [string, FetchOpts] {
  const call = f.mock.calls[i]
  if (!call) throw new Error(`fetch was not called (index ${i})`)
  return call
}

const OLD_ENV = { ...process.env }

beforeEach(() => {
  _resetGarmCache()
  process.env.GARM_URL = 'https://garm.example.test'
  process.env.GARM_KEY = 'garm_testkey'
  vi.restoreAllMocks()
})

afterEach(() => {
  process.env = { ...OLD_ENV }
})

describe('garmCheck — decisions', () => {
  it('returns allowed:true with the role when Garm grants', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ allowed: true, role: 'owner' }))
    const r = await garmCheck('sam@example.com', 'ibuild4you', 'collaborator')
    expect(r).toEqual({ allowed: true, role: 'owner' })
  })

  it('returns allowed:false when Garm denies', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ allowed: false, role: null }))
    const r = await garmCheck('nobody@example.com', 'ibuild4you')
    expect(r).toEqual({ allowed: false, role: null })
  })

  it('sends the right request shape (project, min_role default viewer)', async () => {
    const f = mockFetchOnce({ allowed: true, role: 'viewer' })
    vi.stubGlobal('fetch', f)
    await garmCheck('sam@example.com', 'ibuild4you')
    const [url, opts] = callArgs(f)
    expect(url).toBe('https://garm.example.test/gnipahellir')
    expect(opts.method).toBe('POST')
    expect(opts.headers.authorization).toBe('Bearer garm_testkey')
    expect(JSON.parse(opts.body)).toEqual({
      email: 'sam@example.com',
      project: 'ibuild4you',
      min_role: 'viewer',
    })
  })
})

describe('garmCheck — hardening', () => {
  it('passes an abort signal (timeout) and cache:no-store on the fetch', async () => {
    const f = mockFetchOnce({ allowed: true, role: 'viewer' })
    vi.stubGlobal('fetch', f)
    await garmCheck('sam@example.com', 'ibuild4you')
    const [, opts] = callArgs(f)
    expect(opts.signal).toBeInstanceOf(AbortSignal)
    expect(opts.cache).toBe('no-store')
  })

  it('fails closed when fetch rejects (e.g. network down / timeout)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down') }))
    const r = await garmCheck('sam@example.com', 'ibuild4you')
    expect(r).toEqual({ allowed: false, role: null })
  })

  it('fails closed on a non-2xx status', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ error: 'bad key' }, { ok: false, status: 401 }))
    const r = await garmCheck('sam@example.com', 'ibuild4you')
    expect(r).toEqual({ allowed: false, role: null })
  })

  it('opts.failOpen returns allowed:true on failure (low-stakes surfaces only)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down') }))
    const r = await garmCheck('sam@example.com', 'ibuild4you', 'viewer', { failOpen: true })
    expect(r).toEqual({ allowed: true, role: null })
  })

  it('denies-by-default when allowed is not literally true (garbage response)', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ allowed: 'yes', role: 'owner' }))
    const r = await garmCheck('sam@example.com', 'ibuild4you')
    expect(r.allowed).toBe(false)
  })

  it('coerces an unknown role to null (keeps allowed as sent)', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ allowed: true, role: 'superadmin' }))
    const r = await garmCheck('sam@example.com', 'ibuild4you')
    expect(r).toEqual({ allowed: true, role: null })
  })

  it('fails closed (no fetch) when GARM_URL/GARM_KEY are unset', async () => {
    delete process.env.GARM_URL
    delete process.env.GARM_KEY
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    const r = await garmCheck('sam@example.com', 'ibuild4you')
    expect(r).toEqual({ allowed: false, role: null })
    expect(f).not.toHaveBeenCalled()
  })
})

// Garm records nothing for a 401, so a revoked or mis-scoped key looks like an
// idle app from Garm's side. Sign-in fails closed, so a silent 401 locks every
// non-admin out. These logs are the only place that failure can surface.
describe('garmCheck — failure logging', () => {
  it('logs a 401 at error with a key-misconfiguration hint, not at warn', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', mockFetchOnce({ error: 'bad key' }, { ok: false, status: 401 }))
    await garmCheck('sam@example.com', 'ibuild4you')
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toMatch(/GARM key revoked or misconfigured/)
    expect(String(err.mock.calls[0][0])).toMatch(/401/)
    expect(warn).not.toHaveBeenCalled()
  })

  it('never logs the email it was checking', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', mockFetchOnce({}, { ok: false, status: 401 }))
    await garmCheck('sam@example.com', 'ibuild4you')
    expect(JSON.stringify(err.mock.calls)).not.toContain('sam@example.com')
  })

  it('logs an unset GARM_URL/GARM_KEY at error (it denies every sign-in)', async () => {
    delete process.env.GARM_KEY
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn())
    await garmCheck('sam@example.com', 'ibuild4you')
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toMatch(/GARM_URL\/GARM_KEY not set/)
    expect(warn).not.toHaveBeenCalled()
  })

  it('logs any other non-2xx at error too, without the key hint', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', mockFetchOnce({}, { ok: false, status: 500 }))
    await garmCheck('sam@example.com', 'ibuild4you')
    expect(err).toHaveBeenCalledTimes(1)
    expect(String(err.mock.calls[0][0])).toMatch(/500/)
    expect(String(err.mock.calls[0][0])).not.toMatch(/revoked or misconfigured/)
  })

  it('keeps a network failure or timeout at warn (transient)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down') }))
    await garmCheck('sam@example.com', 'ibuild4you')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(err).not.toHaveBeenCalled()
  })
})

describe('garmCheck — caching', () => {
  it('serves a cache hit within the TTL without a second fetch', async () => {
    const f = mockFetchOnce({ allowed: true, role: 'owner' })
    vi.stubGlobal('fetch', f)
    const a = await garmCheck('sam@example.com', 'ibuild4you', 'collaborator')
    const b = await garmCheck('sam@example.com', 'ibuild4you', 'collaborator')
    expect(a).toEqual(b)
    expect(f).toHaveBeenCalledOnce()
  })

  it('caches per (email, project, minRole) — a different min_role re-fetches', async () => {
    const f = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ allowed: true, role: 'owner' }) }))
    vi.stubGlobal('fetch', f)
    await garmCheck('sam@example.com', 'ibuild4you', 'viewer')
    await garmCheck('sam@example.com', 'ibuild4you', 'owner')
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('does not cache a failure (a transient error must not stick)', async () => {
    const f = vi
      .fn()
      .mockRejectedValueOnce(new Error('blip'))
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ allowed: true, role: 'owner' }) })
    vi.stubGlobal('fetch', f)
    const first = await garmCheck('sam@example.com', 'ibuild4you')
    const second = await garmCheck('sam@example.com', 'ibuild4you')
    expect(first).toEqual({ allowed: false, role: null })
    expect(second).toEqual({ allowed: true, role: 'owner' })
    expect(f).toHaveBeenCalledTimes(2)
  })

  // Closes the one known gap flagged in CLAUDE.md's backlog: cache-hit within
  // TTL was covered, but nothing proved the cache actually re-fetches once the
  // 60s TTL has elapsed — a revocation must not linger past that window.
  it('re-fetches after the 60s TTL has elapsed (a revocation must not linger)', async () => {
    vi.useFakeTimers()
    try {
      const f = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ allowed: true, role: 'owner' }) })
        .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ allowed: false, role: null }) })
      vi.stubGlobal('fetch', f)

      const first = await garmCheck('sam@example.com', 'ibuild4you')
      expect(first).toEqual({ allowed: true, role: 'owner' })
      expect(f).toHaveBeenCalledTimes(1)

      // Still within TTL — served from cache, no second fetch.
      const withinTtl = await garmCheck('sam@example.com', 'ibuild4you')
      expect(withinTtl).toEqual(first)
      expect(f).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(61_000)

      const afterTtl = await garmCheck('sam@example.com', 'ibuild4you')
      expect(afterTtl).toEqual({ allowed: false, role: null })
      expect(f).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('garmCheck — canonical_email (aliasing, #169)', () => {
  it('surfaces a canonical_email from the response, normalized', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchOnce({ allowed: true, role: 'viewer', canonical_email: '  Canon@Example.COM ' })
    )
    const r = await garmCheck('alias@example.com', 'ibuild4you')
    expect(r.allowed).toBe(true)
    expect(r.canonicalEmail).toBe('canon@example.com')
  })

  it('omits canonicalEmail entirely when the response has no canonical_email', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ allowed: true, role: 'viewer' }))
    const r = await garmCheck('sam@example.com', 'ibuild4you')
    // Omitted, not null/undefined-valued — keeps pre-aliasing toEqual assertions valid.
    expect('canonicalEmail' in r).toBe(false)
  })

  it('ignores an off-shape canonical_email (non-string or not an email)', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ allowed: true, role: 'viewer', canonical_email: 42 }))
    const a = await garmCheck('a@example.com', 'ibuild4you')
    expect('canonicalEmail' in a).toBe(false)

    vi.stubGlobal('fetch', mockFetchOnce({ allowed: true, role: 'viewer', canonical_email: 'not-an-email' }))
    const b = await garmCheck('b@example.com', 'ibuild4you')
    expect('canonicalEmail' in b).toBe(false)

    vi.stubGlobal('fetch', mockFetchOnce({ allowed: true, role: 'viewer', canonical_email: '' }))
    const c = await garmCheck('c@example.com', 'ibuild4you')
    expect('canonicalEmail' in c).toBe(false)
  })
})

describe('resolveCanonicalEmail (#169)', () => {
  it('returns the canonical email when Garm reports the input is an alias', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchOnce({ allowed: true, role: 'viewer', canonical_email: 'canon@example.com' })
    )
    await expect(resolveCanonicalEmail('alias@example.com')).resolves.toBe('canon@example.com')
  })

  it('returns the normalized input when Garm sends no canonical_email', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ allowed: true, role: 'viewer' }))
    await expect(resolveCanonicalEmail(' Sam@Example.COM ')).resolves.toBe('sam@example.com')
  })

  it('returns the normalized input when the check fails (resolution is fail-open)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('garm down') }))
    await expect(resolveCanonicalEmail('sam@example.com')).resolves.toBe('sam@example.com')
  })

  it('returns "" for an empty/missing email without calling Garm (#161 edge)', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    await expect(resolveCanonicalEmail('')).resolves.toBe('')
    await expect(resolveCanonicalEmail('   ')).resolves.toBe('')
    expect(f).not.toHaveBeenCalled()
  })

  it('is a no-op (no fetch, no warn) when GARM_URL/GARM_KEY are unset', async () => {
    delete process.env.GARM_URL
    delete process.env.GARM_KEY
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    await expect(resolveCanonicalEmail('sam@example.com')).resolves.toBe('sam@example.com')
    expect(f).not.toHaveBeenCalled()
  })

  it('shares the check cache — a resolve then a check for the same email fetches once', async () => {
    const f = mockFetchOnce({ allowed: true, role: 'viewer', canonical_email: 'canon@example.com' })
    vi.stubGlobal('fetch', f)
    await resolveCanonicalEmail('alias@example.com')
    const r = await garmCheck('alias@example.com', 'ibuild4you', 'viewer')
    expect(r.canonicalEmail).toBe('canon@example.com')
    expect(f).toHaveBeenCalledOnce()
  })
})

describe('resolveAliasQuietly', () => {
  it('returns the canonical email when Garm reports the input is an alias', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchOnce({ grants: [{ project: 'ibuild4you', role: 'viewer' }], canonical_email: 'Pat@Example.com' })
    )
    await expect(resolveAliasQuietly('pat.alt@example.org')).resolves.toBe('pat@example.com')
  })

  it('returns the normalized input when the address holds no alias', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ grants: [] }))
    await expect(resolveAliasQuietly('pat.alt@example.org')).resolves.toBe('pat.alt@example.org')
  })

  it('ignores a canonical_email that is not an address', async () => {
    vi.stubGlobal('fetch', mockFetchOnce({ grants: [], canonical_email: 'nonsense' }))
    await expect(resolveAliasQuietly('pat.alt@example.org')).resolves.toBe('pat.alt@example.org')
  })

  it('GETs /gnipahellir/grants with the Bearer key and no body, and never the check endpoint', async () => {
    const f = mockFetchOnce({ grants: [] })
    vi.stubGlobal('fetch', f)
    await resolveAliasQuietly('pat.alt@example.org')
    const [url, opts] = callArgs(f)
    expect(url).toBe('https://garm.example.test/gnipahellir/grants?email=pat.alt%40example.org')
    expect(opts.method ?? 'GET').toBe('GET')
    expect(opts.body).toBeUndefined()
    expect(opts.headers.authorization).toBe('Bearer garm_testkey')
    expect(opts.cache).toBe('no-store')
    expect(opts.signal).toBeInstanceOf(AbortSignal)
  })

  it('sends a + in the address as %2B', async () => {
    const f = mockFetchOnce({ grants: [] })
    vi.stubGlobal('fetch', f)
    await resolveAliasQuietly('pat+tag@example.org')
    expect(callArgs(f)[0]).toContain('email=pat%2Btag%40example.org')
  })

  it('normalizes the input (case and spaces) for the request and the result', async () => {
    const f = mockFetchOnce({ grants: [] })
    vi.stubGlobal('fetch', f)
    await expect(resolveAliasQuietly('  Pat.Alt@Example.ORG ')).resolves.toBe('pat.alt@example.org')
    expect(callArgs(f)[0]).toContain('email=pat.alt%40example.org')
  })

  it('returns "" for an empty email without calling Garm', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    await expect(resolveAliasQuietly('   ')).resolves.toBe('')
    expect(f).not.toHaveBeenCalled()
  })

  it('makes no request when GARM_URL or GARM_KEY is unset', async () => {
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    delete process.env.GARM_KEY
    await expect(resolveAliasQuietly('Pat@example.com')).resolves.toBe('pat@example.com')
    process.env.GARM_KEY = 'garm_testkey'
    delete process.env.GARM_URL
    await expect(resolveAliasQuietly('pat@example.com')).resolves.toBe('pat@example.com')
    expect(f).not.toHaveBeenCalled()
  })

  it('returns the input and does not cache a 500', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = mockFetchOnce({ grants: [], canonical_email: 'pat@example.com' }, { ok: false, status: 500 })
    vi.stubGlobal('fetch', f)
    await expect(resolveAliasQuietly('pat.alt@example.org')).resolves.toBe('pat.alt@example.org')
    await resolveAliasQuietly('pat.alt@example.org')
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('returns the input and does not cache a thrown fetch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = vi.fn(async () => {
      throw new Error('garm down')
    })
    vi.stubGlobal('fetch', f)
    await expect(resolveAliasQuietly('pat.alt@example.org')).resolves.toBe('pat.alt@example.org')
    await resolveAliasQuietly('pat.alt@example.org')
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('returns the input and does not cache a non-JSON body', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token <')
      },
    }))
    vi.stubGlobal('fetch', f)
    await expect(resolveAliasQuietly('pat.alt@example.org')).resolves.toBe('pat.alt@example.org')
    await resolveAliasQuietly('pat.alt@example.org')
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('caches a 200 answer, alias or not, so a second call does not fetch', async () => {
    const f = mockFetchOnce({ grants: [], canonical_email: 'pat@example.com' })
    vi.stubGlobal('fetch', f)
    await expect(resolveAliasQuietly('pat.alt@example.org')).resolves.toBe('pat@example.com')
    await expect(resolveAliasQuietly(' PAT.ALT@example.org')).resolves.toBe('pat@example.com')
    expect(f).toHaveBeenCalledOnce()

    const g = mockFetchOnce({ grants: [] })
    vi.stubGlobal('fetch', g)
    await resolveAliasQuietly('stranger@example.net')
    await resolveAliasQuietly('stranger@example.net')
    expect(g).toHaveBeenCalledOnce()
  })

  it('does not share a cache with garmCheck, and _resetGarmCache clears it', async () => {
    const f = mockFetchOnce({ grants: [] })
    vi.stubGlobal('fetch', f)
    await resolveAliasQuietly('pat.alt@example.org')
    _resetGarmCache()
    await resolveAliasQuietly('pat.alt@example.org')
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('never logs the address on a failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', mockFetchOnce({}, { ok: false, status: 503 }))
    await resolveAliasQuietly('pat.alt@example.org')
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('boom') }))
    _resetGarmCache()
    await resolveAliasQuietly('pat.alt@example.org')
    const logged = JSON.stringify([...warn.mock.calls, ...err.mock.calls])
    expect(logged).not.toContain('pat.alt')
  })
})

describe('garmCheck — email normalization', () => {
  it('normalizes the email in the request body', async () => {
    const f = mockFetchOnce({ allowed: true, role: 'viewer' })
    vi.stubGlobal('fetch', f)
    await garmCheck('  Sam@Example.COM ', 'ibuild4you')
    expect(JSON.parse(callArgs(f)[1].body).email).toBe('sam@example.com')
  })

  it('treats case/whitespace variants as the same cache key', async () => {
    const f = mockFetchOnce({ allowed: true, role: 'owner' })
    vi.stubGlobal('fetch', f)
    await garmCheck('sam@example.com', 'ibuild4you')
    await garmCheck('  SAM@EXAMPLE.com', 'ibuild4you')
    expect(f).toHaveBeenCalledOnce()
  })
})
