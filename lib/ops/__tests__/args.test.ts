import { describe, expect, it } from 'vitest'
import { flagValue } from '@/lib/ops/args'

describe('flagValue', () => {
  it('answers the value after the flag, or undefined when the flag is absent', () => {
    expect(flagValue(['--slug', 'a', '--limit', '3'], 'limit')).toEqual({ ok: true, value: '3' })
    expect(flagValue(['--slug', 'a'], 'limit')).toEqual({ ok: true, value: undefined })
  })
  it('refuses a flag with no value', () => {
    expect(flagValue(['--limit'], 'limit')).toEqual({ ok: false, message: '--limit needs a value.' })
  })
  it('refuses a value that is the next flag', () => {
    expect(flagValue(['--slug', '--limit', '3'], 'slug')).toEqual({ ok: false, message: '--slug needs a value.' })
  })
})
