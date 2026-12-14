import { describe, expect, it } from 'vitest'
import { flagValue, unknownFlag } from '@/lib/ops/args'

describe('flagValue', () => {
  it('answers the value after the flag, or undefined when the flag is absent', () => {
    expect(flagValue(['--slug', 'a', '--limit', '3'], 'limit')).toEqual({ ok: true, value: '3' })
    expect(flagValue(['--slug', 'a'], 'limit')).toEqual({ ok: true, value: undefined })
  })
  it('refuses a flag with no value', () => {
    expect(flagValue(['--limit'], 'limit')).toEqual({
      ok: false,
      message: '--limit needs a value.',
    })
  })
  it('refuses a value that is the next flag', () => {
    expect(flagValue(['--slug', '--limit', '3'], 'slug')).toEqual({
      ok: false,
      message: '--slug needs a value.',
    })
  })
})

describe('unknownFlag', () => {
  const known = ['runs', 'table', 'out', 'dry-run']

  it('answers null when every flag is known; values and a bare -- are not flags', () => {
    expect(unknownFlag(['--', '--runs', '3', '--table', 'off', '--dry-run'], known)).toBeNull()
    expect(unknownFlag([], known)).toBeNull()
  })

  it('refuses a flag it does not know, a mistyped one included', () => {
    expect(unknownFlag(['--table', 'off', '--runs', '9', '--bogus'], known)).toBe(
      'Unknown argument: --bogus.'
    )
    expect(unknownFlag(['--dry-runn'], known)).toBe('Unknown argument: --dry-runn.')
  })

  it('refuses the --flag=value form, known flag or not', () => {
    expect(unknownFlag(['--table=off', '--runs=9', '--bogus'], known)).toBe(
      'Write --table=off as --table off.'
    )
    expect(unknownFlag(['--nope=1'], known)).toBe('Write --nope=1 as --nope 1.')
  })
})
