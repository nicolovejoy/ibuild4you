import { describe, it, expect } from 'vitest'
import { validateSubmission } from '../validate'
import { parseNextConvoPayload } from '@/lib/api/import-payload'
import { BRIEF_CHAR_BUDGET, briefSizeChars } from '@/lib/agent/brief-size'
import type { BriefContent, BriefNote } from '@/lib/types'
import { overBudgetBrief, rewrittenBrief } from './fixtures/over-budget'

const liveBrief: BriefContent = {
  problem: 'Kids learn shapes',
  target_users: 'Grade 1',
  features: ['Drag shapes'],
  constraints: '',
  additional_context: '',
  decisions: [
    { topic: 'Colours', decision: 'Primary only', locked: true },
    { topic: 'Levels', decision: 'Three levels' },
  ],
  open_risks: ['Will the tablets cope?'],
  queued: ['Add sound effects'],
}

const stamp = { brief_version: 4, note_ids: ['n1'], report_ids: [] as string[] }
const memory = { about: '', voice: '', promises: '' }

function run(input: Record<string, unknown>, currentMode: 'discover' | 'converge' | undefined = 'discover') {
  return validateSubmission({ input, stamp, liveBrief, liveVersion: 4, currentMode, memory })
}

const welcome = 'Hi Danny, here is round two.'
const newDecision = { topic: 'Sounds', decision: 'Soft pop on a match' }

