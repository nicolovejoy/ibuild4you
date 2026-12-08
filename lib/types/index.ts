import type { Locale } from '@/lib/locale'
import type { BuildReportBody } from '@/lib/build-status/report'
// Base entity type — all Firestore documents extend this
export interface BaseEntity {
  id: string
  created_at: string
  updated_at: string
}

// Project membership roles — access tier; each level includes everything below
export type MemberRole = 'owner' | 'builder' | 'apprentice' | 'maker'

// Brief role — what a person is *doing* in a specific brief (RAAC vocabulary).
// Distinct from MemberRole, which is the access tier. Today they overlap
// (maker→originator, builder→reviewer, apprentice→contributor) but they're
// conceptually separate axes; this field separates them in the data model.
export type BriefRole = 'originator' | 'contributor' | 'reviewer'

// Member summary returned by GET /api/projects/[id]/members (Roles panel).
export interface ProjectMemberSummary {
  id: string
  email: string
  display_name: string
  role: MemberRole | null
  brief_role: BriefRole | null
  added_by: string | null
  created_at: string | null
  removed_at: string | null // when this member was moved out of the brief (#106); null = active
  also_signs_in_as: string | null // the row's one second address (#306); null = none
}

// System-level roles — platform-wide capabilities (not project-scoped)
export type SystemRole = 'admin' | 'support'

