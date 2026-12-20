import { copy } from '@/lib/copy'
import type { RemovedLine, RoundTop as RoundTopData } from '@/lib/rounds/round-top'

const t = copy.rounds.page
const approval = copy.rounds.approval

function RemovedList({ lines }: { lines: RemovedLine[] }) {
  return (
    <ul className="space-y-2">
      {lines.map((r) => (
        <li key={r.n} id={`removed-${r.n}`}>
          <p>{r.line}</p>
          <p className="text-xs text-gray-500">
            {t.removedKind[r.kind]}: {r.text}
          </p>
        </li>
      ))}
    </ul>
  )
}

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
  // Taken out of the brief, and left out of it (a folded note's open risk).
  const takenOut = top.removed.filter((r) => r.kind !== 'missing')
  const leftOut = top.removed.filter((r) => r.kind === 'missing')
  return (
    <section
      data-testid="round-top"
      className="bg-white rounded-lg border border-gray-200 p-4 text-sm text-brand-charcoal space-y-3"
    >
      {top.summary && <p className="whitespace-pre-wrap">{top.summary}</p>}
      {top.counts && <p>{top.counts}</p>}
      {top.removed.length > 0 && (
        <div id="removed" className="rounded border border-amber-300 p-3 space-y-2">
          {takenOut.length > 0 && (
            <>
              <p className="font-medium">
                {withReasons ? t.removedHeadingReasons : t.removedHeading}
              </p>
              <RemovedList lines={takenOut} />
            </>
          )}
          {leftOut.length > 0 && (
            <>
              <p id="missing" className="font-medium">
                {t.missingHeading}
              </p>
              <RemovedList lines={leftOut} />
            </>
          )}
        </div>
      )}
      {top.concernCount > 0 && top.firstConcern && (
        <p>{approval.concernsLine(top.concernCount, top.firstConcern)}</p>
      )}
      {top.firstQuestion && <p>{approval.firstQuestion(makerName, top.firstQuestion)}</p>}
    </section>
  )
}
