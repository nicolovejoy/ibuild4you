import type { ReactNode } from 'react'
import { BRIEF_CHAR_BUDGET } from '@/lib/agent/brief-size'
import { copy } from '@/lib/copy'
import type { AskedFor, RewriteCountKey, RoundDraft } from '@/lib/rounds/types'

const t = copy.rounds.page.sections
const approval = copy.rounds.approval

// What the page reads of a draft: the API may lack any field of an old one.
type SectionsDraft = Partial<RoundDraft>

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
}

function nonBlank(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

// The payload is parsed once; a payload that does not parse gives nothing.
function parsePayload(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'string') return {}
  try {
    const parsed: unknown = JSON.parse(payload)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // no welcome and no settings from it
  }
  return {}
}

// A native <details> with no `open` prop: it starts closed, and React never
// closes one the reader (or the fragment effect) opened.
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <details id={id} className="bg-white rounded-lg border border-gray-200 text-sm">
      <summary className="cursor-pointer px-4 py-2 font-medium text-brand-charcoal">
        {title}
      </summary>
      <div className="px-4 pb-4 space-y-3 text-brand-charcoal">{children}</div>
    </details>
  )
}

function Labelled({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null
  return (
    <div>
      <p className="font-medium">{label}</p>
      <ul className="list-disc pl-5">
        {items.map((item, i) => (
          <li key={i} className="whitespace-pre-wrap">
            {item}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function RoundSections({
  draft,
  draftId,
  makerName,
}: {
  draft: SectionsDraft
  draftId: string
  makerName: string
}) {
  const askedFor: Partial<AskedFor> = draft.asked_for ?? {}
  const asked = (key: keyof AskedFor) => (
    <Labelled label={approval.askedLabels[key]} items={askedFor[key] ?? []} />
  )
  const has = (...keys: (keyof AskedFor)[]) => keys.some((k) => (askedFor[k] ?? []).length > 0)

  const payload = parsePayload(draft.payload)
  const welcome = nonBlank(payload.welcome_message)
  const sessionMode = nonBlank(payload.session_mode)
  const seedQuestions = stringList(payload.seed_questions)
  const directives = stringList(payload.builder_directives)
  const context = nonBlank(payload.context)
  const warnings = draft.warnings ?? []
  const previewLines = draft.preview_lines ?? []
  const contested = draft.contested_topics ?? []
  const locksRestored = draft.rewrite?.locks_restored ?? []
  const concerns = (draft.curator_notes?.concerns ?? []).filter(
    (c) => typeof c === 'string' && c.trim() !== ''
  )
  const memoryUpdates = draft.memory_updates ?? []
  const memoryRefused = draft.memory_refused ?? []
  const { rewrite, next_step: nextStep, stamp } = draft

  // A draft stored before risks_dropped existed has its settled risks shown as
  // removed on top, so they are not listed here again.
  const showSettled = 'risks_dropped' in askedFor

  const showDecisions = has('new_decisions', 'revised_decisions', 'decisions_dropped')
  const showRisks = has('new_risks', 'risks_reassigned') || (showSettled && has('risks_settled'))
  const showQueued = has(
    'new_queued',
    'new_features',
    'features_dropped',
    'shipped_added',
    'shipped_removed',
    'fields_replaced'
  )
  const showSettings =
    sessionMode !== null ||
    seedQuestions.length > 0 ||
    directives.length > 0 ||
    context !== null ||
    warnings.length > 0 ||
    previewLines.length > 0 ||
    contested.length > 0 ||
    locksRestored.length > 0
  const showMemory = memoryUpdates.length > 0 || memoryRefused.length > 0
  const showProvenance = !!nextStep || !!rewrite || !!stamp

  return (
    <>
      {showDecisions && (
        <Section id="decisions" title={t.decisions}>
          {asked('new_decisions')}
          {asked('revised_decisions')}
          {asked('decisions_dropped')}
        </Section>
      )}
      {showRisks && (
        <Section id="risks" title={t.risks}>
          {asked('new_risks')}
          {asked('risks_reassigned')}
          {showSettled && asked('risks_settled')}
        </Section>
      )}
      {showQueued && (
        <Section id="queued" title={t.queued}>
          {asked('new_queued')}
          {asked('new_features')}
          {asked('features_dropped')}
          {asked('shipped_added')}
          {asked('shipped_removed')}
          {asked('fields_replaced')}
        </Section>
      )}
      {welcome && (
        <Section id="welcome" title={t.welcome}>
          <p className="font-medium">{approval.welcomeHeading(makerName, null)}</p>
          <p className="whitespace-pre-wrap">{welcome}</p>
        </Section>
      )}
      {showSettings && (
        <Section id="settings" title={t.settings}>
          {sessionMode && <p>{approval.sessionMode(sessionMode)}</p>}
          <Labelled label={approval.seedQuestions} items={seedQuestions} />
          <Labelled label={approval.directives} items={directives} />
          {context && (
            <div>
              <p className="font-medium">{approval.context}</p>
              <p className="whitespace-pre-wrap">{context.trim()}</p>
            </div>
          )}
          <Labelled label={approval.importWarnings} items={warnings} />
          <Labelled label={approval.pasteBoxLine} items={previewLines} />
          {contested.length > 0 && <p>{approval.contested(contested)}</p>}
          {locksRestored.length > 0 && <p>{approval.rewriteLocksRestored(locksRestored)}</p>}
        </Section>
      )}
      {concerns.length > 0 && (
        <Section id="concerns" title={t.concerns(concerns.length)}>
          <ul className="list-disc pl-5">
            {concerns.map((c, i) => (
              <li key={i} className="whitespace-pre-wrap">
                {c}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {showMemory && (
        <Section id="memory" title={t.memory}>
          {memoryUpdates.length > 0 && (
            <>
              <p>{approval.memoryRewritten(memoryUpdates.map((u) => u.file))}</p>
              {memoryUpdates.map((u) => (
                <div key={u.file}>
                  <p className="font-bold">{u.file}</p>
                  <p className="whitespace-pre-wrap">{u.text}</p>
                </div>
              ))}
            </>
          )}
          <Labelled
            label={approval.memoryRefused}
            items={memoryRefused.map((r) =>
              approval.memoryRefusedItem(r.file, approval.memoryRefusalReason[r.reason])
            )}
          />
        </Section>
      )}
      {showProvenance && (
        <Section id="provenance" title={t.provenance}>
          {nextStep && (
            <p>
              {rewrite
                ? approval.firstLineRewrite(nextStep.kind, nextStep.conversation_number, makerName)
                : approval.firstLine(nextStep.kind, nextStep.conversation_number, makerName)}
            </p>
          )}
          {rewrite && (
            <>
              <p>
                {approval.rewriteSize(rewrite.size_before, rewrite.size_after, BRIEF_CHAR_BUDGET)}
              </p>
              <p>
                {approval.rewriteCounts(
                  (Object.keys(approval.rewriteCountLabels) as RewriteCountKey[]).map(
                    (key) =>
                      `${approval.rewriteCountLabels[key]} ${rewrite.counts[key].before} to ${rewrite.counts[key].after}`
                  )
                )}
              </p>
            </>
          )}
          {stamp && (
            <p>
              {approval.footer(
                stamp.brief_version,
                (stamp.note_ids ?? []).length,
                (stamp.report_ids ?? []).length,
                draft.cost_usd ?? 0,
                draftId
              )}
            </p>
          )}
        </Section>
      )}
    </>
  )
}