// Projects collection — one per maker engagement.
// UI-LEVEL NAMING: this construct is called "brief" in user-facing copy
// (dashboard, modals, share text). The data model + API + routes keep the
// `project` / `projects` name to avoid a sweeping rename. When in doubt,
// "Project" in code === "Brief" in UI.
// Data of this shape is stored on the device (lib/query/persist.ts). Bump
// PERSIST_BUSTER when a change would make an old stored list render wrong.
export interface Project extends BaseEntity {
  requester_id: string
  title: string
  status: 'active' | 'paused' | 'completed'
  context?: string // admin-provided context about the project/maker
  requester_email?: string // email of the intended maker (for sharing)
  requester_first_name?: string
  requester_last_name?: string
  shared_at?: string // when the project was shared with the maker
  // The builder's latest reminder to the maker, emailed by the app (the email
  // route writes it, for kinds reminder and nudge) or copied by the builder
  // (PATCH /api/projects writes it). It is the newer of the two. Server-written
  // together with the three fields below.
  last_nudged_at?: string
  // 'email' = the app sent it, 'copy' = the builder copied the text. null or
  // missing = recorded before 2026-11-23.
  last_nudged_method?: 'email' | 'copy' | null
  // The addresses the last email actually went to. A copy does not touch it, so
  // it always describes the last email.
  last_nudged_to?: string[] | null
  // When the last reminder email was sent (kinds reminder and nudge). A copy does
  // not touch it. Missing on projects stamped before this field existed; the
  // reminder line then falls back to last_nudged_at when the method is 'email'.
  last_nudge_emailed_at?: string
  prep_copied_at?: string // when the builder last copied the prep prompt (client-set, UTC ISO)
  payload_pasted_at?: string // when the builder last pasted a brief payload (client-set, UTC ISO)
  maker_waiting_since?: string | null // set when the maker greeted/spoke into an unqueued session (#214); cleared by an import into that conversation, by the maker's next turn, or when the next conversation starts
  payload_pasted_version?: number // brief version that last paste produced (client-set, from the PUT /api/briefs result)
  welcome_message?: string // admin-reviewed welcome message for the maker
  nudge_message?: string // builder-authored outbound nudge; used verbatim when set
  // AI-prepped "next session" handoff (slice 2). Written only by /prep/generate,
  // never the client PATCH. nudge_message override still wins over prep_nudge.
  prep_nudge?: string // AI-drafted nudge body (no link); default when no override
  prep_focus?: string // AI one-line builder focus summary for the dispatch card
  prep_config_hash?: string // fingerprint of the inputs prep_* was generated from
  prep_generated_at?: string // ISO timestamp of the last successful prep generation
  seed_questions?: string[] // ordered questions the agent should weave in early
  builder_directives?: string[] // things agent should actively push toward
  session_mode?: 'discover' | 'converge' // current operating mode (default: discover)
  slug?: string // URL-friendly identifier derived from title
  // Project email address (email-in): the builder keeps it on CC, mail from
  // members becomes brief notes. Minted by POST /api/projects/email-in.
  email_in_address?: string
  last_email_at?: string // ISO timestamp of the last accepted mail
  // Counts of mail turned away, plus when it last happened. No message
  // content; the only address kept is the last sender that failed auth.
  email_in_dropped?: {
    not_member?: number
    auth_failed?: number
    over_limit?: number
    last_at?: string
    last_auth_failed_from?: string
  }
  identity?: string // custom agent identity/persona (overrides default)
  github_repo?: string // "owner/name" — the brief's codebase, for sibling decisions (#142)
  // Language the maker is addressed in (agent replies, outbound copy, link
  // previews). Absent = English. The brief content itself stays English.
  language?: Locale
  // Link previews show the brief title unless this is true (then the anonymous
  // colour/glyph/code card). Previews are public to anyone holding the link.
  hide_title_in_previews?: boolean
  // The builder's chosen chat model for this brief (#189). null/absent = Default (env).
  model?: string | null
  // Debounced maker-activity notifications — cron at /api/cron/notify reads these
  notify_after?: string | null // ISO timestamp; cron sends email once this passes
  notify_pending_since?: string | null // ISO timestamp of first unnotified maker message
  notify_last_sent_at?: string | null // ISO timestamp of last notification email
  // Auto-reminder cron (/api/cron/maker-reminders, daily). Only `=== true` opts in.
  // Set to `true` automatically on project creation; existing projects stay opt-out
  // until a builder flips the Setup-tab toggle. Maker messaging resets count + ts.
  auto_reminders_enabled?: boolean
  reminders_sent_count?: number
  last_reminder_sent_at?: string | null
  // When the cron last sent an automatic reminder. Unlike last_reminder_sent_at
  // (nulled by every maker message), nothing clears it; the builder's reminder
  // line reads it.
  last_auto_reminder_at?: string | null
  // Written by the notify cron's note writer (app/api/cron/notify, #229; the
  // field names predate it). The error is cleared on the next successful note;
  // the Brief tab shows it until then.
  brief_regen_failures?: number
  brief_regen_last_error?: string | null
  brief_regen_last_error_at?: string | null
  // #229: created_at of the newest message any brief note has covered.
  notes_through_at?: string | null
  // received_at of the latest stored email from a maker (email-in); written by storeProjectEmail,
  // read through makerAnsweredAt (lib/projects/maker-answered.ts)
  last_maker_email_at?: string | null
  // The pending round draft of this brief (round_drafts doc id), or null/missing
  // when none waits. Written by the round-draft code only.
  round_draft_pending_id?: string | null
  // The per-brief switch: true lets the daily cron draft this brief's rounds.
  // Missing or false means drafts come only from "Draft the round now".
  round_autodraft?: boolean
  // Enriched by GET /api/projects
  session_count?: number
  last_message_at?: string | null
  last_message_by?: string | null
  last_maker_message_at?: string | null
  last_builder_activity_at?: string
  latest_session_created_at?: string | null
  brief_version?: number | null
  brief_updated_at?: string | null
  brief_decision_count?: number | null
  brief_feature_count?: number | null
  brief_maker_question_count?: number | null
  thumbs_down_count?: number // Sam's replies the maker gave a 👎 (kept by PATCH/DELETE /api/messages)
  viewer_role?: MemberRole | 'admin' | null
  viewer_brief_role?: BriefRole | null // viewer's stored brief_role (chrome badges)
  viewer_archived?: boolean // whether the viewer archived this brief (per-viewer, from their membership)
  has_active_session?: boolean
}

