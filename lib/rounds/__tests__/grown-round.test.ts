import { describe, expect, it } from 'vitest'
import { briefSizeChars } from '@/lib/agent/brief-size'
import { prepSizeMode } from '@/lib/agent/next-convo-prompt'
import { topicKey } from '@/lib/api/brief-merge'
import { riskText } from '@/lib/brief/risks'
import { growBrief, grownRoundInput } from './fixtures/grown-round'
import { realRoundLiveBrief } from './fixtures/real-round'

describe('growBrief', () => {
  it('grows past the target and not far past it', () => {
    const size = briefSizeChars(growBrief(realRoundLiveBrief, 22_638))
    expect(size).toBeGreaterThan(22_638)
    expect(size).toBeLessThanOrEqual(22_638 + 1_500)
  })

  it('keeps every base entry, the lock included, and does not change the base', () => {
    const before = structuredClone(realRoundLiveBrief)
    const grown = growBrief(realRoundLiveBrief, 22_638)
    expect(realRoundLiveBrief).toEqual(before)
    expect(grown.features.slice(0, 2)).toEqual(before.features)
    expect(grown.decisions!.slice(0, 2)).toEqual(before.decisions)
    expect(grown.open_risks!.slice(0, 3)).toEqual(before.open_risks)
    expect(grown.shipped![0]).toEqual(before.shipped![0])
    expect(grown.queued!.slice(0, 2)).toEqual(before.queued)
    expect(grown.decisions![0].locked).toBe(true)
  })

  it('is the same every time', () => {
    expect(growBrief(realRoundLiveBrief, 22_638)).toEqual(growBrief(realRoundLiveBrief, 22_638))
  })

  it('gives every decision its own topic and every batch its own ISO date', () => {
    const grown = growBrief(realRoundLiveBrief, 22_638)
    const topics = grown.decisions!.map(topicKey)
    expect(new Set(topics).size).toBe(topics.length)
    const dates = grown.shipped!.map((batch) => batch.date)
    for (const date of dates) expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(new Set(dates).size).toBe(dates.length)
  })

  it('leaves a base already past the target as it is', () => {
    expect(growBrief(realRoundLiveBrief, 100)).toEqual(realRoundLiveBrief)
  })
})

describe('grownRoundInput', () => {
  it('is over budget by default', () => {
    expect(prepSizeMode(grownRoundInput().brief)).toBe('over_budget')
  })

  it('stamps exactly the notes it carries, and settles a risk the brief holds', () => {
    const input = grownRoundInput()
    expect(input.stamp.note_ids).toEqual(input.notes.map((note) => note.id))
    const resolved = input.notes[0].risks_resolved[0]
    const resolvedText = typeof resolved === 'string' ? resolved : resolved.text
    expect(input.brief.open_risks!.map(riskText)).toContain(resolvedText)
  })
})
