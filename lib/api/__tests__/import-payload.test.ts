import { describe, it, expect } from 'vitest'
import {
  parseNewProjectPayload,
  parseNextConvoPayload,
  NEXT_CONVO_IMPORT_FIELDS,
  nextConvoImportWarnings,
} from '../import-payload'
import { copy } from '@/lib/copy'

// =============================================================================
// IMPORT PAYLOAD PARSER TESTS
//
// Pure functions that parse pasted JSON for the two project payload shapes.
// Tests cover _payload_type checks (accept, reject mismatch, allow missing),
// field forwarding for next-convo's multi mode, and legacy brief-only paste.
// =============================================================================

describe('parseNewProjectPayload', () => {
  it('rejects invalid JSON', () => {
    const r = parseNewProjectPayload('not json')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/Invalid JSON/)
  })

  it('rejects non-object payloads', () => {
    const r = parseNewProjectPayload('[1,2,3]')
    expect(r.ok).toBe(false)
  })

  it('rejects payloads without a title', () => {
    const r = parseNewProjectPayload('{"requester_email":"x@y.com"}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/title/)
  })

  it('accepts payload with title', () => {
    const r = parseNewProjectPayload('{"title":"Test"}')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.title).toBe('Test')
  })

  it('accepts payload with _payload_type: new-project', () => {
    const r = parseNewProjectPayload('{"_payload_type":"new-project","title":"Test"}')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.title).toBe('Test')
      // Marker is stripped — should not be forwarded to the API
      expect(r.value._payload_type).toBeUndefined()
    }
  })

  it('rejects a next-convo payload pasted into the new-project flow', () => {
    const r = parseNewProjectPayload('{"_payload_type":"next-convo","brief":{}}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/Brief tab/)
  })

  it('strips markdown code fences', () => {
    const r = parseNewProjectPayload('```json\n{"title":"Test"}\n```')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.title).toBe('Test')
  })

  it('tolerates smart double quotes used as delimiters (#68)', () => {
    const r = parseNewProjectPayload('{“title”:“Sam App”}')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.title).toBe('Sam App')
  })

  it('preserves a curly apostrophe inside a value (no corruption)', () => {
    const r = parseNewProjectPayload('{"title":"Sam’s Cafe"}')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.title).toBe('Sam’s Cafe')
  })
})