// Sessions collection — each conversation between requester and agent
export interface Session extends BaseEntity {
  project_id: string
  status: 'active' | 'completed' | 'archived' // 'archived' = reversibly hidden (admin Brief-doctor, #105)
  archived_at?: string | null
  last_kickoff_at?: string // when the agent last greeted this session via kickoff (#214)
  unqueued_notified_at?: string // when the builder was last told the maker is waiting with nothing queued (#214)
  summary?: string
  // Agent config snapshot — captured when session is created
  session_mode?: 'discover' | 'converge'
  seed_questions?: string[]
  builder_directives?: string[]
  welcome_message?: string
  identity?: string
  // The brief's model choice snapshotted at creation (#189); null = Default.
  // Distinct from `model` below, which records the model that actually answered.
  agent_model?: string | null
  // Usage tracking — accumulated across all exchanges in the session
  model?: string
  token_usage_input?: number
  token_usage_output?: number
  // Accumulated list-price cost estimate (USD). Computed from full usage incl.
  // cache tokens, so it stays accurate even though the token totals above are
  // the uncached remainder. See lib/observability/session-cost.ts.
  token_cost_usd?: number
}

// Messages collection — individual messages within a session
export interface Message extends BaseEntity {
  session_id: string
  role: 'user' | 'agent'
  content: string
  sender_email?: string // who sent this message (for user messages)
  sender_display_name?: string // cached display name at write time
  file_ids?: string[] // attached file IDs
  // 'unqueued_greeting' = canned "nothing queued" greeting, not model output (#214)
  // 'welcome' = a builder welcome an import posted into an open conversation (Project 5)
  kind?: 'unqueued_greeting' | 'welcome'
  sender_side?: 'builder' // an owner/builder turn or Sam's reply to it; kickoff ignores these (#254)
  rating?: 'up' | 'down' | null // maker's 👍/👎 on an agent message (#130)
  rating_reason?: string | null // maker's optional "what was off?" on a 👎
}

// Files collection — uploaded files and artifacts within a project.
// "Artifacts" (#83) evolve this collection in place: additive optional fields,
// no migration. A legacy upload has none of them and keeps working.
export interface ProjectFile extends BaseEntity {
  project_id: string
  session_id?: string
  filename: string
  // Bytes-backed fields — present for uploaded/agent artifacts, absent for
  // linked artifacts (which point at an external URL, no S3 object).
  content_type?: string
  size_bytes?: number
  storage_path?: string
  uploaded_by_email: string
  uploaded_by_uid: string
  uploaded_by_name?: string // cached display name at write time
  // Phase 2 upload flow: 'pending' until the client confirms direct-to-S3
  // upload completed, then 'ready'. Files written before this field existed
  // are treated as ready by the UI.
  status?: 'pending' | 'ready'
  // Flat folder assignment (#23b). Absent/null = unfiled.
  folder_id?: string | null
  // --- Artifacts (#83), all additive/optional ---
  // Where the artifact came from. Absent = 'uploaded' (legacy).
  source?: 'uploaded' | 'agent' | 'linked'
  // Linked artifacts only: the external URL. Such docs have no storage_path.
  url?: string
  // One-line human- or agent-written note. Feeds agent context + the MCP reader.
  description?: string
  // Load-bearing artifact — sorts first, named in the agent prompt (#83 Phase B).
  pinned?: boolean
  // Coarse attribution (#43-lite).
  created_by_role?: 'maker' | 'builder' | 'agent'
}

// File folders collection — flat, per-project organization for files (#23b).
// Purely organizational: deleting a folder moves its files back to unfiled.
export interface FileFolder extends BaseEntity {
  project_id: string
  name: string
  created_by_email?: string
}

// Briefs collection — the living brief for a project
// #194: who produced a brief version. Archived versions carry the source that
// produced THEM, so the history reads "v3 — regen", "v4 — paste".
export type BriefSource = 'create' | 'paste' | 'regen' | 'restore' | 'note'

export interface Brief extends BaseEntity {
  project_id: string
  version: number
  content: BriefContent
  source?: BriefSource // absent on briefs written before #194
}

