// An invented shapes game whose brief is over the size budget, and the answer a
// curator in rewrite mode might send for it. No word of a real brief. Sizes are
// built from the budget constants, so a change to the budget moves the fixture.
import { BRIEF_CHAR_BUDGET, BRIEF_WARN_CHARS, briefSizeChars } from '@/lib/agent/brief-size'
import type { BriefContent } from '@/lib/types'

const filler = (n: number) =>
  `Filler feature ${n}: the child drags a shape onto the matching outline and hears a soft pop.`

const liveBase: BriefContent = {
  problem: 'Kids learn shapes',
  target_users: 'Grade 1 pupils',
  features: [],
  constraints: 'Tablets only',
  additional_context: '',
  decisions: [
    { topic: 'Payment', decision: 'Stripe only', locked: true },
    { topic: 'Levels', decision: 'Three levels' },
    { topic: 'Sounds', decision: 'Soft pop on a match' },
  ],
  open_risks: [{ text: 'Who records the sounds?', owner: 'maker' }],
  queued: ['Add a sticker book'],
  shipped: [
    { date: '2026-11-01', items: ['Level one'] },
    { date: '2026-11-08', items: ['Level two'] },
    { date: '2026-11-15', items: ['Level three', 'Sound effects'] },
  ],
}

// Filler features until the brief is past the budget.
const overBudgetFeatures: string[] = []
while (briefSizeChars({ ...liveBase, features: overBudgetFeatures }) <= BRIEF_CHAR_BUDGET) {
  overBudgetFeatures.push(filler(overBudgetFeatures.length + 1))
}

export const overBudgetBrief: BriefContent = { ...liveBase, features: overBudgetFeatures }

// The model's answer: Payment left out, Sounds dropped, the risk without its
// owner, shipped merged into one batch, and fewer features so it fits.
const rewrittenBase = {
  problem: 'Kids learn shapes',
  target_users: 'Grade 1 pupils',
  constraints: 'Tablets only',
  additional_context: '',
  decisions: [{ topic: 'Levels', decision: 'Three levels' }],
  open_risks: ['Who records the sounds?'],
  queued: ['Add a sticker book'],
  shipped: [
    { date: '2026-11-15', items: ['Level one', 'Level two', 'Level three', 'Sound effects'] },
  ],
}

// Filler features while the brief stays under the warning line.
const rewrittenFeatures: string[] = []
while (
  briefSizeChars({
    ...rewrittenBase,
    features: [...rewrittenFeatures, filler(rewrittenFeatures.length + 1)],
  }) < BRIEF_WARN_CHARS
) {
  rewrittenFeatures.push(filler(rewrittenFeatures.length + 1))
}

export const rewrittenBrief: Record<string, unknown> = {
  ...rewrittenBase,
  features: rewrittenFeatures,
}
