import { describe, it, expect, vi, beforeEach } from 'vitest'

// The loader reads a project's member rows. getUserDisplayName reads the users
// collection; it is stubbed so the test needs no Firestore for names.
vi.mock('@/lib/api/firebase-server-helpers', () => ({
  getUserDisplayName: vi.fn(async (_db: unknown, _uid: string, email: string) => email.split('@')[0]),
}))

// Garm's alias lookup: the test says which addresses are aliases of which.
const ALIASES: Record<string, string> = {}
const mockResolve = vi.fn(async (email: string) => ALIASES[email.trim().toLowerCase()] ?? email.trim().toLowerCase())
// The check-endpoint resolver writes a denial row for every miss, so email-in
// must never call it: the mock fails loudly and a test asserts it stays unused.
const mockCheckResolve = vi.fn(async (email: string) => email)
vi.mock('@/lib/garm', () => ({
  resolveAliasQuietly: (email: string) => mockResolve(email),
  resolveCanonicalEmail: (email: string) => mockCheckResolve(email),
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
import { FEEDBACK_INBOX_HOST } from '@/lib/feedback/inbound'
import { readProjectEmails } from '../reading'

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
    mockCheckResolve.mockClear()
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

  it('uses the quiet lookup and never the check-endpoint resolver', async () => {
    await withAliasRows([PAT], ['stranger@example.net'])
    expect(mockResolve).toHaveBeenCalledOnce()
    expect(mockCheckResolve).not.toHaveBeenCalled()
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
  it('finds addresses in angle groups and mailto forms, once each, in order of appearance', () => {
    const text = [
      'On Mon, Pat Q <Pat.Alt@Example.org> wrote:',
      'From: Lee [mailto:lee@example.net]',
      'Cc: Sam <sam@example.com>, <pat.alt@example.org>',
    ].join('\n')
    expect(addressesIn(text)).toEqual(['pat.alt@example.org', 'lee@example.net', 'sam@example.com'])
  })

  it('leaves out a bare token, which can never prove who wrote a quote', () => {
    expect(addressesIn('write to sam@example.com or "pat@example.org" please')).toEqual([])
  })

  it('leaves out a group that is not one whole address, and the inbox address of the brief', () => {
    expect(addressesIn('<a@example.org, b@example.org> <"x@example.org"@evil.example>')).toEqual([])
    expect(addressesIn(`Cc: <capture-ab12@${FEEDBACK_INBOX_HOST}> <Real@Example.org>`)).toEqual([
      'real@example.org',
    ])
  })

  it('reads groups with no spaces around them', () => {
    expect(addressesIn('From:<long name><pat@example.org>Sent:')).toEqual(['pat@example.org'])
  })

  it('is quick on very long input', () => {
    const start = Date.now()
    expect(addressesIn('a'.repeat(50_000))).toEqual([])
    expect(addressesIn('<' + 'a'.repeat(50_000))).toEqual([])
    expect(addressesIn('[mailto:'.repeat(6_000))).toEqual([])
    expect(addressesIn('<' + 'a'.repeat(50_000) + '@' + 'b'.repeat(50_000) + '>')).toEqual([])
    expect(Date.now() - start).toBeLessThan(1000)
  })
})

describe('emailAddressesOf', () => {
  it('collects the addresses in the text of the emails, de-duplicated', () => {
    const emails = [
      { text: 'Quote: <a@example.org>' },
      { text: 'again <a@example.org> and [mailto:b@example.org]' },
    ] as ProjectEmail[]
    expect(emailAddressesOf(emails)).toEqual(['a@example.org', 'b@example.org'])
  })
})

describe('withAliasRows and the quote reading', () => {
  beforeEach(() => {
    mockResolve.mockClear()
    for (const k of Object.keys(ALIASES)) delete ALIASES[k]
  })

  const ALIAS = 'pat.alt@example.org'

  function emailQuoting(header: string): ProjectEmail {
    return {
      id: 'e1',
      project_id: 'p1',
      from_email: 'lee@example.net',
      from_name: 'Lee',
      from_role: 'builder',
      received_at: '2026-11-22T18:00:00.000Z',
      sent_at: null,
      subject: 'Start screen',
      message_id: '<m1@example.com>',
      text: ['Thanks.', '', header, '> I would like the start button to be green.'].join('\n'),
      truncated: false,
      attachments: [],
    }
  }

  it('credits a quote whose header has the alias in an angle group to the member', async () => {
    ALIASES[ALIAS] = 'pat@example.com'
    const email = emailQuoting(`On Nov 22, 2026, at 10:40 AM, Pat Q <${ALIAS}> wrote:`)
    const members = await withAliasRows([PAT], emailAddressesOf([email]))
    const [reading] = readProjectEmails([email], members)
    expect(reading.quotes[0]).toMatchObject({ author: 'member', label: 'Maker (Pat)' })
  })

  it('credits an owner row as a builder', async () => {
    ALIASES[ALIAS] = 'pat@example.com'
    const email = emailQuoting(`On Nov 22, 2026, at 10:40 AM, Pat Q <${ALIAS}> wrote:`)
    const members = await withAliasRows([{ ...PAT, role: 'owner' }], emailAddressesOf([email]))
    const [reading] = readProjectEmails([email], members)
    expect(reading.quotes[0]).toMatchObject({ author: 'member', label: 'Builder (Pat)' })
  })

  it('still reads the alias as an outsider when it is only a bare token in the header', async () => {
    ALIASES[ALIAS] = 'pat@example.com'
    const email = emailQuoting(`On Nov 22, 2026, at 10:40 AM, Pat Q ${ALIAS} wrote:`)
    const members = await withAliasRows([PAT], emailAddressesOf([email]))
    expect(mockResolve).not.toHaveBeenCalledWith(ALIAS)
    const [reading] = readProjectEmails([email], members)
    expect(reading.quotes[0].author).toBe('outsider')
  })

  it('adds a row no one can match when the canonical row has an unknown role', async () => {
    ALIASES[ALIAS] = 'pat@example.com'
    const result = await withAliasRows([{ ...PAT, role: 'legacy' }], [ALIAS])
    expect(result).toHaveLength(2)
    expect(memberForAddress(ALIAS, result)).toBeNull()
  })
})