// One archived brief version (briefs/{id}/versions/{version}).
export interface BriefVersion {
  version: number
  content: BriefContent
  updated_at: string
  source: BriefSource | null
  archived_at: string
}

// Reviews collection — builder annotations on a brief
export interface Review extends BaseEntity {
  brief_id: string
  project_id: string
  reviewer_id: string
  annotations: ReviewAnnotation[]
}

export interface ReviewAnnotation {
  section: string
  comment: string
  created_at: string
}

// Interest form submissions from the landing page
export interface InterestSubmission extends BaseEntity {
  name: string
  email: string
  how_found: string
  want_to_try: boolean
  what_for: string
}

// A host app that embeds the Loop widget. Document id == slug. Feedback belongs
// to the app, not to a brief. No admin list lives here (created_by is provenance only).
export interface App extends BaseEntity {
  slug: string
  name: string
  github_repo?: string
  feedback_requires_identity?: boolean
  brief_id?: string | null // optional link to a projects doc
  legacy_slugs?: string[] // old widget slugs still accepted (resolve to this app)
  created_by: string
}

// What /api/admin/apps returns: the app plus how the caller reaches it.
export type AppAccess = 'admin' | 'owner' | 'collaborator'
export type AppWithAccess = App & { access: AppAccess }

// One row of an app's admin list (read live from Garm, never stored here).
export interface AppAdmin {
  email: string
  role: 'owner' | 'collaborator' | 'viewer' // Garm lists every role on the app
  created_at?: string
  created_by?: string
}

// Status of an app's Loop read key. Never carries the key or its hash.
export interface ReadKeyStatus {
  exists: boolean
  created_at: string | null
  last_used_at: string | null
}

// Feedback submissions from the FeedbackWidget embedded on client sites.
// projectId on the wire is an app slug (or one of its legacy slugs); widget
// submissions are rejected when it doesn't match an app.
export type FeedbackType = 'bug' | 'idea' | 'other'
// Loop states (#281): open (still needs attention) or closed (dealt with).
// Rows stored before #281 may hold an older value until the backfill; every
// read maps it through normalizeFeedbackStatus (lib/feedback/status.ts).
export type FeedbackStatus = 'open' | 'closed'

export interface Feedback extends BaseEntity {
  project_id: string // app slug (canonical)
  type: FeedbackType
  body: string
  submitter_email: string | null
  submitter_uid: string | null // set only when submitter is signed into ibuild4you
  // #149: true when submitter_email came from a verified host-app identity
  // assertion (not just typed into the widget's email field). Absent/false on
  // rows that predate #149 or are unverified.
  submitter_email_verified?: boolean
  page_url: string
  user_agent: string
  viewport: string
  status: FeedbackStatus
  internal_notes: string | null
  github_issue_url: string | null
  // ISO UTC; set while a to-github call is making the issue, cleared after. A claim under 60 s old makes a second call answer 409 (#281 PR 2).
  github_issue_claim_at?: string | null
  // ISO UTC time the row was archived; null/absent = live. Archived rows are
  // hidden from the inbox list unless asked for (#232).
  archived_at?: string | null
  // Set when a conversation note closed the row; absent on any other close.
  closed_by?: { kind: 'note'; brief_id: string; note_id: string | null }
  // Subcollection: feedback/{id}/replies — see FeedbackReply below.
}

// The `code` on a failed POST /api/admin/feedback/[id]/to-github (#281 PR 2).
export type ToGithubErrorCode =
  | 'not_found'
  | 'unknown_app'
  | 'no_repo'
  | 'bad_repo'
  | 'no_token'
  | 'in_progress'
  | 'github_failed'

// One feedback row as the Loop read API (GET /api/feedback/read) shows it to a
// host app. Never carries an email, user agent, page URL, body or internal note.
export interface ReadItem {
  id: string
  type: FeedbackType
  summary: string // first line of the body, trimmed and capped
  platform: 'ios' | 'android' | 'mac' | 'windows' | 'linux' | 'other'
  created_at: string
  status: FeedbackStatus
  loop_url: string // the row in the Loop admin inbox
  sender: string // "Sender 3fa9" (per-app tag) or "anonymous"
}

