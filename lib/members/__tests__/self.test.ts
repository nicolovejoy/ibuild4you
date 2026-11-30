import { describe, it, expect } from 'vitest'
import { isSelfRow } from '../self'

describe('isSelfRow', () => {
  it('matches case-insensitively', () => {
    expect(isSelfRow('Nico@Me.com', 'nico@me.com')).toBe(true)
  })
  it('is false for someone else', () => {
    expect(isSelfRow('danny@example.com', 'nico@me.com')).toBe(false)
  })
  it('is false when either side is missing or empty', () => {
    expect(isSelfRow(undefined, 'nico@me.com')).toBe(false)
    expect(isSelfRow('nico@me.com', null)).toBe(false)
    expect(isSelfRow('', '')).toBe(false)
  })
  it("is true for the row's alias", () => {
    expect(isSelfRow('bill@aol.com', 'Bill@Gmail.com', 'bill@gmail.com')).toBe(true)
  })
  it('is false when the alias is another person, missing or null', () => {
    expect(isSelfRow('bill@aol.com', 'nico@me.com', 'bill@gmail.com')).toBe(false)
    expect(isSelfRow('bill@aol.com', 'bill@gmail.com')).toBe(false)
    expect(isSelfRow('bill@aol.com', 'bill@gmail.com', null)).toBe(false)
  })
  it('is false when the actor is empty, even with an empty alias', () => {
    expect(isSelfRow('bill@aol.com', '', '')).toBe(false)
  })
})
