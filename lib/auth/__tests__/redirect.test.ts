import { describe, it, expect } from 'vitest'
import { safeRedirectPath, loginHref } from '../redirect'

describe('safeRedirectPath', () => {
  it('keeps a same-site path with its query', () => {
    expect(safeRedirectPath('/admin/apps/x?id=1&make=issue')).toBe('/admin/apps/x?id=1&make=issue')
    expect(safeRedirectPath('/dashboard')).toBe('/dashboard')
  })

  it('falls back when there is no value', () => {
    expect(safeRedirectPath(null)).toBe('/dashboard')
    expect(safeRedirectPath(undefined)).toBe('/dashboard')
    expect(safeRedirectPath('')).toBe('/dashboard')
    expect(safeRedirectPath(null, '/home')).toBe('/home')
  })

  it.each([
    ['an absolute URL', 'https://evil.example/x'],
    ['a protocol-relative URL', '//evil.example/x'],
    ['a backslash host', '/\\evil.example'],
    ['a javascript URL', 'javascript:alert(1)'],
    ['no leading slash', 'admin/apps/x'],
    ['a control character', '/a\nb'],
    ['a DEL character', '/a\u007fb'],
    ['a tab before a second slash', '/\t/evil.example'],
    ['a path over 2048 characters', '/' + 'a'.repeat(2048)],
  ])('rejects %s', (_label, raw) => {
    expect(safeRedirectPath(raw)).toBe('/dashboard')
  })

  it('accepts a path of exactly 2048 characters', () => {
    const raw = '/' + 'a'.repeat(2047)
    expect(safeRedirectPath(raw)).toBe(raw)
  })
})

describe('loginHref', () => {
  it('encodes the return path into redirectTo', () => {
    expect(loginHref('/admin/apps/x?id=1&make=issue')).toBe(
      '/auth/login?redirectTo=%2Fadmin%2Fapps%2Fx%3Fid%3D1%26make%3Dissue'
    )
  })

  it('round-trips through safeRedirectPath', () => {
    const href = loginHref('/admin/apps/x?id=1&make=issue')
    const back = new URLSearchParams(href.split('?')[1]).get('redirectTo')
    expect(safeRedirectPath(back)).toBe('/admin/apps/x?id=1&make=issue')
  })
})
