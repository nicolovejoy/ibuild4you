// @vitest-environment jsdom
// The Brief tab's "Copy next-convo prep" button: what it puts on the clipboard
// (reports in the block and the stamp) and what it tells the builder.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { copy } from '@/lib/copy'

// Route each URL to a canned JSON answer; a value of null means "answer 500".
// A function is called on every request, so one URL can answer differently
// the second time.
const answers: Record<string, unknown> = {}
// _init is not read here; it types the second argument the PATCH checks look at.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const apiFetch = vi.fn(async (url: string, _init?: RequestInit) => {
  const path = url.split('?')[0]
  let answer = path in answers ? answers[path] : []
  if (typeof answer === 'function') answer = (answer as () => unknown)()
  if (answer === null) return new Response('{}', { status: 500 })
  return new Response(JSON.stringify(answer), { status: 200 })
})
vi.mock('@/lib/firebase/api-fetch', () => ({
  apiFetch: (...a: [string, RequestInit?]) => apiFetch(...a),
}))
vi.mock('@/lib/hooks/useAuth', () => ({
  useAuth: () => ({ user: { uid: 'u1', email: 'builder@example.com' }, loading: false, signOut: vi.fn() }),
}))
vi.mock('@/lib/hooks/useRealtimeMessages', () => ({ useRealtimeMessages: () => {} }))
// The switcher lists all briefs from the same URL the project lookup uses; not under test.
vi.mock('@/components/brief-switcher', () => ({ BriefSwitcher: () => null }))
vi.mock('@/lib/hooks/useEscapeBack', () => ({ useEscapeBack: () => {} }))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import { BuilderProjectView } from '../BuilderProjectView'

const writeText = vi.fn()

const report = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  repo: 'nicolovejoy/cafe',
  brief_version_checked: 3,
  posted_at: '2026-11-14T18:00:00.000Z',
  folded_at: null,
  live: [{ what: `Shipped ${id}`, checked: 'opened the page' }],
  merged: [],
  proposed: [],
  questions: [],
  ...extra,
})

function setAnswers({ reports, notes = [] }: { reports: unknown; notes?: unknown[] }) {
  answers['/api/projects'] = { id: 'p1', slug: 'cafe', title: 'Cafe', language: 'en', requester_email: 'sam@example.com' }
  answers['/api/briefs'] = { version: 3, content: { problem: 'Orders are slow' } }
  answers['/api/briefs/notes'] = { brief_id: 'b1', brief_version: 3, notes }
  answers['/api/sessions'] = []
  answers['/api/build-status'] = reports
}

async function clickCopyPrep() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <BuilderProjectView projectId="p1" />
    </QueryClientProvider>
  )
  const button = await screen.findByRole('button', { name: new RegExp(copy.brief.copyPrep) })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button)
}

// The prep's stamp: the JSON inside <prep_stamp>.
function stampOf(prep: string) {
  const match = prep.match(/<prep_stamp>\n([\s\S]*?)\n<\/prep_stamp>/)
  return JSON.parse(match![1])
}

