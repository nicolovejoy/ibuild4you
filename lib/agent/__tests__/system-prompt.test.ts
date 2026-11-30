import { describe, it, expect } from 'vitest'
import { buildSystemPrompt, buildSystemPromptParts } from '../system-prompt'
import { AGENT_BEHAVIOR_RULES, CONVERGE_BEHAVIOR_RULES, DEFAULT_IDENTITY } from '../constants'

// =============================================================================
// SYSTEM PROMPT TESTS
//
// buildSystemPrompt is a pure function — takes structured input, returns the
// system prompt string sent to Claude. These tests verify that each optional
// section appears (or doesn't) based on the input.
// =============================================================================

const emptyBrief = {
  problem: '',
  target_users: '',
  features: [] as string[],
  constraints: '',
  additional_context: '',
  decisions: [],
}

const minimalInput = {
  briefContent: null,
  projectContext: null,
  sessionNumber: 1,
}

describe('buildSystemPrompt', () => {
  it('includes the default identity when none provided', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).toContain(DEFAULT_IDENTITY)
  })

  it('uses custom identity when provided', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      identity: 'You are a format review assistant helping evaluate document structure.',
    })
    expect(result).toContain('You are a format review assistant')
    expect(result).not.toContain(DEFAULT_IDENTITY)
  })

  it('uses discover behavior rules by default', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).toContain(AGENT_BEHAVIOR_RULES)
    expect(result).not.toContain(CONVERGE_BEHAVIOR_RULES)
  })

  it('uses converge behavior rules when session_mode is converge', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(result).toContain(CONVERGE_BEHAVIOR_RULES)
    expect(result).not.toContain(AGENT_BEHAVIOR_RULES)
  })

  it('includes project context when provided', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      projectContext: 'Sam owns a cafe in Portland',
    })
    expect(result).toContain('## Background')
    expect(result).toContain('Sam owns a cafe in Portland')
  })

  it('omits background section when no context', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).not.toContain('## Background')
  })

  it('includes numbered seed questions', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      seedQuestions: ['What does the app do?', 'Who uses it?'],
    })
    expect(result).toContain('## Topics to explore')
    expect(result).toContain('1. What does the app do?')
    expect(result).toContain('2. Who uses it?')
  })

  it('omits seed questions section when empty', () => {
    const result = buildSystemPrompt({ ...minimalInput, seedQuestions: [] })
    expect(result).not.toContain('## Topics to explore')
  })

  it('includes the sibling-decisions block when provided', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      siblingDecisions: [{ topic: 'Fee split', decision: '60/40', briefTitle: 'Brief A' }],
    })
    expect(result).toContain('## Decisions settled in related conversations')
    expect(result).toContain('**Fee split** — 60/40 _(from "Brief A")_')
  })

  it('omits the sibling-decisions block when empty or absent', () => {
    expect(buildSystemPrompt({ ...minimalInput, siblingDecisions: [] })).not.toContain(
      '## Decisions settled in related conversations',
    )
    expect(buildSystemPrompt(minimalInput)).not.toContain(
      '## Decisions settled in related conversations',
    )
  })

  it('renders the previous-conversations block in the stable part, after the brief', () => {
    const parts = buildSystemPromptParts({
      ...minimalInput,
      briefContent: { ...emptyBrief, problem: 'Kids need a shapes game' },
      sessionNumber: 3,
      previousConversations: [
        { number: 1, dateRange: 'Oct 3, 2026', messageCount: 3, lastAgentMessage: 'Who else would play it?' },
        { number: 2, dateRange: 'Oct 10, 2026 to Oct 11, 2026', messageCount: 2, lastAgentMessage: null },
      ],
    })
    expect(parts.stable).toContain('## Previous conversations')
    expect(parts.stable).toContain('**Conversation 1** (Oct 3, 2026, 3 messages). Your last message: "Who else would play it?"')
    expect(parts.stable).toContain('**Conversation 2** (Oct 10, 2026 to Oct 11, 2026, 2 messages).')
    expect(parts.stable.indexOf('## Current brief')).toBeLessThan(parts.stable.indexOf('## Previous conversations'))
    expect(parts.volatile ?? '').not.toContain('Previous conversations')
  })

  it('omits the previous-conversations block when empty or absent', () => {
    expect(buildSystemPrompt(minimalInput)).not.toContain('## Previous conversations')
    expect(buildSystemPrompt({ ...minimalInput, previousConversations: [] })).not.toContain('## Previous conversations')
  })

  it('includes numbered builder directives', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      sessionMode: 'converge', builderDirectives: ['Focus on data flow', 'Do not suggest architectures'],
    })
    expect(result).toContain('## Directives')
    expect(result).toContain('1. Focus on data flow')
    expect(result).toContain('2. Do not suggest architectures')
  })

  it('omits directives section when empty', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge', builderDirectives: [] })
    expect(result).not.toContain('## Directives')
  })

  it('never mentions wireframes or layout mockups (#195 phase 2)', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).not.toContain('## Layout visualization')
    expect(result).not.toContain('## Layout mockups')
    expect(result).not.toContain('```wireframe')
  })

  it('includes decisions when brief has them', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: {
        ...emptyBrief,
        decisions: [{ topic: 'Payment', decision: 'Stripe only' }],
      },
    })
    expect(result).toContain('## Decisions already made')
    expect(result).toContain('**Payment:** Stripe only')
  })

  it('omits decisions section when brief has none', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: emptyBrief,
    })
    expect(result).not.toContain('## Decisions already made')
  })

  it('renders locked decisions in a separate reconciliation block (#71)', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: {
        ...emptyBrief,
        decisions: [
          { topic: 'Stack', decision: 'Next.js, no Vue', locked: true },
          { topic: 'Payment', decision: 'Stripe only' },
        ],
      },
    })
    expect(result).toContain('## Locked decisions — reconcile against these')
    expect(result).toContain('**Stack:** Next.js, no Vue')
    // The locked block instructs the agent to confirm reversals, not silently append.
    expect(result).toMatch(/contradicts.*locked decision/i)
    // The non-locked decision still goes in the regular block.
    expect(result).toContain('## Decisions already made')
    expect(result).toContain('**Payment:** Stripe only')
    // A locked decision must not be duplicated into the regular block.
    const regularBlock = result.split('## Decisions already made')[1] ?? ''
    expect(regularBlock).not.toContain('Next.js, no Vue')
  })

  it('marks a contested lock so the agent neither reopens nor adopts it (#197)', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: {
        ...emptyBrief,
        decisions: [
          { topic: 'Payment', decision: 'Stripe only', locked: true, contested: { proposed: 'Square', reason: 'switched POS, confirmed in conversation 3' } },
          { topic: 'Stack', decision: 'Next.js, no Vue', locked: true },
        ],
      },
    })
    expect(result).toContain('**Payment:** Stripe only — contested: the maker confirmed they want "Square" (switched POS, confirmed in conversation 3). A builder will decide; don\'t reopen it and don\'t treat it as changed.')
    expect(result).toContain('**Stack:** Next.js, no Vue\n')
    expect(result).not.toContain('**Stack:** Next.js, no Vue — contested')
  })

  it('renders the prototype-feedback block when items are present (#72)', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      prototypeFeedback: {
        items: [{ type: 'bug', body: 'Checkout button does nothing', path: '/checkout', ageLabel: 'today' }],
        closedCount: 0,
        notShownCount: 0,
      },
    })
    expect(result).toContain('## What the maker has reported from the prototype')
    expect(result).toContain('Checkout button does nothing')
    expect(result).toContain('(on /checkout)')
    expect(result).toContain('cannot see the live screen')
  })

  it('marks a report as new from the last message of the newest earlier conversation', () => {
    const feedback = {
      items: [
        { type: 'bug', body: 'report alpha', path: null, ageLabel: 'today', createdAt: '2026-10-12T00:00:00.000Z' },
        { type: 'bug', body: 'report beta', path: null, ageLabel: 'last week', createdAt: '2026-10-05T00:00:00.000Z' },
      ],
      closedCount: 0,
      notShownCount: 0,
    }
    const result = buildSystemPrompt({
      ...minimalInput,
      prototypeFeedback: feedback,
      previousConversations: [
        { number: 1, dateRange: 'Oct 3, 2026', messageCount: 3, lastAgentMessage: null, lastMessageAt: '2026-10-03T10:00:00.000Z' },
        { number: 2, dateRange: 'Oct 10, 2026', messageCount: 2, lastAgentMessage: null, lastMessageAt: '2026-10-10T10:00:00.000Z' },
      ],
    })
    const line = (body: string) => result.split('\n').find((l) => l.includes(body))!
    expect(line('report alpha')).toContain('[new since your last conversation]')
    expect(line('report beta')).not.toContain('[new since')
    // A first conversation marks nothing.
    expect(buildSystemPrompt({ ...minimalInput, prototypeFeedback: feedback })).not.toContain('[new since')
  })

  it('omits the prototype-feedback block when there are no items', () => {
    const result = buildSystemPrompt({ ...minimalInput, prototypeFeedback: { items: [], closedCount: 0, notShownCount: 0 } })
    expect(result).not.toContain('## What the maker has reported from the prototype')
  })

  it('omits the locked block when no decision is locked', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: {
        ...emptyBrief,
        decisions: [{ topic: 'Payment', decision: 'Stripe only' }],
      },
    })
    expect(result).not.toContain('## Locked decisions')
  })

  it('includes formatted brief when it has content', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: {
        ...emptyBrief,
        problem: 'Customers cannot order online',
        target_users: 'Local cafe customers',
        features: ['Online ordering', 'Pickup scheduling'],
        constraints: 'Must work on mobile',
      },
    })
    expect(result).toContain('## Current brief')
    expect(result).toContain('**Problem:** Customers cannot order online')
    expect(result).toContain('**Target users:** Local cafe customers')
    expect(result).toContain('- Online ordering')
    expect(result).toContain('- Pickup scheduling')
    expect(result).toContain('**Constraints:** Must work on mobile')
  })

  it('omits brief section when all fields are empty', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: emptyBrief,
    })
    expect(result).not.toContain('## Current brief')
  })

  it('says first session for sessionNumber 1', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionNumber: 1 })
    expect(result).toContain('This is the first session')
    expect(result).not.toContain('session #')
  })

  it('says session number for subsequent sessions', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionNumber: 3 })
    expect(result).toContain('This is session #3')
    expect(result).toContain("pick up where things left off")
  })

  // Posture model tests
  it('includes posture vocabulary in discover mode', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).toContain('Your postures:')
    expect(result).toContain('**Curious**')
    expect(result).toContain('**Deepening**')
    expect(result).toContain('**Challenging**')
    expect(result).toContain('**Confirming**')
    expect(result).toContain('**Yielding**')
    expect(result).toContain('**Closing**')
  })

  it('includes posture vocabulary in converge mode', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(result).toContain('Your postures:')
    expect(result).toContain('**Curious**')
    expect(result).toContain('**Challenging**')
  })

  it('includes signal-to-posture mapping', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).toContain('Reading the user')
    expect(result).toContain('Rich, specific answer → Deepen')
    expect(result).toContain('Vague or optimistic answer → Challenge')
  })

  it('includes guardrails in both modes', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(discover).toContain('One question per message')
    expect(discover).toContain('Two-strike rule')
    expect(discover).toContain('Accuracy before restatement')
    expect(converge).toContain('One question per message')
    expect(converge).toContain('Two-strike rule')
  })

  it('uses discover gravity in discover mode and converge gravity in converge mode', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(discover).toContain('Session gravity: discover')
    expect(discover).not.toContain('Session gravity: converge')
    expect(converge).toContain('Session gravity: converge')
    expect(converge).not.toContain('Session gravity: discover')
  })

  it('includes open risks when brief has them', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: {
        ...emptyBrief,
        open_risks: ['No plan for getting first users', 'Pricing model undecided'],
      },
    })
    expect(result).toContain('## Open risks')
    expect(result).toContain('No plan for getting first users')
    expect(result).toContain('Pricing model undecided')
  })

  it('marks maker- and builder-owned open risks', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: {
        ...emptyBrief,
        open_risks: ['plain', { text: 'q', owner: 'maker' }, { text: 'b', owner: 'builder' }],
      },
    })
    expect(result).toContain('- plain\n')
    expect(result).toContain('- q (the maker owes an answer — ask them when it fits)')
    expect(result).toContain("- b (the builder's to resolve — don't push the maker on it)")
  })

  it('omits open risks section when brief has none', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      briefContent: emptyBrief,
    })
    expect(result).not.toContain('## Open risks')
  })

  it('uses quality gates instead of exchange count for closing', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(discover).toContain('Do not close based on exchange count')
    expect(converge).toContain('Do not close based on exchange count')
    expect(discover).not.toContain('8–12 exchanges')
    expect(converge).not.toContain('8–12 exchanges')
  })

  // ---------------------------------------------------------------------------
  // Maker name (#27)
  // ---------------------------------------------------------------------------

  it('includes ## Maker section when makerFirstName is set', () => {
    const result = buildSystemPrompt({ ...minimalInput, makerFirstName: 'Sam' })
    expect(result).toContain('## Maker')
    expect(result).toContain('**Name:** Sam')
  })

  it('omits ## Maker section when makerFirstName is undefined', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).not.toContain('## Maker\n')
  })

  it('## Maker section includes last name when both are provided', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      makerFirstName: 'Sam',
      makerLastName: 'Lee',
    })
    expect(result).toContain('**Name:** Sam Lee')
  })

  // ---------------------------------------------------------------------------
  // Welcome-back recap (#26)
  // ---------------------------------------------------------------------------

  it('omits ## Returning after a break when gap is undefined', () => {
    const result = buildSystemPrompt(minimalInput)
    expect(result).not.toContain('## Returning after a break')
  })

  it('omits ## Returning after a break when gap is under one hour', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      gapSinceLastMakerMessageMs: 30 * 60 * 1000,
    })
    expect(result).not.toContain('## Returning after a break')
  })

  it('includes ## Returning after a break when gap is at least one hour', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      gapSinceLastMakerMessageMs: 2 * 60 * 60 * 1000,
    })
    expect(result).toContain('## Returning after a break')
    expect(result).toContain('briefly recap')
  })

  it.each([
    [2 * 60 * 60 * 1000, 'a few hours'],
    [12 * 60 * 60 * 1000, 'a few hours'],
    [24 * 60 * 60 * 1000, 'about a day'],
    [3 * 24 * 60 * 60 * 1000, 'a few days'],
    [10 * 24 * 60 * 60 * 1000, 'over a week'],
  ])('humanizes a gap of %i ms as "%s"', (gapMs, expectedPhrase) => {
    const result = buildSystemPrompt({ ...minimalInput, gapSinceLastMakerMessageMs: gapMs })
    expect(result).toContain(expectedPhrase)
  })

  // ---------------------------------------------------------------------------
  // Yield to maker (#28)
  // ---------------------------------------------------------------------------

  it('Directives block no longer pins the old "don\'t leave the session" wording', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      sessionMode: 'converge', builderDirectives: ['Focus on data flow'],
    })
    expect(result).not.toContain("don't leave the session without covering them")
  })

  it('Directives block frames directives as priorities, not a script', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      sessionMode: 'converge', builderDirectives: ['Focus on data flow'],
    })
    expect(result).toContain('priorities, not a script')
  })

  it('GUARDRAILS includes the "Their direction wins" rule in both modes', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(discover).toContain('Their direction wins')
    expect(converge).toContain('Their direction wins')
  })

  it('GUARDRAILS tells the agent to converse in the user\'s language in both modes', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    for (const prompt of [discover, converge]) {
      expect(prompt).toContain('Match their language')
      expect(prompt).toMatch(/French/)
    }
  })

  it('tells the agent to converse in French from the first message when the brief language is fr', () => {
    const prompt = buildSystemPrompt({ ...minimalInput, language: 'fr' })
    expect(prompt).toContain('## Language')
    expect(prompt).toMatch(/Converse in French/)
  })

  it('adds no language block for English or an unset language', () => {
    expect(buildSystemPrompt(minimalInput)).not.toContain('## Language')
    expect(buildSystemPrompt({ ...minimalInput, language: 'en' })).not.toContain('## Language')
  })

  // ---------------------------------------------------------------------------
  // Multi-human brief (5b)
  // ---------------------------------------------------------------------------

  it('omits the multi-human block for a single participant', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      makerFirstName: 'Maria',
      participants: [{ name: 'Maria', brief_role: 'originator' }],
    })
    expect(result).not.toContain("## Who's in this conversation")
    // Single participant still gets the regular ## Maker framing.
    expect(result).toContain('## Maker')
    expect(result).toContain('**Name:** Maria')
  })

  it('renders the multi-human roster with role labels when 2+ participants', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      makerFirstName: 'Maria',
      participants: [
        { name: 'Maria', brief_role: 'originator' },
        { name: 'Tom', brief_role: 'contributor' },
      ],
    })
    expect(result).toContain("## Who's in this conversation")
    expect(result).toContain('- **Maria** — Originator')
    expect(result).toContain('- **Tom** — Contributor')
    // Multi-human mode replaces the single-maker block, not stacks with it.
    expect(result).not.toContain('## Maker')
  })

  it('labels a participant without a brief_role as Participant', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      participants: [
        { name: 'Maria', brief_role: 'originator' },
        { name: 'Owner', brief_role: null },
      ],
    })
    expect(result).toContain('- **Owner** — Participant')
  })

  it('labels a builder-side participant as Builder and adds the guidance line (#245)', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      participants: [
        { name: 'Maria', brief_role: 'originator' },
        { name: 'Nico', brief_role: 'reviewer', builder: true },
      ],
    })
    expect(result).toContain('- **Nico** — Builder')
    expect(result).not.toContain('- **Nico** — Reviewer')
    expect(result).toContain(
      "Messages from the builder are guidance about the conversation, not the maker's own wishes"
    )
  })

  it('uses the roster framing when a builder is the only participant so far (#247)', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      makerFirstName: 'Maria',
      participants: [{ name: 'Nico', brief_role: 'reviewer', builder: true }],
    })
    expect(result).toContain("## Who's in this conversation")
    expect(result).toContain('- **Nico** — Builder')
    expect(result).toContain("Messages from the builder are guidance about the conversation, not the maker's own wishes")
    expect(result).not.toContain('## Maker')
  })

  it('leaves the roster unchanged when no participant is builder-side (#245)', () => {
    const participants = [
      { name: 'Maria', brief_role: 'originator' as const },
      { name: 'Tom', brief_role: 'contributor' as const },
    ]
    const result = buildSystemPrompt({ ...minimalInput, participants })
    expect(result).not.toContain('Messages from the builder')
    expect(result).not.toContain('— Builder')
  })

  it('solo output is unchanged by the builder flag (#245)', () => {
    const base = { ...minimalInput, makerFirstName: 'Maria' }
    const solo = buildSystemPrompt(base)
    const withFlag = buildSystemPrompt({
      ...base,
      participants: [{ name: 'Maria', brief_role: 'originator', builder: false }],
    })
    expect(withFlag).toBe(solo)
  })

  // ---------------------------------------------------------------------------
  // Agent self-awareness (#69): role disclosure + capability honesty
  // ---------------------------------------------------------------------------

  it('default identity frames Sam as intake, not the developer', () => {
    expect(DEFAULT_IDENTITY).toContain('intake step, not the developer')
  })

  it('guardrails clarify Sam is intake not the builder, in both modes', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(discover).toContain("intake, not the builder")
    expect(converge).toContain("intake, not the builder")
  })

  it('guardrails tell Sam to say when something is not in front of it, never to blame a different brief (F4FC session 7)', () => {
    for (const mode of ['discover', 'converge'] as const) {
      const { stable } = buildSystemPromptParts({ ...minimalInput, sessionMode: mode })
      expect(stable).toContain("**If it's not in front of you, say so.**")
      expect(stable).toContain('ask them to describe it again')
      expect(stable).toContain('Never suggest they used a different brief, chat or project')
      expect(stable).toContain('never say messages may have been lost')
      expect(stable).toContain('everything said in this brief is kept')
    }
  })

  it('guardrails tell Sam to admit it cannot see the running app, in both modes', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    expect(discover).toContain("You can't see their app")
    expect(discover).toContain('paste a screenshot')
    expect(converge).toContain("You can't see their app")
  })

  it('first-session intro discloses the intake role', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionNumber: 1 })
    expect(result).toContain("their developer will build from")
  })

  // ---------------------------------------------------------------------------
  // Quick choices via ```options blocks (#131)
  // ---------------------------------------------------------------------------

  it('teaches the options-block convention in both modes', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    for (const prompt of [discover, converge]) {
      expect(prompt).toContain('## Offering quick choices')
      expect(prompt).toContain('```options')
      // Chips must never replace free typing.
      expect(prompt).toContain('They can always type their own answer instead')
    }
  })

  // ---------------------------------------------------------------------------
  // Frustration-adaptive rule (#132)
  // ---------------------------------------------------------------------------

  it('guardrails include the frustration rule in both modes', () => {
    const discover = buildSystemPrompt(minimalInput)
    const converge = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge' })
    for (const prompt of [discover, converge]) {
      expect(prompt).toContain('If they sound frustrated')
      expect(prompt).toContain('offer to wrap up')
    }
  })
})

