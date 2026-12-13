import { describe, expect, it } from 'vitest'
import { resolveOutFile } from '@/lib/ops/out-file'

describe('resolveOutFile', () => {
  it('defaults to .superpowers under the working directory', () => {
    expect(resolveOutFile(undefined, 'a.txt', '/repo')).toEqual({
      ok: true,
      path: '/repo/.superpowers/a.txt',
    })
  })
  it('takes an absolute or relative path inside a .superpowers directory', () => {
    expect(resolveOutFile('/repo/.superpowers/x/b.txt', 'a.txt', '/else')).toEqual({
      ok: true,
      path: '/repo/.superpowers/x/b.txt',
    })
    expect(resolveOutFile('.superpowers/b.txt', 'a.txt', '/repo')).toEqual({
      ok: true,
      path: '/repo/.superpowers/b.txt',
    })
  })
  it('refuses a path outside .superpowers', () => {
    for (const out of [
      '/repo/out.txt',
      '/repo/.superpowers-old/b.txt',
      '.superpowers/../b.txt',
      '/repo/.superpowers',
    ]) {
      const answer = resolveOutFile(out, 'a.txt', '/repo')
      expect(answer.ok).toBe(false)
    }
  })
})
