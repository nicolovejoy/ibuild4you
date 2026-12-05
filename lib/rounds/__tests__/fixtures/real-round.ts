// A real round, redacted. The shape is the first real `brief_patch` round, made
// by hand on 2026-12-04 and imported on production: the same keys, the same
// number of items in every list, the same owners, the same kinds of text (single
// quotes inside a sentence, "Lv. 1-6" ranges, a welcome in paragraphs with
// numbered steps, a decimal with a unit). Every word of the subject matter is
// invented: the real maker, product, site and method are not here, and must not
// be put back. The ids in the stamp are made up too.
//
// What a by-hand payload does not have and the curator's answer does:
// `summary_for_builder`. What it has and the answer does not: `_payload_type`
// and `_prep_stamp`, which code adds (see lib/rounds/validate.ts).
import type { BriefContent, PrepStamp } from '@/lib/types'

export const realRoundStamp: Required<PrepStamp> = {
  brief_version: 69,
  note_ids: ['fixtureNote0000000001'],
  report_ids: ['fixtureReport00000001'],
}

// The feature, risks and queued item the round drops, as the live brief holds them.
const OLD_FEATURE =
  "Drills (live, admins only): home-page rows 'Drills: Knot Names' (Lv. 1-6) and 'Drills: Rope Coils' (Lv. 1); on-screen rope board with Hide Board; strands the app ties turn grey. Next: Rope Coils Lv. 2-4."
const OLD_RISK_MAKER =
  'Rope Coils Lv. 2-4 without a sensor rope (phone, tablet): tie by tapping the on-screen board, one strand at a time, the coil closing when all its strands are down? Builder default: yes.'
const OLD_RISK_BUILDER =
  "Builder next: Rope Coils Lv. 2 and 3, then Lv. 4 (admins only), on the defaults above. Sign-in emails may land in junk at first. Phone: the edge swipe is the browser's back gesture; a strand over a line break draws as a stub; sensor rope on Android unconfirmed."
const OLD_QUEUED = 'Rope Coils Lv. 2 and 3, then Lv. 4'

// A small live brief that holds what the round drops, plus things it must leave alone.
export const realRoundLiveBrief: BriefContent = {
  problem: 'Scouts forget their knots between meetings.',
  target_users: 'Scouts aged 10 to 14 and their troop leader.',
  features: ['Troop leader page: invite scouts, see who has signed in.', OLD_FEATURE],
  constraints: 'Works in a phone browser; no app store.',
  additional_context: '',
  decisions: [
    {
      topic: 'Who sees new drills',
      decision: 'Admins only until the troop leader has tried them',
      locked: true,
    },
    { topic: 'Scoring', decision: 'Scored at the end of a round, not per knot' },
  ],
  open_risks: [
    { text: OLD_RISK_MAKER, owner: 'maker' },
    { text: OLD_RISK_BUILDER, owner: 'builder' },
    'Videos for the How to tie pages are not recorded yet.',
  ],
  shipped: [{ date: '2026-12-01', items: ['Rope Coils Lv. 1 (admins)'] }],
  queued: [OLD_QUEUED, 'A printable badge sheet'],
}

const NEW_FEATURE =
  "Drills (live, admins only): home-page rows 'Drills: Knot Names' (Lv. 1-6) and 'Drills: Rope Coils' (Lv. 1-3); on-screen rope board with Hide Board; strands the app ties turn grey. Rope Coils Lv. 2-3 tied on a sensor rope or by tapping the on-screen board. Next: Rope Coils Lv. 4."

const NEW_RISKS = [
  {
    text: "Rope Coils Lv. 3 top-row order may be built backwards. Built: 2-4-6 on a long coil with its loop, 2-3-6 on a long coil with its hitch. In the order of his bottom-row list, 'Top 2-4-6 / 2-3-6 / 2-4-6' may mean the opposite. Which is right?",
    owner: 'maker',
  },
  {
    text: 'Rope Coils Lv. 3: whether a long coil gets its loop or its hitch is random per coil. Fine, or a round all one kind, or a set mix?',
    owner: 'maker',
  },
  {
    text: "Rope Coils Lv. 2-3 builder picks to confirm: tapping the on-screen board allowed (phone, tablet); lowest strand number under the coil, others stacked over it; coil to tie bright green; score waits one second after the fifth coil; on a sensor rope a lone strand closes the coil as wrong, a wrong extra strand within about 0.1 s counts with the coil; 'Sensor rope connected' line shown when plugged in; browser asks permission at every level; a wrong coil is tapped on the card to show its strands (no button).",
    owner: 'maker',
  },
  {
    text: "Scouts invited before Robin turned on 'Email them an invite' may never have received a sign-in link; he can re-invite anyone who hasn't signed in from the Troop leader page.",
    owner: 'maker',
  },
  {
    text: "Builder next: Rope Coils Lv. 4 (admins only). Lv. 2-3 not yet tried signed in on production, on a real phone or a real sensor rope. Sign-in emails may land in junk at first. Phone: the edge swipe is the browser's back gesture; a strand over a line break draws as a stub; sensor rope on Android unconfirmed.",
    owner: 'builder',
  },
]