describe('parseNextConvoPayload', () => {
  it('rejects invalid JSON', () => {
    const r = parseNextConvoPayload('not json')
    expect(r.ok).toBe(false)
  })

  it('accepts payload with _payload_type: next-convo', () => {
    const r = parseNextConvoPayload('{"_payload_type":"next-convo","brief":{"problem":"p"}}')
    expect(r.ok).toBe(true)
    if (r.ok && r.value.mode === 'multi') {
      expect(r.value.brief).toEqual({ problem: 'p' })
      // Marker is stripped — should not appear in projectUpdate
      expect(r.value.projectUpdate._payload_type).toBeUndefined()
    }
  })

  it('rejects a new-project payload pasted into the next-convo flow', () => {
    const r = parseNextConvoPayload('{"_payload_type":"new-project","title":"X"}')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/Import JSON/)
  })

  it('forwards all known fields into projectUpdate when brief is present', () => {
    const payload: Record<string, unknown> = { brief: { problem: 'p' } }
    for (const field of NEXT_CONVO_IMPORT_FIELDS) {
      payload[field] =
        field === 'seed_questions' || field === 'builder_directives' ? [] : `value-for-${field}`
    }
    const r = parseNextConvoPayload(JSON.stringify(payload))
    expect(r.ok).toBe(true)
    if (r.ok && r.value.mode === 'multi') {
      for (const field of NEXT_CONVO_IMPORT_FIELDS) {
        expect(r.value.projectUpdate[field]).toBeDefined()
      }
    }
  })

  it('treats session_opener as a legacy alias for welcome_message', () => {
    const r = parseNextConvoPayload('{"brief":{},"session_opener":"hi there"}')
    expect(r.ok).toBe(true)
    if (r.ok && r.value.mode === 'multi') {
      expect(r.value.projectUpdate.welcome_message).toBe('hi there')
    }
  })

  it('lets explicit welcome_message win over session_opener when both present', () => {
    const r = parseNextConvoPayload(
      '{"brief":{},"session_opener":"legacy","welcome_message":"explicit"}'
    )
    expect(r.ok).toBe(true)
    if (r.ok && r.value.mode === 'multi') {
      expect(r.value.projectUpdate.welcome_message).toBe('explicit')
    }
  })

  it('returns brief-only mode for legacy paste without a brief wrapper', () => {
    const r = parseNextConvoPayload('{"problem":"raw problem","features":["a"]}')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.mode).toBe('brief-only')
  })

  it('proceeds without _payload_type (backward compatible)', () => {
    const r = parseNextConvoPayload('{"brief":{"problem":"p"},"welcome_message":"hi"}')
    expect(r.ok).toBe(true)
    if (r.ok && r.value.mode === 'multi') {
      expect(r.value.projectUpdate.welcome_message).toBe('hi')
    }
  })

  // #229: the prep stamp is copied back by the comms agent and read by the paste guard.
  describe('_prep_stamp', () => {
    const stamp = { brief_version: 4, note_ids: ['abc123', 'def456'] }

    it('parseNextConvoPayload returns the stamp and strips _prep_stamp from the brief (multi mode)', () => {
      const r = parseNextConvoPayload(
        JSON.stringify({ _payload_type: 'next-convo', _prep_stamp: stamp, brief: { problem: 'p' }, welcome_message: 'hi' })
      )
      expect(r.ok).toBe(true)
      if (!r.ok || r.value.mode !== 'multi') throw new Error('expected multi')
      expect(r.value.stamp).toEqual(stamp)
      expect(r.value.projectUpdate).not.toHaveProperty('_prep_stamp')
      expect(r.value.brief).not.toHaveProperty('_prep_stamp')
    })

    it('parseNextConvoPayload returns the stamp and strips _prep_stamp from the brief (brief-only mode)', () => {
      const r = parseNextConvoPayload(JSON.stringify({ _prep_stamp: stamp, problem: 'raw problem' }))
      expect(r.ok).toBe(true)
      if (!r.ok || r.value.mode !== 'brief-only') throw new Error('expected brief-only')
      expect(r.value.stamp).toEqual(stamp)
      expect(r.value.brief).toEqual({ problem: 'raw problem' })
    })

    it('keeps report_ids on the stamp it returns', () => {
      const withReports = { brief_version: 4, note_ids: ['abc123'], report_ids: ['rep001', 'rep002'] }
      const r = parseNextConvoPayload(
        JSON.stringify({ _payload_type: 'next-convo', _prep_stamp: withReports, brief: { problem: 'p' }, welcome_message: 'hi' })
      )
      expect(r.ok).toBe(true)
      if (!r.ok || r.value.mode !== 'multi') throw new Error('expected multi')
      expect(r.value.stamp).toEqual(withReports)
    })

    it('returns stamp null when absent or malformed', () => {
      const absent = parseNextConvoPayload('{"brief":{"problem":"p"}}')
      expect(absent.ok).toBe(true)
      if (absent.ok) expect(absent.value.stamp).toBeNull()

      const malformed = parseNextConvoPayload(
        JSON.stringify({ _prep_stamp: { brief_version: 'x', note_ids: [] }, brief: { problem: 'p' } })
      )
      expect(malformed.ok).toBe(true)
      if (!malformed.ok || malformed.value.mode !== 'multi') throw new Error('expected multi')
      expect(malformed.value.stamp).toBeNull()

      // A malformed stamp on a legacy paste is still stripped from the brief.
      const legacy = parseNextConvoPayload(JSON.stringify({ _prep_stamp: 'nope', problem: 'p' }))
      expect(legacy.ok).toBe(true)
      if (legacy.ok && legacy.value.mode === 'brief-only') {
        expect(legacy.value.stamp).toBeNull()
        expect(legacy.value.brief).toEqual({ problem: 'p' })
      }
    })
  })
})

