// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { RoundResultSummary } from '../RoundResultSummary'
import { copy } from '@/lib/copy'
import type { RoundResult } from '@/lib/rounds/types'

const t = copy.rounds.page

// The result of approve.test.ts's first test: a round that ran every step.
const full: RoundResult = {
  brief_version: 4,
  import_applied: 'maker_replied',
  step: 'start',
  failed_step: null,
  failed_message: null,
  session_number: 2,
  emailed_to: ['m@example.com'],
  suppressed: false,
  memory_written: ['voice'],
}

const linkTo = (name: string) => screen.getByRole('link', { name }).getAttribute('href')

afterEach(() => cleanup())

describe('RoundResultSummary', () => {
  it('a full round shows the brief, the conversation, the email and the memory', () => {
    render(<RoundResultSummary result={full} slug="shapes" />)
    expect(screen.getByText(t.savedBrief(4))).toBeTruthy()
    expect(screen.getByText(t.started(2))).toBeTruthy()
    expect(screen.getByText(t.emailed('m@example.com'))).toBeTruthy()
    expect(screen.getByText(t.memory('voice'))).toBeTruthy()
  })

  it('a suppressed email says no email went out', () => {
    render(<RoundResultSummary result={{ ...full, suppressed: true }} slug="shapes" />)
    expect(screen.getByText(t.emailSuppressed)).toBeTruthy()
    expect(screen.queryByText(t.emailed('m@example.com'))).toBeNull()
  })

  it('a reminder names who it went to', () => {
    render(
      <RoundResultSummary
        result={{ ...full, step: 'remind', session_number: null }}
        slug="shapes"
      />
    )
    expect(screen.getByText(t.reminded('m@example.com'))).toBeTruthy()
    expect(screen.queryByText(t.started(2))).toBeNull()
  })

  it('step none says nothing was started and links to Conversations', () => {
    render(
      <RoundResultSummary
        result={{ ...full, step: 'none', session_number: null, emailed_to: [] }}
        slug="shapes"
      />
    )
    expect(screen.getByText(t.stepNone)).toBeTruthy()
    expect(linkTo(t.openConversations)).toBe('/projects/shapes?tab=conversations')
  })

  it('a failed config step says so and links to the Brief tab', () => {
    render(
      <RoundResultSummary
        result={{
          ...full,
          step: 'none',
          failed_step: 'config',
          failed_message: 'refused',
          session_number: null,
          emailed_to: [],
        }}
        slug="shapes"
      />
    )
    expect(screen.getByText(t.failedConfig)).toBeTruthy()
    // It points at a new draft, never at a paste by hand: the draft is applied.
    expect(t.failedConfig).toBe(
      'The brief is saved, but the conversation settings were not, so nothing was started. Press Draft the round now on the Brief tab for a new draft.'
    )
    expect(screen.queryByText(t.stepNone)).toBeNull()
    expect(linkTo(t.openBrief)).toBe('/projects/shapes?tab=brief')
  })

  it('a failed start says so and links to Conversations', () => {
    render(
      <RoundResultSummary
        result={{
          ...full,
          failed_step: 'start',
          failed_message: 'refused',
          session_number: null,
          emailed_to: [],
        }}
        slug="shapes"
      />
    )
    expect(screen.getByText(t.failedStart)).toBeTruthy()
    expect(linkTo(t.openConversations)).toBe('/projects/shapes?tab=conversations')
  })

  it('a failed email after a start says so and links to Conversations', () => {
    render(
      <RoundResultSummary
        result={{ ...full, failed_step: 'email', failed_message: 'refused', emailed_to: [] }}
        slug="shapes"
      />
    )
    expect(screen.getByText(t.failedEmail(2))).toBeTruthy()
    expect(linkTo(t.openConversations)).toBe('/projects/shapes?tab=conversations')
  })

  it('a failed reminder says so and links to Conversations', () => {
    render(
      <RoundResultSummary
        result={{
          ...full,
          step: 'remind',
          failed_step: 'email',
          failed_message: 'refused',
          session_number: null,
          emailed_to: [],
        }}
        slug="shapes"
      />
    )
    expect(screen.getByText(t.failedReminder)).toBeTruthy()
    expect(linkTo(t.openConversations)).toBe('/projects/shapes?tab=conversations')
  })
})
