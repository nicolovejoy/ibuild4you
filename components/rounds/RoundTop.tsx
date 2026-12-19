import { copy } from '@/lib/copy'
import type { RoundTop as RoundTopData } from '@/lib/rounds/round-top'

const t = copy.rounds.page
const approval = copy.rounds.approval

// The short block the Review page opens with: what the email says, with the
// summary whole and every removed item. Everything goes through React as text,
// so a curator sentence with markup shows as text.
export function RoundTop({
  top,
  withReasons,
  makerName,
}: {
  top: RoundTopData
  // True when at least one removed item carries a curator sentence.
  withReasons: boolean
  makerName: string
}) {
  return (
    <section
      data-testid="round-top"
      className="bg-white rounded-lg border border-gray-200 p-4 text-sm text-brand-charcoal space-y-3"
    >
      {top.summary && <p className="whitespace-pre-wrap">{top.summary}</p>}
      {top.counts && <p>{top.counts}</p>}
      {top.removed.length > 0 && (
        <div id="removed" className="rounded border border-amber-300 p-3 space-y-2">
          <p className="font-medium">{withReasons ? t.removedHeadingReasons : t.removedHeading}</p>
          <ul className="space-y-2">
            {top.removed.map((r) => (
              <li key={r.n} id={`removed-${r.n}`}>
                <p>{r.line}</p>
                <p className="text-xs text-gray-500">
                  {t.removedKind[r.kind]}: {r.text}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {top.concernCount > 0 && top.firstConcern && (
        <p>{approval.concernsLine(top.concernCount, top.firstConcern)}</p>
      )}
      {top.firstQuestion && <p>{approval.firstQuestion(makerName, top.firstQuestion)}</p>}
    </section>
  )
}