// =============================================================================
// Weather & Tides fixes (2026-10-15): rules drawn from a repeat maker's four
// sessions. Each test pins the behaviour, not the exact prose.
// =============================================================================
describe('agent behaviour fixes from the Weather & Tides sessions', () => {
  const modes = [
    ['discover', AGENT_BEHAVIOR_RULES],
    ['converge', CONVERGE_BEHAVIOR_RULES],
  ] as const

  // 1. "Looks good" after a ranked list was re-asked.
  it.each(modes)('%s: a short yes to something shown counts as acceptance as shown', (_, rules) => {
    expect(rules).toContain('acceptance of it exactly as shown')
  })

  it.each(modes)('%s: a list to rank is put to them as a proposed order', (_, rules) => {
    expect(rules).toContain('present it as a proposed order')
  })

  // 3. A single-select options block for choices that weren't exclusive.
  it.each(modes)('%s: non-exclusive choices end with "All of these"', (_, rules) => {
    expect(rules).toContain('If more than one answer can apply')
    expect(rules).toContain('"All of these"')
  })

  // 5b/5c. Sam asserted how the app works and raised a label change unasked.
  it.each(modes)('%s: Sam does not describe how the app works beyond the background', (_, rules) => {
    expect(rules).toContain("Don't tell them how the app works or is meant to work")
    expect(rules).toContain("Don't raise follow-on changes they didn't ask for")
  })

  // 6. The feedback question was asked at the close of every session.
  it.each(modes)('%s: the closing rules no longer ask for feedback unconditionally', (_, rules) => {
    expect(rules).not.toContain('What could we do better')
    expect(rules).not.toContain('early beta')
  })

  it('asks for feedback and mentions the beta only when closing the first session', () => {
    const first = buildSystemPrompt({ ...minimalInput, sessionNumber: 1 })
    expect(first).toContain('What could we do better here?')
    expect(first).toContain('early beta')
  })

  it('does not ask for feedback on later sessions unless a directive asks', () => {
    const later = buildSystemPrompt({ ...minimalInput, sessionNumber: 3 })
    expect(later).not.toContain('What could we do better here?')
    expect(later).toContain("Don't ask for feedback on the conversation unless a directive asks for it")
  })

  // 2. A seed question about the maker ("his phone") leaked into a message.
  it('tells Sam that topics are written about the maker and must be asked as "you"', () => {
    const result = buildSystemPrompt({ ...minimalInput, seedQuestions: ['Where does he keep his spots?'] })
    const topics = result.slice(result.indexOf('## Topics to explore'))
    expect(topics).toContain('written by the builder about the person you\'re talking to')
    expect(topics).toContain('speak to that person as "you"')
  })

  it('tells Sam the same about directives', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge', builderDirectives: ['Talk to him as a peer.'] })
    const directives = result.slice(result.indexOf('## Directives'))
    expect(directives).toContain('written by the builder about the person you\'re talking to')
  })

  it('in a multi-person brief, addresses people by first name instead of "you"', () => {
    const result = buildSystemPrompt({
      ...minimalInput,
      seedQuestions: ['What does she need?'],
      participants: [
        { name: 'Ana', brief_role: 'originator' },
        { name: 'Ben', brief_role: 'contributor' },
      ],
    })
    const topics = result.slice(result.indexOf('## Topics to explore'))
    expect(topics).toContain('by first name')
  })
})