const SHIPPED_ITEMS = [
  'Rope Coils Lv. 2 (admins): five coils with strand numbers, green coil to tie, sensor rope or on-screen board, scored at the end, wrong coils show tied and right strands; rounds saved',
  'Rope Coils Lv. 3 (admins): coils with a middle strand (loop, or loop or hitch on a long coil), three strand numbers',
  'Home-page Drills: Rope Coils row with Lv. 1-3 boxes',
]

// The curator's `submit_round` input for this round.
export const realRoundInput: Record<string, unknown> = {
  brief_patch: {
    features: [NEW_FEATURE],
    open_risks: NEW_RISKS,
    shipped: [{ date: '2026-12-04', items: SHIPPED_ITEMS }],
    queued: ['Rope Coils Lv. 4'],
    drop: {
      features: [OLD_FEATURE],
      open_risks: [OLD_RISK_MAKER, OLD_RISK_BUILDER],
      queued: [OLD_QUEUED],
    },
  },
  welcome_message:
    "Hi Robin, Rope Coils Lv. 2 and Lv. 3 are up. Please reload any open tab at knots.example.com first.\n\nLive now (your account): in the 'Drills: Rope Coils' row on the home page there are now boxes for Lv. 1, Lv. 2 and Lv. 3. In Lv. 2 and Lv. 3 you tie the coils, on a sensor rope or by tapping the on-screen board. About your invite question: scouts who never got an email can be re-invited from the Troop leader page; anyone who hasn't signed in yet has a re-invite option there.\n\nNot built yet: Rope Coils Lv. 4 is next.\n\nPlease try: 1) Tap Lv. 2 in the 'Drills: Rope Coils' row, then Start. Five coils show with strand numbers, the first one green. Tie it on your sensor rope (on your computer) or tap its two strands; the green moves on. After the fifth coil, wait a second for the score and jingle. Wrong coils turn red; tap one to see your strands in red and the right strands in green. 2) Tap Lv. 3, then Start. Each coil now has three strands and three strand numbers. Tie all three strands of the green coil. Please check the top-row strand numbers on the long coils; I have a question about them.",
  summary_for_builder:
    'Robin asked whether scouts who never got an invite can be re-invited. Nothing else new: this round reports Rope Coils Lv. 2 and 3 as live and asks him to confirm the picks made while building them.',
  session_mode: 'converge',
  builder_directives: [
    'First ask how Rope Coils Lv. 2 and Lv. 3 went, on a sensor rope and by tapping. Record his words; ask for photos of anything odd.',
    'Ask: Lv. 3 top row on the long coils. Built: 2-4-6 when the coil adds its loop, 2-3-6 when it adds its hitch. Is that right, or the other way round?',
    'Ask: in Lv. 3, whether a long coil gets its loop or its hitch is random for each coil. Fine, or should a round be all one kind, or a set mix?',
    'Ask: in Knot Names, the strands the app ties turn grey, which lets a scout count the turns on Lv. 2, Lv. 5 and Lv. 6. Keep grey strands at every level, or leave them off at some?',
    'Ask whether his scouts got in. If some never received an invite, he can re-invite them from the Troop leader page.',
    "Then read out the builder's defaults and ask him to confirm or change each: tapping allowed on phone and tablet; lowest strand number under the coil, others over it; coil to tie bright green; score waits a second; Rope Coils use only strands of the set; top row first, bottom row second; the core always whole; at least one short and one long coil per round; Change set steps one set per tap; an off-card strand counts as LINE; new drills admins only until he has tried them.",
    'If time remains: video links for the new How to tie pages; should every round carry more loops, hitches and repeated strands; keep, move or remove the WATCH box.',
    'Do not raise camera input. Close with a short recap.',
  ],
}

// What the fixture is expected to do, for the tests to read.
export const realRoundExpected = {
  oldFeature: OLD_FEATURE,
  newFeature: NEW_FEATURE,
  oldRisks: [OLD_RISK_MAKER, OLD_RISK_BUILDER],
  newRisks: NEW_RISKS,
  oldQueued: OLD_QUEUED,
  shippedItems: SHIPPED_ITEMS,
}