// A brief_patch payload (relay project 4): only what changed, sent in place of "brief".
describe('parseNextConvoPayload: brief_patch', () => {
  it('parses patch mode with the stamp and the same config fields as multi', () => {
    const r = parseNextConvoPayload(
      JSON.stringify({
        _payload_type: 'next-convo',
        _prep_stamp: { brief_version: 4, note_ids: ['n1'] },
        brief_patch: { problem: 'new problem', drop: { features: ['old'] } },
        session_opener: 'legacy hello',
        session_mode: 'converge',
        builder_directives: ['d'],
      })
    )
    if (!r.ok || r.value.mode !== 'patch') throw new Error('expected patch mode')
    expect(r.value.patch).toEqual({ problem: 'new problem', drop: { features: ['old'] } })
    expect(r.value.projectUpdate).toEqual({
      welcome_message: 'legacy hello',
      session_mode: 'converge',
      builder_directives: ['d'],
    })
    expect(r.value.stamp).toMatchObject({ brief_version: 4, note_ids: ['n1'] })
  })

  it('refuses a payload with both brief and brief_patch', () => {
    const r = parseNextConvoPayload('{"brief":{"problem":"p"},"brief_patch":{"problem":"q"}}')
    expect(r).toEqual({ ok: false, error: copy.brief.pasteBothBriefAndPatch })
    expect(copy.brief.pasteBothBriefAndPatch).toBe('A payload carries either "brief" or "brief_patch", not both.')
  })

  it('refuses a brief_patch that is a string, an array or null', () => {
    for (const bad of ['"x"', '[]', 'null', '3']) {
      const r = parseNextConvoPayload(`{"brief_patch":${bad}}`)
      expect(r).toEqual({ ok: false, error: copy.brief.pastePatchNotObject })
    }
    expect(copy.brief.pastePatchNotObject).toBe('"brief_patch" must be an object.')
  })

  it('accepts an empty brief_patch object as patch mode', () => {
    const r = parseNextConvoPayload('{"brief_patch":{}}')
    expect(r.ok && r.value.mode).toBe('patch')
  })

  it('reads a payload with no brief at all (config and stamp only) as an empty patch', () => {
    const r = parseNextConvoPayload(
      '{"_payload_type":"next-convo","_prep_stamp":{"brief_version":4,"note_ids":["n1"],"report_ids":[]},"welcome_message":"hi","session_mode":"converge"}',
    )
    if (!r.ok || r.value.mode !== 'patch') throw new Error('expected patch')
    expect(r.value.patch).toEqual({})
    expect(r.value.implicit).toBe(true)
    expect(r.value.projectUpdate).toEqual({ welcome_message: 'hi', session_mode: 'converge' })
    expect(r.value.stamp).toEqual({ brief_version: 4, note_ids: ['n1'], report_ids: [] })
  })

  it('the no-brief fallback needs a config field: {} and stray JSON stay brief-only', () => {
    for (const raw of ['{}', '{"title":"X"}', '{"_payload_type":"next-convo"}', '{"_prep_stamp":{"brief_version":4,"note_ids":[]}}']) {
      const r = parseNextConvoPayload(raw)
      expect(r.ok && r.value.mode).toBe('brief-only')
    }
  })

  it('any known config field, or session_opener, makes the no-brief fallback an implicit empty patch', () => {
    const r = parseNextConvoPayload('{"welcome_message":"hi"}')
    if (!r.ok || r.value.mode !== 'patch') throw new Error('expected patch')
    expect(r.value.patch).toEqual({})
    expect(r.value.implicit).toBe(true)
    for (const field of NEXT_CONVO_IMPORT_FIELDS) {
      const f = parseNextConvoPayload(`{"${field}":"x"}`)
      expect(f.ok && f.value.mode).toBe('patch')
    }
    const opener = parseNextConvoPayload('{"session_opener":"hi"}')
    expect(opener.ok && opener.value.mode).toBe('patch')
  })

  it('an explicit brief_patch {} is patch mode and not implicit', () => {
    const r = parseNextConvoPayload('{"brief_patch":{},"welcome_message":"hi"}')
    if (!r.ok || r.value.mode !== 'patch') throw new Error('expected patch')
    expect('implicit' in r.value).toBe(false)
  })

  it('a bare brief at the top level, with any of the nine brief keys, stays brief-only', () => {
    for (const key of ['problem', 'target_users', 'features', 'constraints', 'additional_context', 'decisions', 'open_risks', 'shipped', 'queued']) {
      const r = parseNextConvoPayload(`{"_prep_stamp":{"brief_version":4,"note_ids":[]},"welcome_message":"hi","${key}":[]}`)
      expect(r.ok && r.value.mode).toBe('brief-only')
    }
  })

  it('still parses a whole brief and a legacy brief-only paste as before', () => {
    const whole = parseNextConvoPayload('{"brief":{"problem":"p"},"welcome_message":"hi"}')
    if (!whole.ok || whole.value.mode !== 'multi') throw new Error('expected multi')
    expect(whole.value.projectUpdate).toEqual({ welcome_message: 'hi' })
    const legacy = parseNextConvoPayload('{"problem":"p"}')
    expect(legacy.ok && legacy.value.mode).toBe('brief-only')
  })
})