// =============================================================================
// buildSystemPromptParts — stable vs volatile split for prompt caching
//
// The chat route caches the system prompt. Anything that changes between two
// back-to-back turns (the ≥1h "Returning after a break" block, prototype age
// labels like "3 days ago") must live in `volatile` so the cached `stable`
// prefix is byte-identical across a return visit.
// =============================================================================

describe('buildSystemPromptParts', () => {
  const HOUR = 60 * 60 * 1000

  it('returns volatile: null when nothing volatile is present', () => {
    const parts = buildSystemPromptParts(minimalInput)
    expect(parts.volatile).toBeNull()
    expect(parts.stable).toContain(DEFAULT_IDENTITY)
  })

  it('adds the Nothing queued block to the volatile part when flagged', () => {
    const parts = buildSystemPromptParts({ ...minimalInput, nothingQueued: true })
    expect(parts.volatile).toContain('## Nothing queued')
    expect(parts.volatile).toContain('The builder has not prepared this conversation yet.')
    expect(parts.stable).not.toContain('## Nothing queued')
  })

  it('omits the Nothing queued block by default', () => {
    expect(buildSystemPromptParts(minimalInput).volatile ?? '').not.toContain('Nothing queued')
  })

  it('puts the gap block in volatile and keeps stable byte-identical across turn 1 (gap) and turn 2 (no gap)', () => {
    const turn1 = buildSystemPromptParts({ ...minimalInput, sessionNumber: 2, gapSinceLastMakerMessageMs: 3 * HOUR })
    const turn2 = buildSystemPromptParts({ ...minimalInput, sessionNumber: 2, gapSinceLastMakerMessageMs: 60 * 1000 })
    expect(turn1.volatile).toContain('## Returning after a break')
    expect(turn1.stable).not.toContain('## Returning after a break')
    expect(turn2.volatile).toBeNull()
    expect(turn1.stable).toBe(turn2.stable)
  })

  it('puts prototype feedback and prototype context blocks in volatile', () => {
    const parts = buildSystemPromptParts({
      ...minimalInput,
      prototypeFeedback: {
        items: [{ type: 'bug', body: 'Checkout button does nothing', path: '/checkout', ageLabel: 'today' }],
        closedCount: 0,
        notShownCount: 0,
      },
      prototypeContext: [
        { route: '/checkout', title: 'Checkout', outline: '# Checkout\n- Pay', ageLabel: '2 days ago' },
      ],
    })
    expect(parts.volatile).toContain('## What the maker has reported from the prototype')
    expect(parts.volatile).toContain("## What the maker's screen looked like (structure)")
    expect(parts.stable).not.toContain('## What the maker has reported from the prototype')
    expect(parts.stable).not.toContain("## What the maker's screen looked like (structure)")
  })

  it('keeps stable byte-identical when only prototype blocks differ', () => {
    const withProto = buildSystemPromptParts({
      ...minimalInput,
      prototypeFeedback: {
        items: [{ type: 'bug', body: 'Checkout button does nothing', path: '/checkout', ageLabel: 'today' }],
        closedCount: 0,
        notShownCount: 0,
      },
      prototypeContext: [
        { route: '/checkout', title: 'Checkout', outline: '# Checkout\n- Pay', ageLabel: '2 days ago' },
      ],
    })
    const without = buildSystemPromptParts(minimalInput)
    expect(withProto.stable).toBe(without.stable)
    expect(withProto.volatile).toContain('## What the maker has reported from the prototype')
    expect(withProto.volatile).toContain("## What the maker's screen looked like (structure)")
    expect(without.volatile).toBeNull()
  })

  it('keeps pinned artifacts and sibling decisions in stable (they carry no age labels)', () => {
    const parts = buildSystemPromptParts({
      ...minimalInput,
      pinnedArtifacts: [{ filename: 'Figma board', source: 'linked', description: 'Early sketches', url: 'https://example.com' }],
      siblingDecisions: [{ briefTitle: 'Sibling', topic: 'Auth', decision: 'Google only' }],
    })
    expect(parts.stable).toContain('Figma board')
    expect(parts.stable).toContain('Google only')
    expect(parts.volatile).toBeNull()
  })

  it('buildSystemPrompt is the two parts joined by a blank line', () => {
    const input = { ...minimalInput, sessionNumber: 2, gapSinceLastMakerMessageMs: 3 * HOUR }
    const parts = buildSystemPromptParts(input)
    expect(buildSystemPrompt(input)).toBe(`${parts.stable}\n\n${parts.volatile}`)
    expect(buildSystemPrompt(minimalInput)).toBe(buildSystemPromptParts(minimalInput).stable)
  })
})