// Replies live under feedback/{id}/replies and capture the back-and-forth.
// Inbound mail (Resend webhook) appends `from: 'submitter', via_email: true`
// replies; admin notes added through the dashboard set `from: 'admin'`.
export interface FeedbackReply extends BaseEntity {
  feedback_id: string
  from: 'submitter' | 'admin'
  from_email: string // denormalized for display without lookups
  body: string
  via_email: boolean // true if this reply arrived via inbound mail
}

// An open risk may carry an owner (#220). Helpers live in lib/brief/risks.ts.
export type BriefRiskOwner = 'maker' | 'builder'
export interface BriefRisk {
  text: string
  owner?: BriefRiskOwner
}

// A dated batch of things already built (#219). date is YYYY-MM-DD.
// Helpers live in lib/brief/shipped.ts.
export interface BriefShipped {
  date: string
  items: string[]
}

// Structured brief content sections
export interface BriefContent {
  problem: string
  target_users: string
  features: string[]
  constraints: string
  additional_context: string
  decisions?: BriefDecision[]
  open_risks?: Array<string | BriefRisk> // string = unowned; see lib/brief/risks.ts, #220
  shipped?: BriefShipped[] // #219, omitted when empty
  queued?: string[] // #219: not built yet, omitted when empty
}

// A brief_patch: only what changed in a brief (relay project 4). Applied to the
// live brief by lib/brief/patch.ts. Decisions carry topic, decision and locked
// only; provenance is stamped by code after the merge.
export interface BriefPatchDrop {
  decisions?: string[] // topics
  features?: string[] // texts
  open_risks?: string[] // texts
  queued?: string[] // texts
}
export interface BriefPatch {
  problem?: string
  target_users?: string
  constraints?: string
  additional_context?: string
  decisions?: BriefDecision[]
  features?: string[]
  open_risks?: Array<string | BriefRisk>
  shipped?: BriefShipped[]
  queued?: string[]
  drop?: BriefPatchDrop
}
// What a patch did, for the Brief tab. Counts are of entries, not of patch lines.
export interface BriefPatchSummary {
  fields_replaced: string[] // names of the text fields replaced
  decisions_revised: number
  decisions_added: number
  decisions_dropped: number
  features_added: number
  features_dropped: number
  risks_added: number
  risks_changed: number
  risks_dropped: number
  queued_added: number
  queued_dropped: number
  shipped_added: number // items, not batches
}

export interface BriefDecisionContest {
  proposed: string // what the maker wants instead
  reason: string // why, and when they confirmed it
}

export interface BriefContestDismissed {
  proposed: string // the proposal a builder dismissed
  at: string // ISO
}

export interface BriefDecision {
  topic: string // short label ("Data source", "Ticker selection")
  decision: string // what was decided ("Reddit API for user sentiment")
  // Locked = a durable constraint (the build's locked convention / do-not-use
  // list). Survives a stamped ferry-desk paste verbatim (the server restores
  // it, #229) and the agent must reconcile new intake against it rather than
  // silently overwriting. See lib/api/brief-merge.ts (#71).
  locked?: boolean
  // #197: the note writer may *contest* a locked decision (the maker explicitly
  // confirmed a reversal in conversation, #229) but never remove it. Only ever
  // set on a locked decision; cleared by a builder's Accept/Dismiss on the
  // Brief tab (a stamped paste can't clear it).
  contested?: BriefDecisionContest
  // #197: a builder dismissed a contest. Remembered so a later note does not
  // raise the same proposal again.
  // Only on a locked decision. Cleared when the lock is accepted/changed.
  contest_dismissed?: BriefContestDismissed
  // Provenance (#121) — stamped by code (stampDecisionProvenance), never by the
  // model. Session doc id (stable; conversation number is derived at render);
  // null = decided out-of-band (e.g. prep chat → paste). Old decisions without
  // stamps stay unstamped — no backfill.
  decided_in_session?: string | null
  decided_at?: string // ISO timestamp
  // #218: when the decision text changes on an already-stamped topic, the
  // origin above stays and the latest revision is stamped here (code-side,
  // same rules). Only the most recent revision is kept; the full trail is in
  // the brief's version history (#194).
  revised_in_session?: string | null
  revised_at?: string // ISO timestamp
}

