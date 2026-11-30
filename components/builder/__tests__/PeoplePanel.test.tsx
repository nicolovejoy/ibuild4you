// @vitest-environment jsdom
// The People panel's "Also signs in as" control (#306): the alias line, the
// add link and input, the merge confirm, a server refusal shown in place.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { copy } from '@/lib/copy'
import type { Project } from '@/lib/types'

const t = copy.settings.people

const row = (extra: Record<string, unknown>) => ({
  role: 'maker',
  brief_role: 'originator',
  removed_at: null,
  also_signs_in_as: null,
  ...extra,
})

let members: Record<string, unknown>[]
let currentUser: { system_roles: string[] }
let viewerEmail: string
// What the PATCH answers: a status and a body.
let patchAnswer: { status: number; body: unknown }
const calls: { url: string; method: string; body: Record<string, unknown> | null }[] = []
const apiFetch = vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
  calls.push({
    url,
    method: init?.method || 'GET',
    body: init?.body ? JSON.parse(init.body) : null,
  })
  const path = url.split('?')[0]
  if (path === '/api/users/me') return new Response(JSON.stringify(currentUser), { status: 200 })
  if (init?.method === 'PATCH') {
    return new Response(JSON.stringify(patchAnswer.body), { status: patchAnswer.status })
  }
  if (path.endsWith('/members')) return new Response(JSON.stringify({ members }), { status: 200 })
  return new Response(JSON.stringify({}), { status: 200 })
})
vi.mock('@/lib/firebase/api-fetch', () => ({
  apiFetch: (...a: [string, { method?: string; body?: string }?]) => apiFetch(...a),
}))
vi.mock('@/lib/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { uid: 'u1', email: viewerEmail },
    loading: false,
    signOut: vi.fn(),
  }),
}))

import { PeoplePanel } from '../PeoplePanel'

const project = { id: 'p1', slug: 'cafe', title: 'Cafe', viewer_role: 'owner' } as Project

function renderPanel() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <PeoplePanel project={project} onInvite={vi.fn()} />
    </QueryClientProvider>
  )
}

// The list item of the member with this name, once the list has loaded.
async function rowOf(name: string) {
  const nameEl = await screen.findByText(name, { selector: 'p' })
  return within(nameEl.closest('li') as HTMLElement)
}

const patches = () => calls.filter((c) => c.method === 'PATCH')

beforeEach(() => {
  calls.length = 0
  apiFetch.mockClear()
  currentUser = { system_roles: [] }
  viewerEmail = 'builder@example.com'
  patchAnswer = {
    status: 200,
    body: { ok: true, also_signs_in_as: 'bill@gmail.com', merged_member_id: null },
  }
  members = [
    row({ id: 'm1', email: 'builder@example.com', display_name: 'Nico', role: 'owner' }),
    row({ id: 'm2', email: 'bill@aol.com', display_name: 'Bill' }),
    row({
      id: 'm3',
      email: 'maya@example.com',
      display_name: 'Maya',
      also_signs_in_as: 'maya@work.com',
    }),
    row({ id: 'm4', email: 'bill@gmail.com', display_name: 'Bill Gmail' }),
    row({
      id: 'm5',
      email: 'gone@example.com',
      display_name: 'Gone',
      removed_at: '2026-11-01T00:00:00.000Z',
    }),
  ]
})
afterEach(cleanup)