beforeEach(() => {
  for (const key of Object.keys(answers)) delete answers[key]
  apiFetch.mockClear()
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(cleanup)

describe('Brief tab: copy next-convo prep with build reports', () => {
  it('puts two reports in the build_status block and the stamp, and says how many', async () => {
    setAnswers({
      reports: { reports: [report('r1'), report('r2', { posted_at: '2026-11-15T18:00:00.000Z' })], latest_posted_at: '2026-11-15T18:00:00.000Z' },
      notes: [{ id: 'n1', created_at: '2026-11-14T10:00:00.000Z', text: 'A note', decisions: [], risks_added: [], risks_resolved: [], lock_reversals: [] }],
    })
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const prep = writeText.mock.calls[0][0] as string
    expect(prep).toContain('<build_status>')
    expect(prep).toContain('<report id="r1"')
    expect(prep).toContain('<report id="r2"')
    expect(stampOf(prep)).toEqual({ brief_version: 3, note_ids: ['n1'], report_ids: ['r1', 'r2'] })
    expect(await screen.findByText(copy.brief.copyPrepReports(2))).toBeTruthy()
    expect(screen.getByText('Includes 2 build reports from Code.')).toBeTruthy()
  })

  it('lists every unfolded report in the stamp even when the cap leaves some out', async () => {
    // Each report is a bit over 6,000 characters, so only two of three fit the 15,000 cap.
    const long = 'x'.repeat(480)
    const big = (id: string, day: number) =>
      report(id, {
        posted_at: `2026-11-${10 + day}T18:00:00.000Z`,
        live: Array.from({ length: 12 }, (_, i) => ({ what: `${long} ${i}`, checked: 'looked' })),
      })
    setAnswers({
      reports: { reports: [big('r1', 1), big('r2', 2), big('r3', 3)], latest_posted_at: '2026-11-13T18:00:00.000Z' },
    })
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const prep = writeText.mock.calls[0][0] as string
    expect(prep).toContain('1 older report left out for length')
    expect(prep).not.toContain('<report id="r1"')
    expect(stampOf(prep).report_ids).toEqual(['r1', 'r2', 'r3'])
    // No notes here, so the no-new-notes notice comes first in the same message.
    expect(await screen.findByText(new RegExp(copy.brief.copyPrepReports(3)))).toBeTruthy()
  })

  it('uses the singular for one report and shows it after the no-new-notes notice', async () => {
    setAnswers({ reports: { reports: [report('r1')], latest_posted_at: '2026-11-14T18:00:00.000Z' } })
    await clickCopyPrep()
    const notice = await screen.findByText(new RegExp(copy.brief.copyPrepReports(1)))
    // With reports, the prep is not "only the brief as it stands", so the
    // no-new-notes notice drops that clause.
    expect(notice.textContent).toBe(
      'Prep copied. There are no new notes since the brief was last curated. Includes 1 build report from Code.'
    )
    expect(notice.textContent).not.toContain('carries only the brief')
    expect(copy.brief.copyPrepNoNewNotesWithReports).toBe(
      'Prep copied. There are no new notes since the brief was last curated.'
    )
  })

  it('says nothing about reports when there are none, and stamps an empty list', async () => {
    setAnswers({ reports: { reports: [], latest_posted_at: null } })
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const prep = writeText.mock.calls[0][0] as string
    expect(stampOf(prep).report_ids).toEqual([])
    expect(prep).toContain('No new build report since the brief was last curated.')
    const notice = await screen.findByText(copy.brief.copyPrepNoNewNotes)
    expect(notice.textContent).not.toContain('build report')
  })

  it('writes nothing to the clipboard when the reports cannot be loaded', async () => {
    setAnswers({ reports: null })
    await clickCopyPrep()
    expect(await screen.findByText(copy.brief.copyPrepReportsFailed)).toBeTruthy()
    expect(writeText).not.toHaveBeenCalled()
  })
})

// The session count comes from the page's sessions query. A copy made while
// that query has no data used to print "Sessions so far: 0" on a project with
// 26 conversations (2026-11-21).
describe('Brief tab: copy next-convo prep, session count', () => {
  const noReports = { reports: [], latest_posted_at: null }
  const twoSessions = [
    { id: 's1', project_id: 'p1', status: 'completed', created_at: '2026-11-10T10:00:00.000Z' },
    { id: 's2', project_id: 'p1', status: 'active', created_at: '2026-11-12T10:00:00.000Z' },
  ]

  it('prints the count from the loaded sessions', async () => {
    setAnswers({ reports: noReports })
    answers['/api/sessions'] = twoSessions
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect(writeText.mock.calls[0][0]).toContain('Sessions so far: 2')
  })

  it('reads the sessions itself when the page has none loaded', async () => {
    setAnswers({ reports: noReports })
    // The page's own query fails; the read made by the copy succeeds.
    let calls = 0
    answers['/api/sessions'] = () => (++calls === 1 ? null : twoSessions)
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const prep = writeText.mock.calls[0][0] as string
    expect(prep).toContain('Sessions so far: 2')
  })

  it('leaves the line out when the sessions cannot be read, and never prints 0 for it', async () => {
    setAnswers({ reports: noReports })
    answers['/api/sessions'] = null
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const prep = writeText.mock.calls[0][0] as string
    expect(prep).not.toContain('Sessions so far')
    expect(prep).toContain('Title: Cafe')
  })
})

// "Copy what's new": the same reads, stamp and notices as Copy prep, a shorter text.
describe("Brief tab: copy what's new", () => {
  const aNote = {
    id: 'n1',
    created_at: '2026-11-14T10:00:00.000Z',
    text: 'A note',
    decisions: [],
    risks_added: [],
    risks_resolved: [],
    lock_reversals: [],
  }
  const noReports = { reports: [], latest_posted_at: null }

  // setAnswers, and the last import produced the brief the page shows (v3),
  // so the brief_moved guard is quiet unless a test changes it.
  // pastedVersion null = the project has no payload_pasted_version at all
  // (an explicit undefined argument would fall back to the default 3).
  function setWhatsNewAnswers(
    a: Parameters<typeof setAnswers>[0],
    pastedVersion: number | null = 3
  ) {
    setAnswers(a)
    if (pastedVersion !== null) {
      answers['/api/projects'] = {
        ...(answers['/api/projects'] as object),
        payload_pasted_version: pastedVersion,
      }
    }
  }

  function renderView() {
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <BuilderProjectView projectId="p1" />
      </QueryClientProvider>
    )
  }
  const whatsNewButton = async () =>
    (await screen.findByRole('button', { name: /Copy what's new/ })) as HTMLButtonElement
  const prepCopiedPatches = () =>
    apiFetch.mock.calls.filter(([url, init]) => {
      const opts = init as RequestInit | undefined
      return (
        url.startsWith('/api/projects') &&
        opts?.method === 'PATCH' &&
        String(opts.body).includes('prep_copied_at')
      )
    })

  it('copies the header, notes, build status and stamp, without the instructions or the brief, and stamps Prep copied', async () => {
    setWhatsNewAnswers({
      reports: { reports: [report('r1')], latest_posted_at: '2026-11-14T18:00:00.000Z' },
      notes: [aNote],
    })
    renderView()
    const button = await whatsNewButton()
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    const text = writeText.mock.calls[0][0] as string
    expect(text.startsWith("WHAT'S NEW SINCE THE LAST IMPORT")).toBe(true)
    expect(text).toContain('Title: Cafe')
    expect(text).toContain('<current_brief version="3">')
    expect(text).toContain('<note id="n1"')
    expect(text).toContain('<report id="r1"')
    expect(stampOf(text)).toEqual({ brief_version: 3, note_ids: ['n1'], report_ids: ['r1'] })
    expect(text).not.toContain('NEXT-CONVO PREP')
    expect(text).not.toContain('Orders are slow')
    expect(text).not.toContain('Sessions so far')
    await waitFor(() => expect(prepCopiedPatches()).toHaveLength(1))
    expect(await screen.findByText(new RegExp(copy.brief.copyPrepReports(1)))).toBeTruthy()
  })

  it('is off with the nothing-new line when there is no note and no report', async () => {
    setWhatsNewAnswers({ reports: noReports })
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.nothing_new)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('is off with the brief-changed line when the brief is not the version the last import produced', async () => {
    setWhatsNewAnswers({ reports: noReports, notes: [aNote] }, 2)
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.brief_moved)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('is off with the brief-changed line when nothing was ever pasted', async () => {
    setWhatsNewAnswers({ reports: noReports, notes: [aNote] }, null)
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.brief_moved)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('copies nothing and stamps nothing when the brief moved between page load and click', async () => {
    setWhatsNewAnswers({ reports: noReports })
    // The page reads v3, which the last import produced. By the click a note
    // has contested a lock and the brief is v4: the fresh reads say so.
    let briefCalls = 0
    answers['/api/briefs'] = () => ({
      version: ++briefCalls === 1 ? 3 : 4,
      content: { problem: 'Orders are slow' },
    })
    let noteCalls = 0
    answers['/api/briefs/notes'] = () => ({
      brief_id: 'b1',
      brief_version: ++noteCalls === 1 ? 3 : 4,
      notes: [aNote],
    })
    renderView()
    const button = await whatsNewButton()
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    // The line shows as the notice and, once the caches refresh, under the button too.
    expect(
      (await screen.findAllByText(copy.brief.whatsNewBlocked.brief_moved)).length
    ).toBeGreaterThan(0)
    expect(writeText).not.toHaveBeenCalled()
    expect(prepCopiedPatches()).toHaveLength(0)
  })

  it('is off and asks for the full prep when the brief is over budget', async () => {
    setWhatsNewAnswers({ reports: noReports, notes: [aNote] })
    answers['/api/briefs'] = { version: 3, content: { problem: 'x'.repeat(20001) } }
    renderView()
    expect(await screen.findByText(copy.brief.whatsNewBlocked.over_budget)).toBeTruthy()
    expect((await whatsNewButton()).disabled).toBe(true)
  })

  it('copies nothing and stamps nothing when the fresh read finds nothing new', async () => {
    setWhatsNewAnswers({ reports: noReports })
    // The page's query sees a note; the read made by the click finds it folded.
    let calls = 0
    answers['/api/briefs/notes'] = () => ({
      brief_id: 'b1',
      brief_version: 3,
      notes: ++calls === 1 ? [aNote] : [],
    })
    renderView()
    const button = await whatsNewButton()
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)
    // The line shows as the notice and, once the caches refresh, under the button too.
    expect(
      (await screen.findAllByText(copy.brief.whatsNewBlocked.nothing_new)).length
    ).toBeGreaterThan(0)
    expect(writeText).not.toHaveBeenCalled()
    expect(prepCopiedPatches()).toHaveLength(0)
  })

  it('leaves Copy prep copying the whole prep', async () => {
    setAnswers({ reports: noReports, notes: [aNote] })
    await clickCopyPrep()
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
    expect((writeText.mock.calls[0][0] as string).startsWith('NEXT-CONVO PREP')).toBe(true)
  })
})