// #229: a short per-conversation note under briefs/{id}/notes.
export interface BriefNoteLockReversal {
  topic: string
  proposed: string
  reason: string
}

// A risk a conversation settled. A plain string is the risk's text alone (every
// note written before 2026-11-15); the object adds what the maker decided or
// said that settled it, so the answer is not lost when the risk is dropped.
export interface BriefNoteResolvedRisk {
  text: string
  resolution: string
}

// A Loop report the maker decided on in the conversation a note covers.
// `decision` is the maker's decision in one sentence, English.
export interface BriefNoteReportDecided {
  feedback_id: string
  decision: string
}

// #276: what a note was made from, for its heading.
export type BriefNoteSource = 'chat' | 'email' | 'both'

export interface BriefNote {
  id: string
  session_id: string | null
  created_at: string
  folded_at: string | null
  text: string
  decisions: { topic: string; decision: string }[]
  risks_added: Array<string | BriefRisk>
  risks_resolved: Array<string | BriefNoteResolvedRisk>
  lock_reversals: BriefNoteLockReversal[]
  // Sam's replies the maker gave a 👎 in this stretch, copied by code (not the
  // model). Absent when there were none. Shown to the builder only.
  thumbs_down?: BriefNoteThumbsDown[]
  // Email-in, stamped by code (never the model) on a note that covered emails.
  // email_ids: every project_emails doc the note covered, fully seen ones too.
  // email_sources: one entry per covered email that still had new text, in
  // order, so the Brief tab can say who wrote and when without a second read.
  // email_truncated: set when one email was cut to EMAIL_WINDOW_CHAR_LIMIT.
  email_ids?: string[]
  email_sources?: { from_name: string; from_role: 'maker' | 'builder'; received_at: string }[]
  email_truncated?: boolean
  // #276: what the note's window held. Stamped by code (never the model);
  // absent on notes written before #276. Read it through noteSource().
  made_from?: BriefNoteSource
  // Loop reports the maker decided on and code closed from this note. Absent
  // when none.
  reports_decided?: BriefNoteReportDecided[]
}

export interface BriefNoteThumbsDown {
  excerpt: string
  reason?: string
}

// #229: what a prep payload carries back as `_prep_stamp`.
export interface PrepStamp {
  brief_version: number
  note_ids: string[]
  // Build reports the prep folded in, so a paste can mark them folded.
  report_ids?: string[]
}

// A build report a build repo posted back for a brief. The body shape and its
// validation live in lib/build-status/report.ts (which does not import this
// file, so there is no cycle).
export interface BuildReport extends BuildReportBody {
  id: string
  repo: string
  brief_version_checked: number
  posted_at: string
  folded_at?: string | null
  body_hash: string
}

// An email a project member sent to the project's address (email-in), stored in
// the top-level, server-only project_emails collection. The doc id is
// `<Resend email_id>_<project_id>`, so one email CC'd to two projects is stored
// once for each and a retried webhook never duplicates.
export interface ProjectEmail {
  id: string
  project_id: string
  from_email: string // normalized
  from_name: string // the member's display name, else the address's local part
  from_role: 'maker' | 'builder' // stamped by code from the member row
  received_at: string // server time, UTC ISO; this orders the stream
  sent_at: string | null // the Date header when present, for display only
  subject: string
  message_id: string
  text: string // plain text, at most EMAIL_TEXT_MAX characters
  truncated: boolean
  attachments: { filename: string; content_type: string }[] // names only
}
