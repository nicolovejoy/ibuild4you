import { copy } from '@/lib/copy'
import { briefModelSnapshot } from '@/lib/agent/model-choices'
import { welcomeToPost } from '@/lib/sessions/welcome'
import { isArchivedSession } from '@/lib/sessions/active'
import { makerAnsweredWelcome, type ReplyCheckMessage } from '@/lib/sessions/maker-replied'

// Starts a new conversation on a project: completes the active ones, snapshots
// the agent config onto the new session and posts the opening welcome. Shared by
// POST /api/sessions and the round approval. The caller has already checked the
// role; the result says what to send back, and the route maps it 1:1 to a JSON
// response.

export type StartSessionResult =
  // welcomePosted: whether the new conversation opens with a welcome message
  // (the builder's, or the default on a first conversation). For the round
  // approval's log; it is not part of the body the route answers with.
  | { ok: true; status: 201; body: Record<string, unknown>; welcomePosted: boolean }
  | { ok: false; status: 404; body: Record<string, unknown> }

export async function startSession(
  db: FirebaseFirestore.Firestore,
  projectId: string,
  now: string = new Date().toISOString()
): Promise<StartSessionResult> {
  const projectDoc = await db.collection('projects').doc(projectId).get()
  if (!projectDoc.exists) {
    return { ok: false, status: 404, body: { error: 'Not found' } }
  }

  const projectData = projectDoc.data()!

  // Is this the project's first session? The first session always opens with a
  // welcome (the default copy if none is set). On session 2+ the maker is
  // returning: a welcome the builder wrote for this round is posted word for
  // word, otherwise Sam greets via kickoff instead of replaying an old opener
  // (#70). See lib/sessions/welcome.ts.
  const existingSessions = await db
    .collection('sessions')
    .where('project_id', '==', projectId)
    .get()
  // Archived conversations don't count: after an admin reset-to-fresh (#105) the
  // next session is a genuine first session (gets the welcome) and #1.
  const liveCount = existingSessions.docs.filter((d) => !isArchivedSession(d.data())).length
  const isFirstSession = liveCount === 0
  // The new session's ordinal = live count + 1. Denormalized onto the
  // project below so the maker-reminders cron + outbound copy can show
  // "conversation (#n)" without an extra query (#21).
  const sessionNumber = liveCount + 1

  // Mark any existing active sessions as completed
  const activeSessions = await db
    .collection('sessions')
    .where('project_id', '==', projectId)
    .where('status', '==', 'active')
    .get()

  const batch = db.batch()
  for (const doc of activeSessions.docs) {
    batch.update(doc.ref, { status: 'completed', updated_at: now })
  }

  // Snapshot agent config from project onto the new session
  const sessionData: Record<string, unknown> = {
    project_id: projectId,
    status: 'active',
    created_at: now,
    updated_at: now,
  }
  const configFields = [
    'session_mode',
    'seed_questions',
    'builder_directives',
    'welcome_message',
    'identity',
  ] as const
  for (const field of configFields) {
    if (projectData[field] !== undefined) {
      sessionData[field] = projectData[field]
    }
  }
  // The brief's model choice, frozen for this conversation (null = Default).
  sessionData.agent_model = briefModelSnapshot(projectData)

  const docRef = db.collection('sessions').doc()
  batch.set(docRef, sessionData)

  // Denormalize the latest session timestamp onto the project so the
  // maker-reminders cron can anchor its cadence on the newest session
  // without an extra query. (The dashboard's enrich-projects computes this
  // read-time; the cron reads the persisted field.) A new conversation also
  // ends a "maker is waiting" state: the maker came back to an answered
  // conversation and got the canned greeting, and an import does not go into
  // an answered conversation, so it cannot clear the flag there.
  batch.update(projectDoc.ref, {
    latest_session_created_at: now,
    maker_waiting_since: null,
    session_count: sessionNumber,
    updated_at: now,
  })

  // A session being completed here whose welcome the maker has not answered
  // has not "used" it (#214): an import posts the new welcome into the open
  // session, then the builder clicks Start. Without this the welcome would be
  // stranded in a completed session and the new one would open empty. The
  // welcome is the one an import posted, else the start of the conversation
  // (makerAnsweredWelcome in maker-replied.ts). One query per active session (normally one); it reads
  // all its messages, normally tens of documents.
  const unusedSessionIds = new Set<string>()
  for (const doc of activeSessions.docs) {
    const msgSnap = await db.collection('messages').where('session_id', '==', doc.id).get()
    const rows = msgSnap.docs.map((d) => d.data() as ReplyCheckMessage)
    // A maker who answered by email has used the welcome too.
    const makerEmail = {
      at: projectData.last_maker_email_at as string | null | undefined,
      sessionStart: doc.data().created_at as string | undefined,
    }
    if (!makerAnsweredWelcome(rows, makerEmail)) unusedSessionIds.add(doc.id)
  }

  // Open the conversation with the builder's welcome, word for word: always on
  // the first session (default copy if none is set), and on a return session
  // only when the welcome is new for this round. Archived sessions count as
  // "earlier" too, so a reset brief doesn't replay a welcome it already used.
  const builderWelcome = welcomeToPost({
    isFirstSession,
    welcome: projectData.welcome_message as string | undefined,
    earlierWelcomes: existingSessions.docs
      .filter((d) => !unusedSessionIds.has(d.id))
      .map((d) => d.data().welcome_message as string | undefined),
  })
  const welcomeMessage =
    builderWelcome ??
    (isFirstSession ? copy.chat.defaultWelcomeMessage(projectData.title as string) : null)
  if (welcomeMessage) {
    const msgRef = db.collection('messages').doc()
    batch.set(msgRef, {
      session_id: docRef.id,
      role: 'agent',
      content: welcomeMessage,
      created_at: now,
      updated_at: now,
    })
  }

  await batch.commit()

  // session_number: the new conversation's ordinal, for the round approval's result.
  return {
    ok: true,
    status: 201,
    body: { id: docRef.id, ...sessionData, session_number: sessionNumber },
    welcomePosted: Boolean(welcomeMessage),
  }
}