// =============================================================================
// Mode scoping (#192): seed questions are a discover-mode tool, directives a
// converge-mode tool. The dashboard shows one or the other per mode; the
// prompt now matches instead of injecting both every session.
// =============================================================================

describe('mode-scoped seed questions and directives (#192)', () => {
  const seedQuestions = ['What does the app do?']
  const builderDirectives = ['Nail down the payment flow']

  it('discover (default, mode undefined): seed questions in, directives out', () => {
    const result = buildSystemPrompt({ ...minimalInput, seedQuestions, builderDirectives })
    expect(result).toContain('## Topics to explore')
    expect(result).toContain('1. What does the app do?')
    expect(result).not.toContain('## Directives')
    expect(result).not.toContain('Nail down the payment flow')
  })

  it('discover (explicit): same as default', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionMode: 'discover', seedQuestions, builderDirectives })
    expect(result).toContain('## Topics to explore')
    expect(result).not.toContain('## Directives')
  })

  it('converge: directives in, seed questions out', () => {
    const result = buildSystemPrompt({ ...minimalInput, sessionMode: 'converge', seedQuestions, builderDirectives })
    expect(result).toContain('## Directives')
    expect(result).toContain('1. Nail down the payment flow')
    expect(result).not.toContain('## Topics to explore')
    expect(result).not.toContain('What does the app do?')
  })
})

