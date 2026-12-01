// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import React from 'react'

// An app Garm no longer lists (byside, 2026-11-29) is hidden, not an error:
// the panel says so in a plain note and offers no add form (#311).

const state: { error: unknown } = { error: null }
vi.mock('@/lib/query/hooks', async () => {
  const actual = await vi.importActual<typeof import('@/lib/query/hooks')>('@/lib/query/hooks')
  return {
    HttpError: actual.HttpError,
    useAppAdmins: () => ({ data: undefined, isLoading: false, error: state.error }),
    useGrantAppAdmin: () => ({ mutateAsync: vi.fn(), isPending: false }),
    useRevokeAppAdmin: () => ({ mutateAsync: vi.fn(), isPending: false }),
  }
})
vi.mock('@/lib/firebase/api-fetch', () => ({ apiFetch: vi.fn() }))

import { ManageAdmins } from '../ManageAdmins'
import { HttpError } from '@/lib/query/hooks'
import { copy } from '@/lib/copy'

afterEach(() => {
  cleanup()
  state.error = null
})

describe('ManageAdmins', () => {
  it('shows a plain note and no form for an app Garm no longer lists', () => {
    state.error = new HttpError('app_hidden', 404)
    render(<ManageAdmins slug="byside" />)
    expect(screen.getByText(copy.adminApps.appHidden)).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: copy.adminApps.addAdmin })).toBeNull()
  })

  it('still shows the red error for other failures', () => {
    state.error = new HttpError('Garm is unavailable', 502)
    render(<ManageAdmins slug="app" />)
    expect(screen.getByRole('alert').textContent).toBe(copy.adminApps.errorGarmDown)
  })
})
