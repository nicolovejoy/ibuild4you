import { copy } from '@/lib/copy'
import type { RoundResult } from '@/lib/rounds/types'

const t = copy.rounds.page

const LINK = 'underline text-brand-navy'

// What approving a draft did, one line per step, for the approval page. A
// failed step gets its sentence and a link to where the builder finishes it.
export function RoundResultSummary({ result, slug }: { result: RoundResult; slug: string }) {
  const conversationsHref = `/projects/${slug}?tab=conversations`
  const briefHref = `/projects/${slug}?tab=brief`
  const emailList = result.emailed_to.join(', ')

  const lines: string[] = [t.savedBrief(result.brief_version)]
  let link: { href: string; label: string } | null = null

  if (result.failed_step === 'config') {
    lines.push(t.failedConfig)
    link = { href: briefHref, label: t.openBrief }
  } else if (result.failed_step === 'start') {
    lines.push(t.failedStart)
    link = { href: conversationsHref, label: t.openConversations }
  } else if (result.failed_step === 'email') {
    // The sentence also says the conversation is started, so no started line.
    lines.push(
      result.step === 'remind' || result.session_number === null
        ? t.failedReminder
        : t.failedEmail(result.session_number)
    )
    link = { href: conversationsHref, label: t.openConversations }
  } else if (result.step === 'none') {
    lines.push(t.stepNone)
    link = { href: conversationsHref, label: t.openConversations }
  } else {
    if (result.step === 'start' && result.session_number !== null) {
      lines.push(t.started(result.session_number))
    }
    if (result.suppressed) lines.push(t.emailSuppressed)
    else if (emailList && result.step === 'remind') lines.push(t.reminded(emailList))
    else if (emailList) lines.push(t.emailed(emailList))
  }

  if (result.memory_written.length > 0) lines.push(t.memory(result.memory_written.join(', ')))

  return (
    <div role="status" className="bg-white rounded-lg border border-gray-200 p-4 text-sm space-y-2">
      {lines.map((line) => (
        <p key={line} className="text-brand-charcoal">
          {line}
        </p>
      ))}
      {link && (
        <p>
          <a href={link.href} className={LINK}>
            {link.label}
          </a>
        </p>
      )}
    </div>
  )
}