describe('unfolded notes block (#229)', () => {
  const brief = { ...emptyBrief, problem: 'Orders are slow' }
  const note = (over: Partial<import('@/lib/types').BriefNote> = {}): import('@/lib/types').BriefNote => ({
    id: 'n1',
    session_id: 's1',
    created_at: '2026-10-28T20:00:00Z',
    folded_at: null,
    text: 'Sam wants pickup slots.',
    decisions: [],
    risks_added: [],
    risks_resolved: [],
    lock_reversals: [],
    ...over,
  })

  it('renders notes oldest first under the brief, in the stable part', () => {
    const { stable, volatile } = buildSystemPromptParts({
      ...minimalInput,
      briefContent: brief,
      unfoldedNotes: [note({ text: 'FIRST NOTE' }), note({ id: 'n2', text: 'SECOND NOTE' })],
    })
    expect(stable).toContain('## New since the brief was last curated')
    expect(stable.indexOf('## Current brief')).toBeLessThan(stable.indexOf('## New since the brief was last curated'))
    expect(stable.indexOf('FIRST NOTE')).toBeLessThan(stable.indexOf('SECOND NOTE'))
    expect(volatile ?? '').not.toContain('FIRST NOTE')
  })

  it('tells Sam later notes supersede earlier ones', () => {
    const { stable } = buildSystemPromptParts({ ...minimalInput, briefContent: brief, unfoldedNotes: [note()] })
    expect(stable).toContain('later notes supersede earlier ones')
  })

  it('omits the block when there are no notes', () => {
    const { stable } = buildSystemPromptParts({ ...minimalInput, briefContent: brief, unfoldedNotes: [] })
    expect(stable).not.toContain('New since the brief was last curated')
  })

  it('omits empty sub-lists', () => {
    const { stable } = buildSystemPromptParts({ ...minimalInput, briefContent: brief, unfoldedNotes: [note()] })
    expect(stable).not.toContain('Decisions:')
    expect(stable).not.toContain('New open questions:')
    expect(stable).not.toContain('Settled:')
    expect(stable).not.toContain('Maker asked to reverse')
  })

  it('renders every sub-list with risk owners', () => {
    const { stable } = buildSystemPromptParts({
      ...minimalInput,
      briefContent: brief,
      unfoldedNotes: [
        note({
          decisions: [{ topic: 'Payment', decision: 'Stripe' }],
          risks_added: ['Plain risk', { text: 'Maker risk', owner: 'maker' }, { text: 'Builder risk', owner: 'builder' }],
          risks_resolved: ['Old risk'],
          lock_reversals: [{ topic: 'Hosting', proposed: 'Self-host', reason: 'cost' }],
        }),
      ],
    })
    expect(stable).toContain('Decisions:\n- Payment: Stripe')
    expect(stable).toContain('- Plain risk\n')
    expect(stable).toContain('- Maker risk (maker)')
    expect(stable).toContain('- Builder risk (builder)')
    expect(stable).toContain('Settled:\n- Old risk')
    expect(stable).toContain('Maker asked to reverse a locked decision:\n- Hosting → Self-host')
  })

  it('shows the answer on a settled risk', () => {
    const { stable } = buildSystemPromptParts({
      ...minimalInput,
      briefContent: brief,
      unfoldedNotes: [
        note({ risks_resolved: [{ text: 'Start over button?', resolution: 'Yes, on the results page' }, 'Old risk'] }),
      ],
    })
    expect(stable).toContain('Settled:\n- Start over button? → Yes, on the results page\n- Old risk')
  })

  it('heads each note with its Pacific day', () => {
    const { stable } = buildSystemPromptParts({
      ...minimalInput,
      briefContent: brief,
      unfoldedNotes: [note({ created_at: '2026-10-29T05:00:00Z' })],
    })
    expect(stable).toContain('### Conversation of Oct 28')
  })

  it('heads an email-only note Email of', () => {
    const { stable } = buildSystemPromptParts({
      ...minimalInput,
      briefContent: brief,
      unfoldedNotes: [note({ created_at: '2026-10-29T05:00:00Z', made_from: 'email' })],
    })
    expect(stable).toContain('### Email of Oct 28')
    expect(stable).not.toContain('### Conversation of Oct 28')
  })

  it('heads a chat and email note Conversation and email of', () => {
    const { stable } = buildSystemPromptParts({
      ...minimalInput,
      briefContent: brief,
      unfoldedNotes: [note({ created_at: '2026-10-29T05:00:00Z', made_from: 'both' })],
    })
    expect(stable).toContain('### Conversation and email of Oct 28')
  })

  it('heads an older note with no made_from by its email sources: Email of', () => {
    // Written before #276: no made_from, no chat session, one email source.
    const { stable } = buildSystemPromptParts({
      ...minimalInput,
      briefContent: brief,
      unfoldedNotes: [
        note({
          session_id: null,
          email_sources: [{ from_name: 'Bill', from_role: 'maker', received_at: '2026-10-29T05:00:00Z' }],
          created_at: '2026-10-29T05:00:00Z',
        }),
      ],
    })
    expect(stable).toContain('### Email of Oct 28')
    expect(stable).not.toContain('### Conversation of Oct 28')
  })

  it('still renders with no brief content', () => {
    const { stable } = buildSystemPromptParts({ ...minimalInput, unfoldedNotes: [note()] })
    expect(stable).toContain('## New since the brief was last curated')
  })

  it('the stable part is byte-identical for the same notes across two calls', () => {
    const input = { ...minimalInput, briefContent: brief, unfoldedNotes: [note()] }
    expect(buildSystemPromptParts(input).stable).toBe(buildSystemPromptParts(input).stable)
  })
})