describe('validateSubmission', () => {
  it('accepts a valid answer and builds the payload a paste would take', () => {
    const r = run({
      brief_patch: { decisions: [newDecision] },
      welcome_message: welcome,
      memory_updates: [],
      summary_for_builder: 'Added sounds.',
      concerns: ['x'],
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const obj = JSON.parse(r.payload)
    expect(Object.keys(obj)[0]).toBe('_payload_type')
    expect(obj._payload_type).toBe('next-convo')
    expect(obj._prep_stamp).toEqual(stamp)
    expect(obj).not.toHaveProperty('memory_updates')
    expect(obj).not.toHaveProperty('summary_for_builder')
    expect(obj).not.toHaveProperty('concerns')
    expect(obj.welcome_message).toBe(welcome)
    expect(r.previewLines[0].id).toBe('changes')
    expect(r.curatorNotes).toEqual({ summary_for_builder: 'Added sounds.', concerns: ['x'] })
    expect(r.locksTouched).toEqual([])
  })

  it('a valid answer carries what the patch changes', () => {
    const r = run({ brief_patch: { decisions: [newDecision] }, welcome_message: welcome })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.askedFor.new_decisions).toEqual(['Sounds: Soft pop on a match'])
  })

  it('removes a locked flag from a new decision', () => {
    const r = run({ brief_patch: { decisions: [{ ...newDecision, locked: true }] }, welcome_message: welcome })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(JSON.parse(r.payload).brief_patch.decisions[0]).toEqual(newDecision)
  })

  it('reports a patch on a locked decision in locksTouched', () => {
    const r = run({ brief_patch: { decisions: [{ topic: 'Colours', decision: 'Pastels' }] }, welcome_message: welcome })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.locksTouched).toContain('Colours')
  })

  it('refuses a drop that matches nothing and says which', () => {
    const r = run({ brief_patch: { drop: { queued: ['nothing like this'] } }, welcome_message: welcome })
    expect(r).toMatchObject({ ok: false, code: 'drop_unmatched', unmatched: { queued: ['nothing like this'] } })
    if (r.ok) return
    expect(Object.keys(r.unmatched ?? {})).toEqual(['queued'])
  })

  it('refuses a blank or missing welcome', () => {
    expect(run({ brief_patch: {}, welcome_message: '   ' })).toMatchObject({ ok: false, code: 'no_welcome' })
    expect(run({ brief_patch: {} })).toMatchObject({ ok: false, code: 'no_welcome' })
    expect(run({ brief_patch: {}, welcome_message: 5 })).toMatchObject({ ok: false, code: 'no_welcome' })
  })

  it('refuses a brief_patch that is not an object', () => {
    expect(run({ brief_patch: 'text', welcome_message: welcome })).toMatchObject({ ok: false, code: 'invalid_payload' })
  })

  it('accepts an empty patch with a welcome (an empty round)', () => {
    expect(run({ brief_patch: {}, welcome_message: welcome }).ok).toBe(true)
  })

  it('warns when seed questions come in converge mode', () => {
    const r = run({ brief_patch: {}, welcome_message: welcome, seed_questions: ['q'], session_mode: 'converge' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.warnings).toHaveLength(1)
  })

  it('uses the current mode when the answer sets none', () => {
    const r = run({ brief_patch: {}, welcome_message: welcome, seed_questions: ['q'] }, 'converge')
    expect(r.ok && r.warnings).toHaveLength(1)
  })

  it('ignores fields that are not round config', () => {
    const r = run({ brief_patch: {}, welcome_message: welcome, identity: 'x' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(JSON.parse(r.payload)).not.toHaveProperty('identity')
  })

  it('copies the optional config fields that are present', () => {
    const r = run({
      brief_patch: {},
      welcome_message: welcome,
      session_mode: 'discover',
      seed_questions: ['q'],
      builder_directives: ['d'],
      context: 'c',
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const obj = JSON.parse(r.payload)
    expect(obj).toMatchObject({ session_mode: 'discover', seed_questions: ['q'], builder_directives: ['d'], context: 'c' })
  })

  it('sorts memory updates into accepted and refused', () => {
    const r = run({
      brief_patch: {},
      welcome_message: welcome,
      memory_updates: [
        { file: 'voice', text: 'short' },
        { file: 'x', text: 'y' },
      ],
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.memory.accepted).toEqual([{ file: 'voice', text: 'short' }])
    expect(r.memory.refused).toEqual([{ file: 'x', reason: 'unknown_file' }])
  })

  it('a dropped risk a folded note settles is settled; without the note it is dropped', () => {
    const input = { brief_patch: { drop: { open_risks: ['Will the tablets cope?'] } }, welcome_message: welcome }
    const settled = validateSubmission({
      input,
      stamp,
      liveBrief,
      liveVersion: 4,
      currentMode: 'discover',
      memory,
      settledRisks: ['Will the tablets cope?'],
    })
    expect(settled.ok).toBe(true)
    if (!settled.ok) return
    expect(settled.askedFor.risks_settled).toEqual(['Will the tablets cope?'])
    expect(settled.askedFor.risks_dropped).toEqual([])

    const dropped = run(input)
    expect(dropped.ok).toBe(true)
    if (!dropped.ok) return
    expect(dropped.askedFor.risks_dropped).toEqual(['Will the tablets cope?'])
    expect(dropped.askedFor.risks_settled).toEqual([])
  })

  it('does not change the live brief or the input', () => {
    const input = { brief_patch: { decisions: [{ ...newDecision, locked: true }] }, welcome_message: welcome }
    const before = JSON.stringify(input)
    run(input)
    expect(JSON.stringify(input)).toBe(before)
  })
})

describe('note risks the brief leaves out', () => {
  const n1 = { id: 'n1', risks_added: ['Who tunes the sounds?'], risks_resolved: [] } as unknown as BriefNote
  it('lists a folded note risk the patch leaves out', () => {
    const r = validateSubmission({
      input: { brief_patch: {}, welcome_message: welcome },
      stamp,
      liveBrief,
      liveVersion: 4,
      currentMode: 'discover',
      memory,
      notes: [n1],
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.askedFor.note_risks_missing).toEqual(['Who tunes the sounds?'])
  })
  it('lists nothing without the notes', () => {
    const r = run({ brief_patch: {}, welcome_message: welcome })
    if (!r.ok) throw new Error(r.message)
    expect(r.askedFor.note_risks_missing).toEqual([])
  })
})

describe('removed reasons (patch)', () => {
  it('matches the curator reasons to what the patch removes, and keeps them out of the payload', () => {
    const r = run({
      brief_patch: { drop: { open_risks: ['Will the tablets cope?'], queued: ['Add sound effects'] } },
      welcome_message: welcome,
      removed_items: [
        { text: 'will the tablets cope', reason: 'Settled by the speed test.' },
        { text: 'Not in the brief', reason: 'Ignored.' },
      ],
    })
    if (!r.ok) throw new Error(r.message)
    expect(r.removedReasons).toEqual([{ text: 'Will the tablets cope?', reason: 'Settled by the speed test.' }])
    expect(JSON.parse(r.payload)).not.toHaveProperty('removed_items')
    expect(r.payload).not.toContain('Settled by the speed test.')
  })
  it('lists no reasons when nothing is removed or the list is missing', () => {
    const r = run({ brief_patch: {}, welcome_message: welcome, removed_items: [{ text: 'Add sound effects', reason: 'x' }] })
    if (!r.ok) throw new Error(r.message)
    expect(r.removedReasons).toEqual([])
    const none = run({ brief_patch: {}, welcome_message: welcome })
    if (!none.ok) throw new Error(none.message)
    expect(none.removedReasons).toEqual([])
  })
})

// The answer to a rewrite: a whole brief, checked by a dry run of the paste.
function base(over: Partial<Parameters<typeof validateSubmission>[0]> = {}): Parameters<typeof validateSubmission>[0] {
  return {
    mode: 'rewrite',
    input: { brief: rewrittenBrief, welcome_message: 'Hi', summary_for_builder: 'S' },
    stamp,
    liveBrief: overBudgetBrief,
    liveVersion: 4,
    currentMode: 'discover',
    memory,
    ...over,
  }
}

describe('a rewrite', () => {
  it('a rewrite matches reasons to the risks it leaves out, and a settled risk gets none', () => {
    const input = {
      ...base().input,
      brief: { ...rewrittenBrief, open_risks: [] },
      removed_items: [{ text: 'Who records the sounds?', reason: 'Merged into the voice risk.' }],
    }
    const dropped = validateSubmission(base({ input }))
    if (!dropped.ok) throw new Error(dropped.message)
    expect(dropped.removedReasons).toEqual([{ text: 'Who records the sounds?', reason: 'Merged into the voice risk.' }])
    expect(JSON.parse(dropped.payload)).not.toHaveProperty('removed_items')
    const settled = validateSubmission(base({ input, settledRisks: ['Who records the sounds?'] }))
    if (!settled.ok) throw new Error(settled.message)
    expect(settled.removedReasons).toEqual([])
  })
  it('stores the brief the paste will save, lock included', () => {
    const r = validateSubmission(base())
    if (!r.ok) throw new Error(r.message)
    const payload = JSON.parse(r.payload)
    expect(payload.brief_patch).toBeUndefined()
    expect(payload._prep_stamp).toEqual(stamp)
    expect(payload.brief.decisions[0]).toEqual({ topic: 'Payment', decision: 'Stripe only', locked: true })
    const parsed = parseNextConvoPayload(r.payload)
    expect(parsed.ok && parsed.value.mode).toBe('multi')
  })
  it('summarizes sizes, counts and the lock it put back', () => {
    const r = validateSubmission(base())
    if (!r.ok) throw new Error(r.message)
    expect(r.rewrite?.size_before).toBe(briefSizeChars(overBudgetBrief))
    expect(r.rewrite?.size_after).toBe(briefSizeChars(JSON.parse(r.payload).brief))
    expect(r.rewrite?.size_after).toBeLessThanOrEqual(BRIEF_CHAR_BUDGET)
    expect(r.rewrite?.counts.decisions).toEqual({ before: 3, after: 2 })
    expect(r.rewrite?.locks_restored).toEqual(['Payment'])
    expect(r.locksTouched).toEqual(['Payment'])
    expect(r.askedFor.decisions_dropped).toEqual(['Sounds'])
  })
  it('a risk the rewrite leaves out is settled when a folded note settles it, dropped otherwise', () => {
    const input = { ...base().input, brief: { ...rewrittenBrief, open_risks: [] } }
    const settled = validateSubmission(base({ input, settledRisks: ['Who records the sounds?'] }))
    if (!settled.ok) throw new Error(settled.message)
    expect(settled.askedFor.risks_settled).toEqual(['Who records the sounds?'])
    expect(settled.askedFor.risks_dropped).toEqual([])

    const dropped = validateSubmission(base({ input, settledRisks: [] }))
    if (!dropped.ok) throw new Error(dropped.message)
    expect(dropped.askedFor.risks_dropped).toEqual(['Who records the sounds?'])
    expect(dropped.askedFor.risks_settled).toEqual([])
  })
  it('lists a folded note risk the whole brief leaves out', () => {
    const n1 = { id: 'n1', risks_added: ['Who tunes the sounds?'], risks_resolved: [] } as unknown as BriefNote
    const r = validateSubmission(base({ notes: [n1] }))
    if (!r.ok) throw new Error(r.message)
    expect(r.askedFor.note_risks_missing).toEqual(['Who tunes the sounds?'])
  })
  it('a lock the model reworded is restored and named', () => {
    const brief = { ...rewrittenBrief, decisions: [{ topic: 'Payment', decision: 'Any card', locked: true }] }
    const r = validateSubmission(base({ input: { ...base().input, brief } }))
    if (!r.ok) throw new Error(r.message)
    expect(JSON.parse(r.payload).brief.decisions[0].decision).toBe('Stripe only')
    expect(r.rewrite?.locks_restored).toEqual(['Payment'])
  })
  it('a lock copied as it is is not named', () => {
    const brief = { ...rewrittenBrief, decisions: [{ topic: 'Payment', decision: 'Stripe only', locked: true }] }
    const r = validateSubmission(base({ input: { ...base().input, brief } }))
    expect(r.ok && r.rewrite?.locks_restored).toEqual([])
  })
  it('removes a lock and provenance the model added', () => {
    const brief = {
      ...rewrittenBrief,
      decisions: [
        {
          topic: 'Levels',
          decision: 'Three levels',
          locked: true,
          decided_at: '2020-01-01T00:00:00.000Z',
          contested: { proposed: 'x', reason: 'y' },
        },
      ],
    }
    const r = validateSubmission(base({ input: { ...base().input, brief } }))
    if (!r.ok) throw new Error(r.message)
    const levels = JSON.parse(r.payload).brief.decisions.find((d: { topic: string }) => d.topic === 'Levels')
    expect(levels).toEqual({ topic: 'Levels', decision: 'Three levels' })
  })
  it('refuses a rewrite that is still over budget', () => {
    const r = validateSubmission(base({ input: { ...base().input, brief: overBudgetBrief } }))
    expect(r).toMatchObject({ ok: false, code: 'rewrite_over_budget' })
  })
  it('an over-budget refusal carries both sizes and the budget as numbers', () => {
    const r = validateSubmission(base({ input: { ...base().input, brief: overBudgetBrief } }))
    if (r.ok) throw new Error('expected a refusal')
    expect(r.sizes).toEqual({
      size_before: briefSizeChars(overBudgetBrief),
      size_after: expect.any(Number),
      budget: BRIEF_CHAR_BUDGET,
    })
    expect(r.sizes!.size_after).toBeGreaterThan(BRIEF_CHAR_BUDGET)
    // The sentence is unchanged and agrees with the number.
    expect(r.message).toContain(r.sizes!.size_after.toLocaleString('en-US'))
  })
  it('a refusal for another reason carries no sizes', () => {
    const r = validateSubmission(base({ input: { welcome_message: 'Hi', summary_for_builder: 'S' } }))
    expect(r.ok).toBe(false)
    expect('sizes' in r).toBe(false)
  })
  it('refuses an answer with no brief, an empty brief, or a brief_patch', () => {
    for (const input of [
      { welcome_message: 'Hi', summary_for_builder: 'S' },
      { brief: { problem: '', features: [] }, welcome_message: 'Hi', summary_for_builder: 'S' },
      { brief_patch: {}, welcome_message: 'Hi', summary_for_builder: 'S' },
    ]) {
      expect(validateSubmission(base({ input }))).toMatchObject({ ok: false, code: 'invalid_payload' })
    }
  })
  it('refuses a blank welcome', () => {
    expect(validateSubmission(base({ input: { ...base().input, welcome_message: ' ' } }))).toMatchObject({
      ok: false,
      code: 'no_welcome',
    })
  })
  it('patch mode ignores a brief the model sent', () => {
    const r = validateSubmission(
      base({
        mode: 'patch',
        input: { brief: rewrittenBrief, brief_patch: {}, welcome_message: 'Hi', summary_for_builder: 'S' },
      })
    )
    expect(r.ok && r.rewrite).toBeNull()
    expect(r.ok && JSON.parse(r.payload).brief).toBeUndefined()
  })
  it('does not change the live brief or the input', () => {
    const before = JSON.stringify([overBudgetBrief, rewrittenBrief])
    validateSubmission(base())
    expect(JSON.stringify([overBudgetBrief, rewrittenBrief])).toBe(before)
  })
})
