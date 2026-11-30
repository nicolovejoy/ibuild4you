import { describe, it, expect, vi, beforeEach } from 'vitest'

// The loader reads a project's member rows. getUserDisplayName reads the users
// collection; it is stubbed so the test needs no Firestore for names.
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getUserDisplayName: vi.fn(async (_db: unknown, _uid: string, email: string) => email.split('@')[0]),
}))

// Garm's alias lookup: the test says which addresses are aliases of which.
const ALIASES: Record<string, string> = {}
const mockResolve = vi.fn(async (email: string) => ALIASES[email.trim().toLowerCase()] ?? email.trim().toLowerCase())
vi.mock('@/lib/garm', () => ({
  resolveCanonicalEmail: (email: string) => mockResolve(email),
}))

import {
  addressesIn,
  ALIAS_LOOKUP_MAX,
  emailAddressesOf,
  loadSenderMembers,
  withAliasRows,
} from '../members'
import { memberForAddress, type SenderMember } from '../sender'
import type { ProjectEmail } from '@/lib/types'

function fakeDb(rows: Record<string, unknown>[]) {
  return {
    collection: () => ({
      where: () => ({ get: async () => ({ docs: rows.map((r) => ({ data: () => r })) }) }),
    }),
  } as unknown as import('firebase-admin/firestore').Firestore
}

const PROJECT = { id: 'p1', requester_email: '', requester_name: null }

describe('loadSenderMembers', () => {
  it('email-in loader passes also_signs_in_as through', async () => {
    const members = await loadSenderMembers(
      fakeDb([{ email: 'bill@aol.com', also_signs_in_as: 'bill@gmail.com', role: 'maker', user_id: 'u1' }]),
      PROJECT
    )
    expect(members).toHaveLength(1)
    expect(members[0].also_signs_in_as).toBe('bill@gmail.com')
    // and the sender check finds the row by it, with the name from the row
    expect(memberForAddress('bill@gmail.com', members)).toEqual({ role: 'maker', name: 'bill' })
  })

  it('leaves it out when the row has none', async () => {
    const members = await loadSenderMembers(
      fakeDb([{ email: 'bill@aol.com', role: 'maker', user_id: 'u1' }]),
      PROJECT
    )
    expect(members[0].also_signs_in_as).toBeUndefined()
  })
})

const PAT: SenderMember = { email: 'pat@example.com', role: 'maker', display_name: 'Pat' }

describe('withAliasRows', () => {
  beforeEach(() => {
    mockResolve.mockClear()
    for (const k of Object.keys(ALIASES)) delete ALIASES[k]
  })

  it('adds a copy of an active member row under an alias address', async () => {
    ALIASES['pat.alt@example.org'] = 'pat@example.com'
    const result = await withAliasRows([PAT], ['pat.alt@example.org'])
    expect(result).toHaveLength(2)
    expect(result[1]).toEqual({
      email: 'pat.alt@example.org',
      role: 'maker',
      display_name: 'Pat',
      removed_at: undefined,
    })
    expect(memberForAddress('pat.alt@example.org', result)).toEqual({ role: 'maker', name: 'Pat' })
  })

  it('finds the member by the canonical address being their second sign-in address', async () => {
    ALIASES['pat.alt@example.org'] = 'pat.home@example.net'
    const row = { ...PAT, also_signs_in_as: 'pat.home@example.net' }
    const result = await withAliasRows([row], ['pat.alt@example.org'])
    expect(result[1].email).toBe('pat.alt@example.org')
    expect(result[1].also_signs_in_as).toBeUndefined()
  })

  it('adds nothing for an address Garm does not know as an alias', async () => {
    const result = await withAliasRows([PAT], ['stranger@example.net'])
    expect(result).toEqual([PAT])
    expect(mockResolve).toHaveBeenCalledOnce()
  })

  it('does not ask Garm about an address a row already holds, removed or not', async () => {
    const members: SenderMember[] = [
      { ...PAT, also_signs_in_as: 'pat.home@example.net' },
      { email: 'gone@example.com', role: 'maker', removed_at: '2026-11-01T00:00:00Z' },
    ]
    const result = await withAliasRows(members, [
      'PAT@example.com',
      'pat.home@example.net',
      'gone@example.com',
    ])
    expect(mockResolve).not.toHaveBeenCalled()
    expect(result).toEqual(members)
  })

  it('adds nothing for an alias of a removed member', async () => {
    ALIASES['gone.alt@example.org'] = 'gone@example.com'
    const members: SenderMember[] = [
      { email: 'gone@example.com', role: 'maker', removed_at: '2026-11-01T00:00:00Z' },
    ]
    const result = await withAliasRows(members, ['gone.alt@example.org'])
    expect(result).toEqual(members)
    expect(memberForAddress('gone.alt@example.org', result)).toBeNull()
  })

  it('asks Garm about at most ALIAS_LOOKUP_MAX addresses, in the order given', async () => {
    const addresses = Array.from({ length: 8 }, (_, i) => `x${i}@example.net`)
    await withAliasRows([PAT], addresses)
    expect(ALIAS_LOOKUP_MAX).toBe(5)
    expect(mockResolve).toHaveBeenCalledTimes(5)
    expect(mockResolve.mock.calls.map((c) => c[0])).toEqual(addresses.slice(0, 5))
  })

  it('asks once for duplicates and letter-case variants, and skips invalid ones', async () => {
    await withAliasRows([PAT], ['Alt@Example.org', 'alt@example.org', ' ALT@example.ORG ', '', 'not-an-address'])
    expect(mockResolve).toHaveBeenCalledOnce()
    expect(mockResolve).toHaveBeenCalledWith('alt@example.org')
  })

  it('does not change the array it is given', async () => {
    ALIASES['pat.alt@example.org'] = 'pat@example.com'
    const members = [PAT]
    const copy = structuredClone(members)
    await withAliasRows(members, ['pat.alt@example.org'])
    expect(members).toEqual(copy)
    expect(members).toHaveLength(1)
  })
})

describe('addressesIn', () => {
  it('finds addresses in angle brackets, mailto forms and bare text, once each, in order', () => {
    const text = [
      'On Mon, Pat Q <Pat.Alt@Example.org> wrote:',
      'From: Lee [mailto:lee@example.net]',
      'write to sam@example.com or <pat.alt@example.org>.',
    ].join('\n')
    expect(addressesIn(text)).toEqual(['pat.alt@example.org', 'lee@example.net', 'sam@example.com'])
  })

  it('returns nothing for a text without addresses, and copes with one very long word', () => {
    expect(addressesIn('no addresses here')).toEqual([])
    expect(addressesIn('a'.repeat(50_000))).toEqual([])
  })
})

describe('emailAddressesOf', () => {
  it('collects the addresses in the text of the emails, de-duplicated', () => {
    const emails = [
      { text: 'Quote: <a@example.org>' },
      { text: 'again a@example.org and b@example.org' },
    ] as ProjectEmail[]
    expect(emailAddressesOf(emails)).toEqual(['a@example.org', 'b@example.org'])
  })
})