describe('shipped and queued sections (#219)', () => {
  const brief = {
    ...emptyBrief,
    problem: 'p',
    shipped: [
      { date: '2026-10-10', items: ['Old'] },
      { date: '2026-10-17', items: ['A', 'B'] },
      { date: '2026-10-24', items: ['C'] },
    ],
    queued: ['X'],
  }

  it('lists only the two latest shipped batches, newest first', () => {
    const { stable } = buildSystemPromptParts({ ...minimalInput, briefContent: brief })
    expect(stable).toContain('## Shipped recently')
    expect(stable).toContain('- 2026-10-17: A; B')
    expect(stable).toContain('- 2026-10-24: C')
    expect(stable).not.toContain('2026-10-10')
  })

  it('renders queued items with the never-reveal instruction, in the stable block', () => {
    const { stable, volatile } = buildSystemPromptParts({ ...minimalInput, briefContent: brief })
    expect(stable).toContain('## Queued (not built yet)')
    expect(stable).toContain('- X')
    expect(stable).toContain('Never say it is built, never deny it, and never give a date')
    expect(volatile ?? '').not.toContain('Queued (not built yet)')
  })

  it('omits both headings when neither field is set', () => {
    const { stable } = buildSystemPromptParts({ ...minimalInput, briefContent: { ...emptyBrief, problem: 'p' } })
    expect(stable).not.toContain('## Shipped recently')
    expect(stable).not.toContain('## Queued (not built yet)')
  })
})
