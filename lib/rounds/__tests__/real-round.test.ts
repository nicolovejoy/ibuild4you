// A whole real round (redacted, see fixtures/real-round.ts) through the checks
// a curator answer gets. The other tests here use small made-up answers; this
// one holds a round of real size and shape, so a change that breaks what a real
// round needs (a drop of a long text, risks with owners, a welcome in
// paragraphs) fails here.
import { describe, it, expect } from 'vitest'
import { applyBriefPatch, normalizeBriefPatch } from '@/lib/brief/patch'
import type { BriefPatch } from '@/lib/types'
import { SUBMIT_ROUND_TOOL } from '../curator'
import { validateSubmission } from '../validate'
import {
  realRoundExpected,
  realRoundInput,
  realRoundLiveBrief,
  realRoundStamp,
} from './fixtures/real-round'

const memory = { about: '', voice: '', promises: '' }

function run(input: Record<string, unknown> = realRoundInput) {
  return validateSubmission({
    input,
    stamp: realRoundStamp,
    liveBrief: realRoundLiveBrief,
    liveVersion: realRoundStamp.brief_version,
    currentMode: 'converge',
    memory,
  })
}

type Schema = {
  type?: string
  properties?: Record<string, Schema>
  items?: Schema
  required?: string[]
}

// Every key of `value` that the schema does not offer, as dotted paths.
function keysNotInSchema(value: unknown, schema: Schema, path = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => keysNotInSchema(item, schema.items ?? {}, `${path}[]`))
  }
  if (!value || typeof value !== 'object' || !schema.properties) return []
  const out: string[] = []
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const at = path ? `${path}.${key}` : key
    const childSchema = schema.properties[key]
    if (!childSchema) out.push(at)
    else out.push(...keysNotInSchema(child, childSchema, at))
  }
  return out
}

describe('a real round, redacted', () => {
  it('fits the submit_round tool: no key the tool does not offer, none it requires missing', () => {
    const schema = SUBMIT_ROUND_TOOL.input_schema as Schema
    expect(keysNotInSchema(realRoundInput, schema)).toEqual([])
    for (const key of schema.required ?? []) expect(realRoundInput).toHaveProperty(key)
  })

  it('passes validation with every drop matched and no lock touched', () => {
    const r = run()
    expect(r).toMatchObject({ ok: true })
    if (!r.ok) return
    expect(r.locksTouched).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.memory).toEqual({ accepted: [], refused: [] })
    expect(r.curatorNotes.summary_for_builder).toBe(realRoundInput.summary_for_builder)
    expect(r.curatorNotes.concerns).toEqual([])
    expect(r.previewLines[0].id).toBe('changes')
  })

  it('builds the payload a by-hand paste of this round had', () => {
    const r = run()
    if (!r.ok) throw new Error(r.message)
    const obj = JSON.parse(r.payload)
    expect(Object.keys(obj)).toEqual([
      '_payload_type',
      '_prep_stamp',
      'brief_patch',
      'welcome_message',
      'session_mode',
      'builder_directives',
    ])
    expect(obj._prep_stamp).toEqual(realRoundStamp)
    expect(obj.brief_patch).toEqual(realRoundInput.brief_patch)
    expect(obj.welcome_message).toBe(realRoundInput.welcome_message)
    expect(obj.builder_directives).toHaveLength(8)
  })

  it('says what the round changes', () => {
    const r = run()
    if (!r.ok) throw new Error(r.message)
    expect(r.askedFor).toEqual({
      new_decisions: [],
      revised_decisions: [],
      decisions_dropped: [],
      new_queued: ['Rope Coils Lv. 4'],
      queued_dropped: [realRoundExpected.oldQueued],
      new_features: [realRoundExpected.newFeature],
      features_dropped: [realRoundExpected.oldFeature],
      new_risks: realRoundExpected.newRisks.map((risk) => risk.text),
      risks_reassigned: [],
      risks_dropped: realRoundExpected.oldRisks,
      risks_settled: [],
      note_risks_missing: [],
      shipped_added: realRoundExpected.shippedItems.map((item) => `2026-12-04: ${item}`),
      shipped_removed: [],
      fields_replaced: [],
    })
  })

  it('leaves the rest of the brief as it was', () => {
    const patch = normalizeBriefPatch(realRoundInput.brief_patch) as BriefPatch
    const applied = applyBriefPatch(realRoundLiveBrief, patch)
    expect(applied.summary).toMatchObject({
      features_added: 1,
      features_dropped: 1,
      risks_added: 5,
      risks_dropped: 2,
      queued_added: 1,
      queued_dropped: 1,
      shipped_added: 3,
      decisions_added: 0,
      decisions_revised: 0,
      decisions_dropped: 0,
      fields_replaced: [],
    })
    const next = applied.content
    expect(next.decisions).toEqual(realRoundLiveBrief.decisions)
    expect(next.features).toEqual([realRoundLiveBrief.features[0], realRoundExpected.newFeature])
    // The unowned risk stays first; the new ones follow with their owners.
    expect(next.open_risks).toEqual([
      'Videos for the How to tie pages are not recorded yet.',
      ...realRoundExpected.newRisks,
    ])
    expect(next.queued).toEqual(['A printable badge sheet', 'Rope Coils Lv. 4'])
    expect(next.shipped).toEqual([
      { date: '2026-12-01', items: ['Rope Coils Lv. 1 (admins)'] },
      { date: '2026-12-04', items: realRoundExpected.shippedItems },
    ])
  })

  it('refuses the round when one dropped text is not in the brief', () => {
    const patch = realRoundInput.brief_patch as { drop: Record<string, string[]> }
    const input = {
      ...realRoundInput,
      brief_patch: { ...patch, drop: { ...patch.drop, queued: ['Rope Coils Lv. 2, 3 and 4'] } },
    }
    const r = run(input)
    expect(r).toMatchObject({
      ok: false,
      code: 'drop_unmatched',
      unmatched: { queued: ['Rope Coils Lv. 2, 3 and 4'] },
    })
  })
})