describe('People panel: also signs in as', () => {
  it('shows the alias line', async () => {
    renderPanel()
    const maya = await rowOf('Maya')
    expect(maya.getByText(t.alsoSignsInAs, { exact: false })).toBeTruthy()
    expect(maya.getByText('maya@work.com', { exact: false })).toBeTruthy()
    expect(maya.getByRole('button', { name: t.removeSignInAddress })).toBeTruthy()
    // A row with no second address offers the add link instead.
    const bill = await rowOf('Bill')
    expect(bill.getByRole('button', { name: t.addSignInAddress })).toBeTruthy()
    expect(bill.queryByText(t.alsoSignsInAs, { exact: false })).toBeNull()
  })

  it('Save calls the mutation with the address', async () => {
    members = members.filter((m) => m.id !== 'm4')
    renderPanel()
    const bill = await rowOf('Bill')
    fireEvent.click(bill.getByRole('button', { name: t.addSignInAddress }))
    fireEvent.change(bill.getByLabelText(t.signInAddressLabel), {
      target: { value: '  Bill@Gmail.com ' },
    })
    fireEvent.click(bill.getByRole('button', { name: t.saveSignInAddress }))
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0].url).toBe('/api/projects/p1/members/m2')
    expect(patches()[0].body).toEqual({ also_signs_in_as: 'bill@gmail.com' })
    // The input closes after a save.
    await waitFor(() => expect(bill.queryByLabelText(t.signInAddressLabel)).toBeNull())
  })

  it('Remove clears the address with null', async () => {
    patchAnswer = { status: 200, body: { ok: true, also_signs_in_as: null, merged_member_id: null } }
    renderPanel()
    const maya = await rowOf('Maya')
    fireEvent.click(maya.getByRole('button', { name: t.removeSignInAddress }))
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0].url).toBe('/api/projects/p1/members/m3')
    expect(patches()[0].body).toEqual({ also_signs_in_as: null })
  })

  it("typing another member's address asks to confirm the merge first", async () => {
    renderPanel()
    const bill = await rowOf('Bill')
    fireEvent.click(bill.getByRole('button', { name: t.addSignInAddress }))
    fireEvent.change(bill.getByLabelText(t.signInAddressLabel), {
      target: { value: 'Bill@gmail.com' },
    })
    fireEvent.click(bill.getByRole('button', { name: t.saveSignInAddress }))

    // The confirm is up and nothing has been sent yet.
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(t.mergeConfirm('bill@gmail.com', 'Bill'))).toBeTruthy()
    expect(patches()).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: t.saveSignInAddress }))
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0].body).toEqual({ also_signs_in_as: 'bill@gmail.com' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('cancelling the merge confirm sends nothing and keeps the input open', async () => {
    renderPanel()
    const bill = await rowOf('Bill')
    fireEvent.click(bill.getByRole('button', { name: t.addSignInAddress }))
    fireEvent.change(bill.getByLabelText(t.signInAddressLabel), {
      target: { value: 'bill@gmail.com' },
    })
    fireEvent.click(bill.getByRole('button', { name: t.saveSignInAddress }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: t.cancelSignInAddress }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(patches()).toHaveLength(0)
    expect((bill.getByLabelText(t.signInAddressLabel) as HTMLInputElement).value).toBe(
      'bill@gmail.com'
    )
  })

  it('a removed row does not trigger the merge confirm', async () => {
    renderPanel()
    const bill = await rowOf('Bill')
    fireEvent.click(bill.getByRole('button', { name: t.addSignInAddress }))
    fireEvent.change(bill.getByLabelText(t.signInAddressLabel), {
      target: { value: 'gone@example.com' },
    })
    fireEvent.click(bill.getByRole('button', { name: t.saveSignInAddress }))
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it("shows the server's refusal under the input and keeps the typed address", async () => {
    const message =
      'bill@gmail.com already has its own row on this brief with a different access level. Remove that row first, then add the address.'
    patchAnswer = { status: 400, body: { error: message } }
    members = members.map((m) => (m.id === 'm4' ? { ...m, role: 'builder' } : m))
    renderPanel()
    const bill = await rowOf('Bill')
    fireEvent.click(bill.getByRole('button', { name: t.addSignInAddress }))
    fireEvent.change(bill.getByLabelText(t.signInAddressLabel), {
      target: { value: 'bill@gmail.com' },
    })
    fireEvent.click(bill.getByRole('button', { name: t.saveSignInAddress }))
    // The same address matches an active row, so the merge confirm comes first.
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: t.saveSignInAddress }))
    expect(await bill.findByText(message)).toBeTruthy()
    expect((bill.getByLabelText(t.signInAddressLabel) as HTMLInputElement).value).toBe(
      'bill@gmail.com'
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it("no Add link on the viewer's own row unless admin", async () => {
    renderPanel()
    const own = await rowOf('Nico')
    expect(own.queryByRole('button', { name: t.addSignInAddress })).toBeNull()
    cleanup()

    currentUser = { system_roles: ['admin'] }
    renderPanel()
    const ownAsAdmin = await rowOf('Nico')
    await waitFor(() =>
      expect(ownAsAdmin.getByRole('button', { name: t.addSignInAddress })).toBeTruthy()
    )
  })

  it('a viewer signed in with their second address sees their row as their own', async () => {
    viewerEmail = 'maya@work.com'
    renderPanel()
    const maya = await rowOf('Maya')
    expect(maya.getByText(copy.builderChat.you)).toBeTruthy()
    // No tier select and no remove-from-brief button on their own row.
    expect(maya.queryByLabelText('Access tier')).toBeNull()
    expect(maya.queryByLabelText('Remove from brief')).toBeNull()
    // And, not being an admin, no control to edit the address.
    expect(maya.queryByRole('button', { name: t.removeSignInAddress })).toBeNull()
    expect(maya.queryByRole('button', { name: t.addSignInAddress })).toBeNull()
  })

  // F4: the open input belongs to its row. Remove on another row, refused,
  // shows the refusal on that row and leaves the open input where it was.
  it("Remove on another row keeps the open input and its draft on its own row", async () => {
    const message = 'Could not clear the address.'
    patchAnswer = { status: 400, body: { error: message } }
    renderPanel()
    const bill = await rowOf('Bill')
    fireEvent.click(bill.getByRole('button', { name: t.addSignInAddress }))
    fireEvent.change(bill.getByLabelText(t.signInAddressLabel), {
      target: { value: 'bill@yahoo.com' },
    })
    const maya = await rowOf('Maya')
    fireEvent.click(maya.getByRole('button', { name: t.removeSignInAddress }))
    await waitFor(() => expect(patches()).toHaveLength(1))
    expect(patches()[0].url).toBe('/api/projects/p1/members/m3')
    // The refusal shows on Maya's row, not under Bill's input.
    expect(await maya.findByText(message)).toBeTruthy()
    expect(bill.queryByText(message)).toBeNull()
    // Bill's input is still open with his draft; Maya's row has no input.
    expect((bill.getByLabelText(t.signInAddressLabel) as HTMLInputElement).value).toBe(
      'bill@yahoo.com'
    )
    expect(maya.queryByLabelText(t.signInAddressLabel)).toBeNull()
    expect(screen.getAllByLabelText(t.signInAddressLabel)).toHaveLength(1)
  })

  it('Remove on another row, accepted, leaves the open input alone', async () => {
    patchAnswer = { status: 200, body: { ok: true, also_signs_in_as: null, merged_member_id: null } }
    renderPanel()
    const bill = await rowOf('Bill')
    fireEvent.click(bill.getByRole('button', { name: t.addSignInAddress }))
    fireEvent.change(bill.getByLabelText(t.signInAddressLabel), {
      target: { value: 'bill@yahoo.com' },
    })
    const maya = await rowOf('Maya')
    fireEvent.click(maya.getByRole('button', { name: t.removeSignInAddress }))
    await waitFor(() => expect(patches()).toHaveLength(1))
    await waitFor(() => expect(maya.queryByRole('button', { name: t.removeSignInAddress })).toBeTruthy())
    expect((bill.getByLabelText(t.signInAddressLabel) as HTMLInputElement).value).toBe(
      'bill@yahoo.com'
    )
  })

  // F7: a long address is truncated on its own; the Remove button stays outside
  // the truncating element so it can always be clicked.
  it('the Remove button is not inside the truncated address', async () => {
    renderPanel()
    const maya = await rowOf('Maya')
    const button = maya.getByRole('button', { name: t.removeSignInAddress })
    let el: HTMLElement | null = button.parentElement
    while (el && el.tagName !== 'LI') {
      expect(el.className).not.toMatch(/\btruncate\b/)
      el = el.parentElement
    }
    // The address itself is still truncated.
    const address = maya.getByText('maya@work.com', { exact: false })
    expect(address.className).toMatch(/\btruncate\b/)
  })

  it('removed rows have no control', async () => {
    renderPanel()
    const gone = await screen.findByText('Gone')
    const li = gone.closest('li') as HTMLElement
    expect(within(li).queryByRole('button', { name: t.addSignInAddress })).toBeNull()
  })
})