describe('nextConvoImportWarnings', () => {
  it('warns about seed_questions when the effective mode is converge', () => {
    const w = nextConvoImportWarnings({ seed_questions: ['q'] }, 'converge')
    expect(w).toHaveLength(1)
    expect(w[0]).toMatch(/seed questions/i)
    expect(w[0]).toMatch(/converge/i)
  })
  it('warns about builder_directives when the effective mode is discover', () => {
    const w = nextConvoImportWarnings({ builder_directives: ['d'] }, 'discover')
    expect(w).toHaveLength(1)
    expect(w[0]).toMatch(/directives/i)
    expect(w[0]).toMatch(/discover/i)
  })
  it('uses the payload session_mode over the current mode', () => {
    const w = nextConvoImportWarnings(
      { session_mode: 'converge', seed_questions: ['q'] },
      'discover'
    )
    expect(w).toHaveLength(1)
    expect(w[0]).toMatch(/seed questions/i)
  })
  it('defaults to discover when neither payload nor project has a mode', () => {
    expect(nextConvoImportWarnings({ builder_directives: ['d'] }, undefined)).toHaveLength(1)
    expect(nextConvoImportWarnings({ seed_questions: ['q'] }, undefined)).toHaveLength(0)
  })
  it('does not warn on empty arrays', () => {
    expect(nextConvoImportWarnings({ seed_questions: [] }, 'converge')).toHaveLength(0)
    expect(nextConvoImportWarnings({ builder_directives: [] }, 'discover')).toHaveLength(0)
  })
  it('warns once when both fields are present', () => {
    expect(
      nextConvoImportWarnings({ seed_questions: ['q'], builder_directives: ['d'] }, 'converge')
    ).toHaveLength(1)
    expect(
      nextConvoImportWarnings({ seed_questions: ['q'], builder_directives: ['d'] }, 'discover')
    ).toHaveLength(1)
  })
  it('returns nothing for a projectUpdate without either field', () => {
    expect(nextConvoImportWarnings({ welcome_message: 'hi' }, 'converge')).toEqual([])
  })
  it('words the same warnings as a forecast before the press', () => {
    expect(nextConvoImportWarnings({ seed_questions: ['q'] }, 'converge', 'before')).toEqual([
      copy.brief.importIgnoredSeedQuestionsForecast,
    ])
    expect(nextConvoImportWarnings({ builder_directives: ['d'] }, 'discover', 'before')).toEqual([
      copy.brief.importIgnoredDirectivesForecast,
    ])
    expect(nextConvoImportWarnings({ seed_questions: ['q'] }, 'discover', 'before')).toEqual([])
  })
  it('keeps the past-tense text by default', () => {
    expect(nextConvoImportWarnings({ seed_questions: ['q'] }, 'converge')).toEqual([copy.brief.importIgnoredSeedQuestions])
  })
})
