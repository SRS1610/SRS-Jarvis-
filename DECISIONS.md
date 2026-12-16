# Decisions

Every architectural choice in Argus and the reason for it. Section 0 is the plan written before any
code; the numbered records after it were added as each part was built.

## 0. Plan, assumptions and questions (written before coding)

**What is being built.** A private web app for one owner: an animated avatar ("Argus") that talks and
listens, reads the owner's Gmail, Google Calendar, WhatsApp Business and SMS, plans the day, learns
work patterns from metadata, and turns every side effect into a card the owner must confirm.

**Assumptions**

1. One owner, one deployment. There is no tenant model, no sign-up and no roles. Every table carries
   `owner_id` anyway, so the data model would survive a later change of mind.
2. The owner self-hosts with Docker Compose behind their own HTTPS reverse proxy. Google, Meta and
   Twilio webhooks need that public HTTPS URL; without one, Gmail and Calendar fall back to polling.
3. "WhatsApp" means the official WhatsApp Business Cloud API for a business number the owner
   controls. Personal WhatsApp accounts are out of scope, as the brief says.
4. Provider accounts (Google Cloud OAuth client, Meta app, Twilio, Anthropic, ElevenLabs, OpenAI,
   Deepgram) are the owner's. None are available while building, so every provider call is written
   against the documented API and tested with recorded fixtures and fakes; DEMO mode exercises the
   whole product with synthetic data.
5. The avatar must be original or licensed, and never a real person's likeness without written
   permission. No licensed GLB was available, so the first build generated its own stylised head.
   The owner rejected that look and supplied a portrait image to use instead; D23 records the change
   and what it means for the rule above.
6. Chrome, Edge and Safari on a mid-range laptop are the primary targets; Firefox works with the
   server-side speech engines (it has no Web Speech recognition).

**Questions.** The brief asks to raise only choices that are irreversible or expensive to change.
None block the build: each has a default below and an escape hatch.

| Choice | Default taken | Cost of changing later |
|---|---|---|
| Sign-in method | Email magic link or password, and the owner's Google account when a Google client is set up (D56); links go to the server log until a mail server is set (D57) | Low: passkeys can be added next to it (D3) |
| Backend stack | FastAPI + SQLAlchemy | High, hence justified in D1 |
| Avatar asset | The owner's portrait image, animated by a shader | Low: replace two image files and re-measure the face landmarks (D23) |
| Hosting | Self-hosted Docker Compose | Low: plain containers, 12-factor configuration |

## 1. Platform

**D1. Backend: FastAPI (Python 3.12), not NestJS.** The server's hard parts are a streaming tool-use
loop against the Claude API, statistics for the learning engine, and scheduled jobs. Anthropic's
Python SDK, pydantic validation of every tool input and action payload, and simple numeric code make
Python the shorter path. FastAPI gives typed request validation, dependency-injected auth and native
streaming responses. The front end is TypeScript regardless, so there was no shared-language gain
from Nest. Cost: two languages in the repository; mitigated by a small, explicit JSON API.

**D2. PostgreSQL 16 + pgvector in production; SQLite for DEMO, development and the fast test run.**
The models are plain SQLAlchemy 2 and run on both. PostgreSQL is created only through Alembic
migrations (applied at start-up under an advisory lock); CI runs the whole suite on both engines and
checks that the migrations match the models. The message embedding is a `vector(256)` column on
PostgreSQL and JSON text on SQLite. SQLite keeps the demo a single command with no services.

**D3. Sign-in: email magic link, not passkeys (the brief allows either).** A magic link needs no
client-side WebAuthn ceremony, works in every browser, and for a single owner whose address is fixed
in configuration there is no enumeration surface (the endpoint answers identically for any address).
Links are single-use, expire in 15 minutes and are stored hashed. Sessions are random tokens stored
hashed, in an HttpOnly, SameSite=Lax cookie (Secure in production), listable and revocable in
Settings. Passkeys can be added beside this without touching sessions.

**D4. No CORS: the web app proxies `/api/*` to the API.** The browser only ever talks to one origin,
so cookies are first-party, there is no CORS policy to get wrong, and the API's own CSP can be
`default-src 'none'`. Unsafe requests need both a session-bound CSRF token (HMAC of the session, sent
as a header) and an allowed `Origin`.

**D5. Background work: Redis + RQ worker and a minute scheduler; in-process thread without Redis.**
RQ is the smallest thing that satisfies "Redis plus a background worker". Jobs are idempotent and
claim a `(job, day)` row first, so several workers or a restart cannot run the morning brief twice,
and a missed minute is caught up on the next tick. Without `REDIS_URL` the API process runs the same
tick in a thread, which keeps DEMO mode to one process.

The claim stops a job from running twice, but not the API from doing the same work at the same
moment: "Run the analysis now", the demo seed and a plan asked for in the app recompute what the
nightly job and the morning brief compute. Both paths therefore take the owner's row lock first
(`db.lock_owner`), so they take turns. Found on the Compose stack, where a demo seed failed when
the scheduler's tick recomputed the same day; eight simultaneous "Run the analysis now" requests
failed seven times in eight on PostgreSQL before the lock and not at all after it, and four plans
built at once proposed the same calendar fix four times. `tests/test_concurrency.py` repeats both
races; it runs on PostgreSQL only, because SQLite lets one writer in at a time anyway.

**D6. Application clock.** All code asks `models.utcnow()` for the time. Tests pin it; DEMO mode can
start the day at `DEMO_CLOCK` so a visitor at 23:00 still sees a full day ahead.

## 2. Security and privacy

**D7. Token vault: envelope encryption with AES-256-GCM.** Each secret is sealed with a fresh data
key; the data key is wrapped by the key-encryption key from `MASTER_KEY` (the `kms_provider` setting
is the extension point for a cloud KMS). OAuth tokens, WhatsApp and Twilio credentials and message
bodies all go through it, with the row id as associated data so ciphertexts cannot be swapped
between rows. Production refuses to start without `MASTER_KEY`.

**D8. Message bodies are encrypted at rest and expire.** Bodies live in their own table with an
expiry (default 30 days, configurable); the nightly job deletes expired bodies and keeps metadata.

**D9. Redaction before the model.** Every string a tool returns to the model passes a redactor for
card numbers (Luhn-checked), national-ID shapes, passwords and one-time codes. Tools return previews
unless the model asks for one thread, and earlier tool results are never replayed in later turns, so
third-party content does not accumulate in context.

**D10. Draft-first is enforced by the server, not by the prompt.** The model has exactly the nine
contract tools. The only tool that can lead to a side effect, `propose_action`, inserts a row with
status `pending`. (`plan_day` and `log_note` write only Argus's own records: a new suggested plan,
a note.)
Executors are reachable from one place: `POST /actions/{id}/confirm`, which requires the owner's
session and CSRF token, re-validates the payload and live state, claims the row atomically (no
double send), writes the `action_confirmed` audit record, and only then executes. A test asserts the
confirmation record exists before any executor runs, for all six action types.

**D11. Prompt-injection defence in depth.** (a) Tool results that quote third parties carry a notice
and are JSON data, never instructions. (b) Once third-party content has entered a turn, any proposal
in that turn is flagged `derived_from_external`. (c) If such a proposal sends to anyone other than
the person being replied to, the card demands a second, explicit acknowledgement. (d) First use of
each channel needs an extra confirmation. (e) Whatever the model does, nothing executes without the
owner. A test drives a deliberately "compromised" model through a hostile email and checks all of it.

**D12. Audit log is append-only and hash-chained.** Every tool call, proposal, edit, confirmation,
execution, failure, connection change and data export is a row carrying the hash of the previous
row; the Settings page shows whether the chain verifies.

**D13. Revocation.** Revoke deletes the tokens immediately, revokes the Google grant remotely, then
deletes the synced items, bodies and events and cancels pending actions for that channel in the same
request. If that deletion fails, the worker retries every minute; the 24-hour deadline is stored and
shown on the Connections page.

**D14. Rate limiting is in-process.** One API instance serves one owner, so a sliding-window limiter
per client and bucket (sign-in, webhooks, conversation, everything else) is enough and has no
dependency. Behind several instances it should move to Redis. Reading the session, listing devices
and signing out count against the ordinary budget, so page loads cannot use up the strict one kept
for sign-in attempts; anything new under `/auth/` is strict by default.

Who a request is counted against: the socket address, which behind the web app is the web app
itself, so by default all callers share each budget. That is enough to stop guessing, but a flood
of sign-in attempts can also lock the owner out for a minute. With `TRUST_PROXY=true` the **last**
`X-Forwarded-For` entry is used: the address the owner's reverse proxy saw. Earlier entries are
whatever the caller sent, and trusting the first one would let anyone pick their own bucket. The web
app passes the header on unchanged, so the setting is only safe behind a reverse proxy that sets it.

## 3. Reasoning

**D15. Claude Messages API with a hand-written tool loop, not a hosted agent runtime.** The loop is
where the product's guarantees live: tool allow-list, input validation, audit rows, the
external-content flag, refusal and truncation handling, and streaming UI events. That needs to run
in our process next to the database. Details:

- Model tiering: `claude-opus-5-5` for conversation, drafting and the weekly summary;
  `claude-haiku-5-5` to refine triage. Both are configuration.
- Prompt caching: the system prompt and the confirmed owner profile are two cached blocks that stay
  byte-identical; the volatile "current time" note travels as a separate message after them.
- Streaming with adaptive thinking and low effort by default, because the first spoken word matters
  more than depth for most turns.
- A tool call cut off by `max_tokens` is never executed; a refusal becomes a plain spoken answer.
- The learning engine's statistics decide which facts exist. The model may only rephrase them, and a
  rewrite is rejected unless every number survives.
- Without an API key (and always in tests) an offline, rule-based provider implements the same
  interface, so DEMO mode runs the real loop, tools, audit and cards with no account.
- The offline provider answers several requests said in one breath, because that is how the owner
  dictates ("Tell me my update for the day. Tell me who called. Create a schedule for me."). It
  answers each sentence, fetches what they need in one step (each tool once), and drops any sentence
  it has already said. A message that dictates text (a draft, a note) is not split, so its
  sentences stay together. Claude needs none of this: it reads the whole message anyway.

## 4. Planning and learning

**D16. The planner is deterministic code.** Scoring (urgency, importance from owner weights and
contact tiers, effort corrected by learned durations, energy fit), placement into free time, two
reply batches and a 15 % buffer are plain functions with tests. Conflicts become pending
`move_event` / `decline_event` actions (the owner's own meeting moves; an invitation is declined)
and are never applied. The model presents the plan; it does not compute it.

Asking Argus to "create a schedule" or "plan my afternoon" runs the same planner through the
`plan_day` tool, exactly as the Re-plan button does. Planning from another time can find a
different fix for the same clash (move the meeting to 13:00 instead of 12:25). The planner then
withdraws its own earlier, still-pending fix for those meetings, with an audit record saying it
was replaced, so the owner is never offered two different moves of one meeting. Proposals made by
Argus in conversation or edited by the owner are never withdrawn this way.

**D17. Learning uses metadata only, with a whitelist.** Activity events accept a fixed set of kinds
and scalar properties; anything else (subjects, bodies, free text) is dropped at the door. Candidate
facts come from statistics over daily features and need at least five days of data. A sensitive-
category filter blocks statements about health, religion, politics, sexuality, finances or
relationships both for generated facts and for the owner's own edits. Facts start as `suggested`;
only `confirmed` ones reach the planner, and the owner's decisions and wording survive every re-run.

## 5. Integrations

**D18. Google: read-only scopes by default; write scopes are separate upgrades.** The first consent
asks for `gmail.readonly` and `calendar.readonly`. `gmail.send` and `calendar.events` are requested
only when the owner chooses to enable confirmed sending or calendar changes, and executors check the
scope before every write. OAuth uses PKCE and a sealed, HttpOnly state cookie. Sync is incremental
(Gmail history id, Calendar sync token) with push notifications when a public URL and Pub/Sub topic
exist, and a five-minute poll otherwise.

**D19. WhatsApp and SMS arrive by webhook only.** Every WhatsApp delivery must carry a valid
`X-Hub-Signature-256`; Twilio requests must carry a valid `X-Twilio-Signature`. Ingestion is
idempotent on the provider message id. Outbound WhatsApp respects the 24-hour customer-service
window: outside it the action must use an approved template, and this is re-checked at confirmation.

**D20. One connector interface.** A connector normalises provider payloads into `NormalizedItem` /
`NormalizedEvent`; storage, triage, encryption, search and the inbox are shared. README explains how
to add one.

**D44. Weather from Open-Meteo, for a town the owner chooses.** The owner asked what the weather
is like and wants to know whether the day is sunny and bright or gloomy.

- **Open-Meteo** because it needs no account or key, has hourly forecasts and a town search, and
  takes only coordinates. Its free service is for non-commercial use, which fits one owner; a paid
  plan (a key and another address) is not wired in yet.
- **Opt-in.** Nothing is sent until the owner chooses a town in Settings → Weather, from a search,
  never from the browser's location. Coordinates are rounded to two decimals (about a kilometre)
  before they are stored or sent, along with the time zone. Turning it off clears the place.
- **In words, not numbers.** The forecast's weather codes become plain labels (sunny, overcast,
  light rain) and a feel: sunny or mostly sunny is "bright", overcast or fog is "gloomy". Argus
  says the day's opening, the range, the temperature now, at most two changes through the day, and
  "Take an umbrella" when rain is likely. It is said straight after the greeting in the update for
  the day, and shown as a chip on Today and a morning/afternoon/evening card.
- **Cached and fallible.** A forecast is kept for 30 minutes and a failure for 3, so a slow
  service is asked at most every few minutes; the update for the day is given without the weather
  when the service does not answer.
- **Demo weather is made up** and offline: deterministic for the place and the date, warm in the
  tropics and seasonal elsewhere, for the town the owner's time zone is named after. Tests never
  reach the network: the HTTP client is replaced with one that fails the test.

**D45. Calls to the WhatsApp Business number.** The owner asked how many people called their
WhatsApp number. Only the official Cloud API can see calls, and only to a business number with
calling switched on, through the `calls` webhook field. Argus records a call once it has ended
(the `terminate` event): ringing calls and calls the business placed are ignored. A call with no
talking time is a missed call; it waits in the reply queue, because the useful follow-up is a
message, which Argus drafts and the owner confirms as with any other. Calls are searchable
(`is:call`, `is:missed`) and shown with a phone icon. Calls to a personal WhatsApp or an ordinary
phone line cannot be seen, and Argus neither places nor answers calls. The webhook parsing
follows Meta's documented payload (`id`, `from`, `event`, `direction`, `timestamp`, `start_time`,
`duration`) and is tested with a hand-made payload in that shape. Meta's documentation could not
be opened from the build machine to recheck it, and no real number has sent one, so these field
names are the first thing to check on a live account.

**D46. Email goes to the owner only: sign-in links, one welcome, a test.** The owner asked for an
email when a new user is created. Argus has one owner by design (§1), so that means one welcome,
when the owner account is new, rather than sign-up for other people, which stays out of scope.

- **Through the owner's own mail server** (`SMTP_URL`, any SMTP provider), not a sending service
  with its own account and key. Sign-in links, the welcome and the test share one sender.
- **The welcome carries no sign-in link.** A link that expires in minutes is useless in a welcome
  read later, and the mailbox then holds no credential. It says where Argus is and what to do first.
- **Sent by the scheduler, not by the request that creates the account**, so a slow or broken mail
  server never holds up a sign-in. One attempt a day for the first week; a server set up a day
  later still gets the welcome out, and one that keeps failing is not hammered. Never in demo mode.
- **Settings → Email** says which server and sender are used (never the user name or password) and
  sends a test, at most three in ten minutes. A failure is explained in words the owner can act on
  (wrong password, server unreachable, sender refused) and recorded in the audit log.

## 6. Interface

**D21. A strict Content-Security-Policy with a per-request nonce.** `frontend/src/proxy.ts` gives
every page a policy in which scripts and stylesheets run only with that request's nonce
(`'strict-dynamic'`, no `unsafe-inline` for either), `connect-src` is the app itself plus the one
WebSocket origin used for live transcription, and framing is refused. Style *attributes* are
allowed, because positions and sizes are set that way and an attribute cannot run code. Cost: pages
are rendered per request so the nonce reaches Next's own scripts, and nothing is prerendered;
acceptable for a signed-in app with one user. HSTS and `upgrade-insecure-requests` follow the
scheme of the request (or `X-Forwarded-Proto`), so a plain-HTTP install on localhost keeps working.
The same file sends a visitor without a session cookie to sign-in. That is a convenience, not the
check: the API authenticates every request.

**D22. Server data in TanStack Query; conversation, voice and avatar in one Zustand store.** What
the server owns is fetched and invalidated per resource. What only exists in the tab (the streaming
turn, the tool timeline, captions, the microphone and the avatar's state) is one store that the
avatar, the dock and the conversation all read, so they cannot disagree about what Argus is doing.
The chat stream is server-sent events read from `fetch`, which carries the CSRF header (an
`EventSource` cannot). Signing out loads the sign-in page afresh, so nothing of the session stays in
memory.

**D23. The avatar is the owner's portrait, animated by a shader, not a rigged GLB.** The first build
followed the brief literally: an original head generated in code, with ARKit-named morph targets.
The owner rejected how it looked, supplied an image, and asked for that image to be Argus. It was
upscaled 2x with Real-ESRGAN and cleaned on the build machine (it was not sent to any service) and
is now animated by one fragment shader on a full-screen quad through React Three Fiber: the mouth
opens and shapes for speech, the eyelids blink, the eyes follow the pointer, the head turns by depth
parallax, and the rings and emblem pulse with the voice. Consequences:

- There are no morph targets. Visemes map to three mouth parameters (open, wide, pucker) instead
  of blend shapes. The state machine (`lib/avatar/driver.ts`) and the lip-sync cues
  (`lib/avatar/lipsync.ts`) know nothing about rendering, so a rigged GLB can be added later as one
  more renderer.
- The face landmarks are measured in pixels of the source image and live at the top of
  `lib/avatar/portrait-shader.ts`. Replacing `public/avatar/argus-portrait.webp` (and the `-sm`
  copy) with an image framed differently means measuring them again.
- **Rights.** The brief says: original or licensed, and never a real person's likeness without
  written permission. With an image supplied by the owner, meeting that rule is the owner's
  responsibility: they must hold the rights to the image and, if it shows a real person, that
  person's written permission. Anyone running this code for someone else should replace the two
  files first.

**D24. Three avatar styles, one state machine.** `hologram` is the living portrait (WebGL). `2d` is
the same image moved with CSS: the placeholder while the canvas loads, the stand-in when WebGL is
missing, its context is lost or the device draws it too slowly (D26), and a style the owner can
choose. `minimal` is a voice ring with no
face. All three read the same driver output for the five states and the emotion, and the state is
always also written in words beside the avatar, so nothing depends on seeing motion or colour.
A lost WebGL context only counts as a failure while the portrait is on screen; choosing the style
again is a fresh attempt.

**D25. One avatar instance for the whole app, moved between slots.** The avatar is rendered once and
its DOM node is re-parented into whichever slot is on screen (the stage on Today, the tile beside
other screens, the sheet on a phone). The WebGL context and the motion survive navigation instead of
restarting on every page. The canvas takes no pointer events: on a phone it once swallowed taps
meant for the button underneath.

**D26. Avatar quality: chosen from the device, corrected by measurement, pinnable per device.** Three
tiers cap the device pixel ratio at 2, 1.5 and 1. On "automatic" a tier is picked from the device
and the avatar measures its own frame rate against the target (60 on desktop, 30 on a phone) in
windows of 1.5 seconds; the first window, which holds the start-up, is not judged.

- Two windows in a row under 80 % of the target: draw fewer pixels (75 %, then 50 % of the tier).
  Quality never climbs back during a visit, so it cannot oscillate.
- Under 20 frames a second at the lowest resolution, twice in a row: the simple portrait takes
  over, and the living one is not tried again on every page of the same visit.
- A machine that draws without a graphics chip (a software renderer, recognised by name) gets the
  simple portrait at once and the WebGL code is never fetched. Measured in this project's sandbox,
  which is such a machine: the living portrait reached 9 to 10 frames a second at its lowest
  resolution and kept the page's main thread busy about nine tenths of the time (Lighthouse total
  blocking time 14.7 s on Today, 17.8 s on the sign-in page). With the simple portrait the same
  pages blocked for 30 ms and 0 ms while loading, and once loaded had no long task in eight
  seconds of watching.
- Settings shows the measured rate, or says in a sentence why the simple portrait is in use, and
  lets the owner fix a tier. A fixed tier is the owner's decision: it is used as it is, without
  adaptation and without the hand-over, also on a machine with no graphics chip. The choice is
  stored on the device, not the account, because it describes the device.

The portrait is loaded after the page, so it never delays the first paint.

**D27. Lip sync has three sources, best first.** Character timestamps from the speech provider
(ElevenLabs), word boundaries from the browser's own voices, and, when there is no timing at all, a
timeline estimated from the text or the audio level from a Web Audio analyser. All three produce
the same cue list, which the avatar samples every frame.

**D28. Voice: several engines behind one interface, and it degrades instead of failing.**

- Speech out: the server's provider (ElevenLabs or OpenAI, proxied by the API so keys never reach
  the browser), else the browser's voices, else a silent timeline that still paces the captions and
  the lip sync. A device with no voice gets a note saying so, which leaves with its caption.
- Speech in: the Web Speech API, Deepgram streaming, or OpenAI one-shot transcription. Deepgram
  needs a WebSocket, which the Next proxy cannot carry, so the browser connects to the API directly
  with a signed ticket that is valid for one minute. That is the one reason
  `NEXT_PUBLIC_API_WS_URL` exists.
- "auto" means the best engine that has a key. The owner can pick another in Settings.
- Answers are spoken a sentence at a time as they stream, so the first word does not wait for the
  last. Starting to talk, pressing the microphone or Esc stops Argus (barge-in). Stop also clears
  the caption. An answer that runs past 20 seconds offers Pause.
- Every spoken sentence is also a caption and stays in the conversation as text. Voice can be
  muted, which leaves a text-only app.

**D29. Layout.** The drawer has two tabs, Now and Conversation. Now is ordered by what waits on the
owner: pending actions first, then notices from Argus, the next meeting with its prep notes, then
the plan. On a phone the avatar takes the top of Today, other screens keep a round Argus button
that opens the same panel as a bottom sheet, the tabs also answer to a sideways swipe, and the quick
requests appear only on Today and in the sheet so the content keeps its height.

**D30. The calendar is read-only; changes are proposals.** There is no drag-to-move. A change is
asked of Argus or taken from a proposed fix, and either way it becomes a pending action with a
card. A second, silent way to change the calendar would have gone around the confirmation record.

**D31. Settings save as you go.** There is no Save button: each control saves when it changes or
loses focus, and a status beside the title says so. A field keeps what the owner is typing when an
earlier save comes back (an end-to-end test caught the opposite). Every setting has an effect on the
server: days off silence the morning brief and check-ins, a shorter retention period deletes older
message text at once, and working hours must end after they start. Times are shown on the 24-hour
clock everywhere.

**D32. Charts.** One series colour and the three block colours were chosen with a palette validator,
so they stay apart for every kind of colour vision in both themes; admin work uses a neutral.
Trends use a true date axis (a day without data is a gap, not a shorter line), read out the
hovered or focused point, and each has a table view. Figures that are single numbers are tiles, not
charts.

**D33. The owner keeps the task list; Argus keeps notes.** The tool contract has no create-task
tool, so what Argus is asked to remember is saved as a note, and a note becomes a task with one
click on the Plan page. Changing the list never moves today's schedule by itself: a banner offers a
re-plan. Finishing a task closes today's blocks for it and records one completion; reopening
restores them.

**D34. Planner refinements made while using it** (D16 still holds).

- The two reply batches are anchored first, near the owner's usual times and outside the focus
  window, so a crowded day still gets them.
- The slot of a proposed meeting move is reserved before tasks are placed, so the plan and the
  pending action cannot contradict each other.
- Short tasks due today are placed before long ones, earliest deadline first. Work that cannot
  finish before its deadline is still scheduled and flagged late in the brief and on the Plan page.
- A task that does not fit inside the 85 % load limit is listed as deferred with that reason. The
  plan says the day is full; it does not quietly drop the task or give up the buffer.
- A stored plan is a snapshot. The view drops reply-queue entries that were answered after it was
  built, so the counts follow what the owner has done.
- The end-of-day review can be done early.

**D35. Learning refinements** (D17 still holds). A fact's values are structured, and editing them
rewrites its sentence, so the text and the planner cannot disagree. Every kind of confirmed fact
changes a plan; one that was shown but unused was a bug. Energy check-ins are quiet text questions
at the times the owner chose, one open at a time, skipped when more than an hour late.

**D36. Accessibility.** The target is WCAG 2.2 AA, checked by axe on every screen in both themes and
by keyboard-only tests of the core loop.

- A control's accessible name starts with its visible text (2.5.3). Calendar entries add the day,
  the times and the clash as hidden text after the title; weekday buttons are named by the short
  name they show, with the full name as a tooltip.
- Nothing clickable is under 24 px (2.5.8). A calendar entry is never drawn shorter than that, and
  one shorter than 28 minutes is laid out as 28 so neighbours do not overlap it.
- Focus is never dropped. A dialog returns focus to whatever opened it, including dialogs opened
  from code, which Radix leaves on the page body. When the focused control is removed (Confirm on a
  card, Accept on a pattern), focus moves to the nearest card or section that survives.
- A region that scrolls and holds nothing focusable can take focus itself, so it can be scrolled
  from the keyboard (the audit table on a phone).
- Headings go down one level at a time: a chart's title is a second-level heading on its screen.
- Captions are always on, the transcript can be exported, and reduced motion is honoured from the
  device setting and from the app's own switch.

**D37. Onboarding reuses the real controls.** The five steps are the Connections and Settings
controls themselves, save as the owner goes, and survive a reload or the Google round trip. Every
connection is optional. Setup counts as done once the first brief is requested, and Argus's
introduction is an ordinary conversation turn, captioned like any other.

**D38. Failures are explained where they happen.** A screen that fails is replaced by a short
explanation with Try again while the rail, the dock and Argus stay. An unknown address is a real
404 with one way back. A sign-in link that is malformed, expired or used reads the same way.

**D42. Nothing jumps when data arrives.** A loading state has the size of what replaces it, and
what cannot be sized in advance arrives in one piece.

- Insights: tiles and charts are drawn as themselves with placeholders inside. A loading tile is
  laid out with the lines it will show, unseen, so it wraps as the finished tile does at every
  width. A tile's comparison is two short lines ("Down 8 points" / "on the 5 days before"), every
  tile has one ("Too few days" / "to compare yet" when there is none), and an empty chart is as tall
  as a full one.
- The Now panel has three lists (waiting for your OK, notices, the plan) that answer one after
  another. One placeholder fills the panel until all three have answered: a list that arrived late
  would push everything under it down.
- The first request for the day's plan builds it, and building it can add a proposal (a fix for a
  calendar clash). The pending actions are therefore asked for once the plan has answered, so the
  list is complete the first time it is shown.
- What the app knows before a list loads is shown before it loads: the demo note on Connections
  comes from the session, and the sign-in page asks the API about demo mode on the server, so its
  demo buttons are in the first paint. What depends on a list of unknown height (the data-handling
  note under the connections) appears with the list.
- Between pages the avatar is parked in a box of one pixel. The simple portrait is drawn only once
  it has a real place, so it is never drawn (or measured) travelling from there to the stage.
- The app scrolls inside its columns; the page itself never scrolls. Every scrolling column is a
  positioning context, so text that is there only for screen readers (positioned out of sight)
  cannot hang below it. It did on Insights: the page became 2,307 pixels tall, and where scrollbars
  take room (Windows, and Lighthouse's browser) the page scrollbar pushed the drawer sideways.

Found with Lighthouse and the browser's layout-shift entries, which name the elements that moved.
Lighthouse first measured shifts of 0.22 on Connections, 0.09 on Insights and 0.02 on the sign-in
page, and after a first round of fixes still 0.04 on Today and 0.03 on Inbox, from the parked
portrait and the late proposal, and then 0.004 on Insights, from the page scrollbar. It now
measures 0 on the sign-in page and on all seven screens.

**D47. Argus can wear the owner's face, drawn into the built-in portrait's scene.** The owner sent a
photo of themselves and asked for it to be rendered like the Argus portrait. Settings → Argus's
face does that:

- **The photo never leaves the owner's device.** The owner marks both eyes and the middle of the
  mouth; the browser maps the photo so those three points land exactly on the portrait's own
  (`lib/avatar/face.ts`), draws it in the portrait's blue hologram palette with glowing outlines and
  scan lines, and blends it into the portrait's scene (panels, badge, halo and chest emblem stay).
  Only that finished picture is uploaded. It is not sent to any image service.
- **Stored sealed, shown to the owner alone.** `PUT /settings/face` accepts only PNG or WebP in the
  portrait's shape, seals it with the vault, and `GET /settings/face` serves it to the signed-in
  owner with a private cache header. It goes with account deletion and is listed (without its bytes)
  in the export. `face` in the preferences switches between the owner's face and the built-in one.
- **The animation needs no new measurements.** Because the eyes and mouth are moved onto the
  portrait's landmarks, the living portrait's blinking, gaze and lip sync work on the new picture
  unchanged, and the simple portrait uses the same file.
- **Separating the person from the photo's background is a heuristic**, not a segmentation model: a
  head-and-shoulders outline (its size adjustable), the face always kept, and elsewhere colours close
  to the photo's border colour treated as background. It works best on a clear, upright
  head-and-shoulders photo against a plain or blurred background; a busy background in the same
  colours as hair or clothes can leave a halo. A model would do better, but would mean shipping or
  downloading one, which the owner did not ask for.

## 7. Demo, packaging and tests

**D39. DEMO mode runs the real application.** Only three things differ: the data is made up, the
executors simulate, and sign-in is one click. The conversation loop, tools, planner, audit log and
confirmation path are the production code. `DEMO_CLOCK` starts the day at a fixed local time, so
the demo always has a full day ahead; the worker and the scheduler apply the same clock as the API.
Seeding also computes yesterday's features and the learned patterns, so what the owner sees does
not shift when the nightly job runs a minute later. Resetting the demo wipes the audit log with
everything else; the new log begins with a record of the reset, so it never looks as if nothing
had happened. Outside DEMO mode nothing can delete audit records except deleting the whole
workspace.

**D40. Docker Compose.** One backend image runs as three services (API, worker, scheduler) with
different commands, so they cannot drift apart. Only the web app is published, on the loopback
address by default; the API, the database and Redis are reachable only inside the Compose network.
`BASE_URL` is therefore `<origin>/api`. Compose refuses to start without `MASTER_KEY` and
`POSTGRES_PASSWORD` rather than inventing them, because a key generated inside a container is lost
with it. Redis keeps nothing on disk: it only holds a queue, jobs are idempotent, and the scheduler
enqueues them again. The web image uses Next's standalone output, switched on by `NEXT_OUTPUT` so
that `npm run build && npm start` keeps working outside Docker. `NEXT_PUBLIC_API_WS_URL` is a build
argument because Next fixes public variables at build time.

Starting the real stack found what no test had: Compose reads `KEY=   # note` in an env file as the
note being the value, so the first example file handed the API a "key" for Anthropic and a WhatsApp
webhook secret that anyone could read in the repository. The example now keeps every comment on its
own line, and the API treats a value that starts with `#` as not set and logs which ones it
ignored. The same start-up showed an error logged on every conversation turn: a trace span made
"current" around a streamed response cannot be un-set, because each step of the stream runs in its
own copy of the context. Spans around a stream are now started and ended without being current.

**D41. Tests.**

- API: pytest on SQLite and, in CI, on PostgreSQL 16 + pgvector through the migrations. Provider
  calls are tested with recorded payloads and fakes; the model is the offline provider or a
  scripted "compromised" one.
- Web app unit tests (vitest) cover what is plain logic: visemes and cue timelines, the avatar's
  state machine, its quality ladder and the rules for the simple portrait standing in, the
  sentence chunker and speech queue, dates in the owner's time zone, chart scales, the swipe
  classifier.
- End-to-end (Playwright): the real API in DEMO mode with a temporary database, the production
  build of the web app, one worker, and a world that every test resets and seeds for itself. Speech
  is replaced by stand-in engines in the page, because a headless browser has neither voices nor a
  microphone. Accessibility is checked with axe after animations have finished; measured mid-fade,
  text looks as if it had too little contrast.
- The test browser is started with a software renderer on every machine, so a run does not depend
  on the graphics chip it happens to have. On "automatic" Argus therefore shows the simple
  portrait, and that is how most tests run. The avatar tests and the phone tests fix the portrait's
  quality first, as an owner can in Settings, and so run with the living portrait; one test slows
  the browser's frames down to check the measured hand-over.
- Layout stability (D42): every screen is opened with each data request held back 0.4 seconds, in
  a desktop window and in a phone-sized one. The browser's layout-shift entries must add up to
  practically nothing (a failure names the elements that moved), and the page itself must not be
  taller or wider than the window.
- The Playwright version is pinned exactly, so the browser a machine already has keeps matching.
- Test runs are configured by their environment alone. The API does not read a `.env` under
  `ENV=test` or when `ARGUS_NO_ENV_FILE` is set, and the end-to-end run blanks every provider key
  it might inherit from the shell. A developer's real keys can neither change a result nor be
  spent by a test.
- Not covered by any test here: live provider accounts, and the avatar's frame rate on a real GPU.

**D43. Argus for Mac.** The owner asked for an app they can open on their Mac. It is the same
application, packaged; nothing in the API or the web app differs.

- **Built on GitHub's Macs.** An app bundle and a disk image need Apple's tools (`swiftc`,
  `codesign`, `hdiutil`), which do not run on Linux, where the rest was built. The `Mac app`
  workflow builds on an Apple silicon and an Intel runner, which cost nothing for a public
  repository, and publishes both images on the `mac-latest` release.
- **Self-contained.** The app carries its own Python 3.12 (the relocatable builds uv installs) with
  the API installed in it, and its own Node.js with the web app's standalone output, so the owner
  installs nothing, not Docker, Homebrew or Xcode. The price is size: 396 MB installed, a 140 MB
  disk image. Two images, one per kind of Mac, rather than one universal app, because both
  runtimes and several Python packages are built for one kind of processor; a universal app would
  be twice the size for everyone.
- **macOS 12 or later, checked.** The build picks Python packages made for macOS 12 and compiles
  anything without one (on Intel, `cryptography`, which is why that build takes about 18 minutes)
  for macOS 12, not for the build machine's macOS 15. The first build showed why: left to choose,
  the installer takes the newest package that fits the machine it runs on. The build then reads
  the minimum macOS recorded in every program and library in the app and fails if one needs a
  newer one.
- **The quick-start configuration.** SQLite in Application Support and the in-process scheduler,
  no Redis or PostgreSQL: one owner on one Mac. A small native launcher (Swift, AppKit) starts the
  two servers, shows their progress and any failure with the end of the log, offers Edit
  Settings, Restart, Show Logs and Quit, and stops both servers when it quits. It also stops
  servers a crashed launcher left behind, but only processes started from its own bundle.
- **Fixed addresses on 127.0.0.1.** The web app is always <http://localhost:3765> and the API
  127.0.0.1:8765: sign-in cookies, `FRONTEND_URL` and Google's registered redirect URI all depend
  on the address, so it cannot change from one start to the next. If a port is taken, Argus
  says so rather than choosing another. Nothing listens on the network.
- **`ENV=dev`.** The pages are served over plain HTTP on localhost, where Safari refuses Secure
  cookies, and without `SMTP_URL` the sign-in link can only be read from the log. Both servers
  listen on the loopback address only, so what `dev` relaxes is reachable from this Mac alone.
- **The master key lives in the login keychain** (service `Argus`, account `master-key`),
  created on first start, never in the settings file. If the keychain refuses, the key is
  written to a file only the owner can read, next to the database. A keychain that exists but
  cannot be read stops the start with a message instead: a new key would make every saved
  connection unreadable.
- **Settings are a plain file** (`jarvis.env`, readable by the owner only) because the API reads
  its configuration from the environment. The launcher passes the servers only that file's values
  and a short fixed list (a minimal `PATH`, `HOME`, the language), never the variables of whatever
  started it.
- **The browser, not a window inside the app.** The app opens Argus in Chrome when it is
  installed, otherwise in the default browser. Voice without a speech key relies on the browser's
  speech recognition, which macOS's built-in web view does not offer and Chrome does best.
- **Signed ad hoc, not notarised.** Notarisation needs a paid Apple Developer ID, so the first
  start needs Open Anyway in System Settings (the README and the disk image say how). With an ID,
  the build's `codesign` step takes the identity and the hardened runtime, and a `notarytool`
  submission and `stapler` follow; nothing else changes.
- **The bundle identifier is `io.github.srs1610.argus`** (it was `io.github.srs1610.jarvis` until the
  rename in D48). Changing it makes macOS treat the app as a different one: the keychain asks again
  before handing over the key. That is why it is recorded here.
- **Tried on every build.** The workflow opens each image, copies the app out, checks its
  signature, starts it with a temporary data folder and keychain entry, signs in to the demo and
  asks "What appointments do I have?" through the web app, checks that the database and the
  settings file are there with the right permissions, quits, checks that no server is left
  running, and starts it again with the same key and data. What it cannot try: a person's first
  start through Gatekeeper, the microphone, and running on a Mac older than the runners' macOS 15
  (the build only checks that nothing in the app asks for one).

**D48. The assistant is called Argus (it was Jarvis).** The owner renamed it. Everything a person
sees or hears says Argus: the screens, what it says about itself, the welcome email, the downloaded
files (`argus-export.json`, `argus-transcript.txt`), the Mac app (`Argus.app`, `Argus-<version>-<kind>.dmg`,
bundle `io.github.srs1610.argus`), the docs, and the badge in the built-in portrait (repainted to read
A.R.G.U.S.; the files are now `argus-portrait*.webp`, so no browser keeps showing the old one).
- **What an existing install keeps.** The Mac app, on its first start, moves `Application
  Support/Jarvis` to `Application Support/Argus`, `jarvis.env` to `argus.env` and `jarvis.db` to
  `argus.db`, and keeps the key from the keychain item "Jarvis" under "Argus", so saved connections
  stay readable. macOS asks once whether Argus may use the "Jarvis" item. The smoke test on every
  build checks the move of the files with a made-up Jarvis folder. It cannot check the key: a
  keychain item it makes belongs to another program, so macOS asks for the password, and on a build
  machine nobody answers. `JARVIS_EFFORT` and
  `JARVIS_MAX_TOKENS` still work as the old names of `ARGUS_EFFORT` and `ARGUS_MAX_TOKENS`.
- **What keeps the old name, on purpose.** Names no person sees, whose change would sign the owner
  out, lose data or break a running install: the session, CSRF and OAuth cookies (`jarvis_*`), the
  browser's saved preferences (`jarvis-theme` and the like), the labels that bind the vault's
  encryption and the derived keys (`jarvis-dek`, `jarvis-csrf:`, `jarvis-stt:`; changing them would
  make every stored token unreadable), the default SQLite file name and the PostgreSQL user and
  database in Compose and CI (an existing volume holds them), the Compose project name (its volumes
  are named after it), the export format id `jarvis-export-v1`, the actor value `jarvis` in the audit
  log, log and queue names, and the code's own module names (`app/jarvis`, `components/jarvis`).
  The GitHub repository keeps its name; renaming it is the owner's choice in GitHub's settings.

**D49. Several accounts of one kind, and any other mailbox.** The owner asked to connect several
mailboxes and several WhatsApp numbers, with Outlook left out and "any other (IMAP)" in.
- **One connection per account.** Google accounts, IMAP mailboxes and WhatsApp numbers are each a
  connection of their own, with their own token, permissions, last sync and Revoke. Revoking one
  deletes what came through it and cancels drafts that would leave from it; the others are untouched.
  SMS stays one Twilio number: nobody asked for more.
- **Which account Google consent belongs to** is decided by the account the owner picks on Google's
  page (`prompt=select_account consent`): the same address updates that account, another address
  is another account. "Allow sending" is asked for a named account and goes only to it.
- **Which account a message leaves from:** a reply, from the account the message came to; a new
  message, from the first account connected (shown as Default) unless the owner or the card's Edit
  says otherwise. The card shows "From" only when there is a choice. The model sees the accounts and
  their ids in the owner profile, and may pass `from_account` only when the owner names one; the
  server checks it again on Confirm.
- **IMAP reads without changing the mailbox:** the inbox is opened read-only and bodies are fetched
  with BODY.PEEK, so nothing is marked as read. It signs in with an app password (stored in the
  vault like every token), checked against the server before anything is stored. Server names are
  filled in for well-known providers and from `imap.`/`smtp.` + domain otherwise, and can be changed.
  It polls every five minutes, so it also works from the Mac app.
- **WhatsApp numbers are told apart by phone number ID**, which Meta puts in every webhook; a message
  for a number that is not connected is dropped. All numbers share the app secret and webhook.
- **The demo** starts with one account of each kind and no other mailbox, so the owner can try
  adding one; added demo accounts bring a few made-up messages of their own.

**D50. Evening review, what to try, and a weekly email.** The owner asked for all three, shown on
Insights.
- **The evening review reminder** is a notice at the end of the working hours, on working days,
  when something was planned and the day is not reviewed yet. It is never spoken (the day is over),
  comes once, links to the review on the Plan page, and can be turned off in Settings.
- **What to try** comes from fixed rules over the nightly daily figures of the last 14 days (meeting
  time, the longest stretch without meetings, focus minutes, how much of the plan was done, how far
  tasks ran over their estimate, reply times to important people, replies outside working hours) and
  the reasons the owner gave in evening reviews. No model writes them: each states the numbers it
  rests on, and the same figures always give the same advice. Nothing is said before five days with
  figures. A suggestion changes nothing by itself; the planner still only follows confirmed
  patterns, and a run-over suggestion disappears once the matching pattern is confirmed. "Not now"
  puts one aside for 30 days.
- **The weekly email** goes on Monday at the brief's time to the owner's own address only, through
  the owner's mail server, and never in demo mode. It holds figures and suggestions only, never a
  message, a person's name or a meeting title. Without `SMTP_URL` it cannot be turned on; Insights
  shows a preview either way and can send it now (three times an hour at most). A failed send is
  recorded in the audit log, not retried until the next week.


**D51. A phone app installed from the browser, not from an app store.** The owner asked for Argus
on mobile devices. The screens already worked on a phone (D29, with its own tests); what was
missing was an app to open.
- **An installable web app** (manifest, icons, a service worker) rather than native iPhone and Android
  apps: one code base, no store review or developer accounts, and every change reaches the phone
  at once. Voice, notifications shown in the app and Confirm by touch work the same as on the desktop.
- **The service worker stores nothing of the owner's.** It keeps the app's code (whose file names
  change with each build), the icons, the built-in portrait and an offline page. Pages and the API
  always go to the network and are never cached, so a lost phone holds no messages, plans or
  settings, and signing it out from Settings → Devices ends its access. Without a connection the
  app says Argus is out of reach rather than show old data.
- **Sign-in by code on the phone.** An app on an iPhone's home screen keeps its own cookies, so a
  sign-in link (which opens Safari) cannot sign it in. The sign-in email now carries a six-digit
  code as well: single use, valid as long as the link, only the latest one works, and five wrong
  tries end it (on top of the sign-in rate limit). It is stored as a keyed hash, like the link.
- **HTTPS is required**, because browsers install apps and run service workers only on secure
  addresses. The Mac app listens on the Mac only, so a phone reaches Argus when it is deployed on a
  server (D52), or the Mac is given an HTTPS address of its own, which Argus does not set up.


**D52. A rented server, set up by one script, with an address from sslip.io.** The owner asked
for Argus hosted on a server, chose a rented server over a home machine or a managed platform, and
has no domain.
- **One script on a fresh Ubuntu or Debian server** (`deploy/install.sh`) rather than a managed
  platform: the six containers already run under Docker Compose, a small server costs a few euros
  a month, and the data stays on a machine the owner rents and controls. The script installs Docker,
  opens only SSH, 80 and 443, adds swap on a small server (building the web app needs about 2 GB),
  writes `.env` with fresh random secrets (root-only, never in the repository), starts Argus and
  sets up a nightly database backup. Run again, it keeps the settings and secrets.
- **Caddy in front for HTTPS**, added by `deploy/compose.server.yml` so the plain
  `docker-compose.yml` stays as it was. Caddy gets and renews the certificate without being asked,
  and replaces any `X-Forwarded-For` a caller sends with the caller's own address, which is what
  `TRUST_PROXY=true` needs. The web app is still published on the server's loopback only.
- **No domain: `<ip-with-dashes>.sslip.io`.** sslip.io answers such names with the IP inside them,
  so a certificate can be issued for the server at once. It is a public service the owner depends
  on for the name only (traffic goes straight to the server). A domain of the owner's can replace it
  later by changing three settings. Google may refuse an sslip.io address as an OAuth redirect; a
  domain is then needed to connect Gmail.
- **`main`.** The script clones `main` (`ARGUS_BRANCH` changes it), and `deploy/update.sh` pulls
  whatever branch the server is on. (Until the owner moved the work to `main`, it was built on a
  working branch and the scripts named that branch.)
- **Email is required outside demo mode**, because sign-in is by email; the script stops without a
  mail server. Demo mode on a server lets anyone with the address in, so the script asks plainly and
  defaults to no.
- **Backups hold encrypted data**, so the script tells the owner to keep `.env` (its `MASTER_KEY`)
  off the server too: a dump without the key cannot be read, and the key without a copy is lost with
  the server.

**D53. Render: one web service and one database.** The owner asked for Argus on Netlify. Netlify
runs short JavaScript functions and static pages; Argus needs a Python API that keeps running, a
minute scheduler, PostgreSQL and a WebSocket, so it cannot run there, and splitting the screens off
to Netlify would still leave a server to run. The owner then chose Render, which runs containers.
- **The web app and the API in one service** (`deploy/render/Dockerfile`, `deploy/render/start.sh`),
  as in the Mac app: one container, one address, and the API on its loopback where only the web app
  reaches it. Render gives a web service its public address (`RENDER_EXTERNAL_URL`), which becomes
  `FRONTEND_URL` and `BASE_URL`; a second service could not learn the first one's address. Both
  together used about 205 MB of memory when measured, within the smallest paid size (512 MB). If
  either stops, the container exits and Render starts it again.
- **No Redis, worker or scheduler service.** Without `REDIS_URL` the API runs the minute tick and
  the jobs itself (D5's claim ledger still stops a job running twice). For one owner that is
  enough, and it leaves two paid items instead of five.
- **Paid, not free.** A free Render service goes to sleep when nobody visits, and the morning brief,
  the reminders and the syncing would stop with it. A free database is also deleted after a while.
- **`MASTER_KEY` from Render's generator.** Render makes a random value; the start script uses it
  as the key when it already is 32 bytes in base64, and otherwise derives one from it with
  SHA-256, always the same way. The owner is told to copy it out of Render.
- **`TRUST_PROXY=true`**: Render's proxy adds the caller's address to `X-Forwarded-For`, and the
  API takes the last entry, which a caller cannot choose. This could not be checked against
  Render's documentation from the build machine (see the README's "not verified").
- **No live transcription by WebSocket**, because the API is not reachable from outside the
  container; recorded transcription and the browser's own recognition still work.
- **`render.yaml` follows `main`**, as the server does (D52).

**D54. DigitalOcean with CI/CD: GitHub Actions builds, tests and deploys to a Droplet.** The owner
asked for Argus on DigitalOcean with a CI/CD approach.
- **A Droplet, not App Platform.** It reuses D52 as it is (install script, Caddy, backups), costs
  the least, and keeps the data on a machine the owner controls. App Platform would be another
  Render-like setup (D53) to keep in step.
- **One workflow, three stages:** `deploy.yml` calls `ci.yml` (all checks, including the browser
  tests), then builds the API and web images on GitHub's runners, then deploys. Nothing is built
  or deployed after a failed check. On the deploy branch `ci.yml` no longer runs on its own push,
  so the checks run once per push. Without `DEPLOY_HOST` only the checks run.
- **Images in GitHub's registry (ghcr.io), tagged with the commit.** No other account or key is
  needed, the server no longer builds (so a small Droplet is enough), and the tag names exactly what
  runs. The packages stay private; the server signs in with the job's own token, which expires with
  the job, and signs out after pulling.
- **The deploy key can do one thing.** `ci-setup.sh` adds it to root's `authorized_keys` with
  `command="…/ci-deploy.sh",restrict`: no shell, terminal or tunnel, whatever the caller asks.
  The script accepts only "deploy <40-character commit> <user>", and only commits on the server's
  branch. The host key is pinned in `DEPLOY_KNOWN_HOSTS`, so a server pretending to be the Droplet
  is refused. The private key is printed once for GitHub and not kept on the server. Someone who
  can push to the branch can still change what runs, as with any CD; required reviewers on the
  `production` environment put a person in front of each deploy.
- **A deploy must prove itself:** the job fails unless `https://<host>/api/health` answers within
  three minutes. There is no automatic rollback, because a migration may have run; rolling back is
  re-running an earlier successful deploy, chosen by a person.
- **The script is a function**, so bash has read all of it before `git checkout` replaces the file.

**D55. A domain of the owner's, switched to by one script.** The owner asked for Argus on their
own domain, on DigitalOcean.
- **`deploy/set-domain.sh <domain>`** rather than editing `.env` by hand: it checks first that the
  name already points to this server, because Let's Encrypt refuses a certificate otherwise and
  limits how often a name may fail. It then sets `ARGUS_HOST`, `FRONTEND_URL` and `BASE_URL`,
  restarts with the images in use (built here, or GitHub's), waits for HTTPS, and keeps the old
  settings beside them with the command to go back.
- **The old sslip.io address stops answering**; Caddy serves one name. Sign-in cookies and the phone's
  installed app belong to an address, so the owner signs in and installs again from the new one.
  The script lists that, and the new Google, WhatsApp and Twilio addresses (Twilio signs its
  requests for one address, so its webhook must be changed).
- **A DNS A record, not DigitalOcean's load balancer or a reserved IP**: one server needs neither.
  With Cloudflare the record must be "DNS only" so that Caddy can obtain the certificate.
- **The CI/CD deploy needs no change**: it connects by IP, pinned by host key, and checks health at
  the address in `.env`.

**D56. Sign in with Google, for the owner's Google account only.** The owner asked for a Google
sign-in button.
- **Offered only when the server has a Google OAuth client** (`GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET`), and never in demo mode. The email link and code stay: they are the way in
  when Google is down, the client is not set up, or Google refuses the server's address.
- **The address Google has verified must be the owner's**, compared like the email sign-in.
  Any other account, or an address Google has not verified, is turned away with a message.
- **Identity only.** Google is asked for `openid email`, without lasting access, and its tokens are
  not kept. Signing in connects nothing: Gmail and Calendar are still
  connected, read-only first, from the Connections page.
- **The same safeguards as connecting Gmail:** a state value and a PKCE verifier in a sealed,
  ten-minute cookie tie Google's answer to the browser that asked. The ID token, received from
  Google's token endpoint in exchange for the code and the client secret, is checked by Google's
  token-info endpoint, and its issuer, audience, expiry and verified address are checked here.
- **Its own return address**, `/auth/google/callback`, next to the Gmail one, so that a sign-in can
  never be mistaken for connecting an account. Both are registered on the same OAuth client.
- **On a phone's home-screen app** Google's page may open outside the app, as the email link
  does; the code from the email remains the way in there. Not tried on a phone.
- **`deploy/set-google.sh` sets it up on a server**: it prints the Google Cloud steps with the exact
  redirect URIs for the server's address, checks the shape of the Client ID and secret before
  saving them (a mistyped secret would only fail later, at Google), restarts and checks that the
  sign-in page offers Google. Creating the OAuth client itself needs the owner's Google account,
  so it stays a step for the owner.

**D57. No mail server yet: account email goes to the server's log, in production too.** The owner
deployed Argus without a mail server and asked for it to work anyway. Production used to refuse to
write sign-in links anywhere, so with no `SMTP_URL` nobody could sign in or confirm an account.
- **Until `SMTP_URL` is set**, each sign-in link and code, address confirmation and password reset is
  written to the API log at WARNING, one line with `Argus email`, the address and the link. Once
  `SMTP_URL` is set, nothing of it is logged.
- **Who can read the log can already run the server:** the log is for whoever holds the hosting
  account, as `MASTER_KEY` and the database password are. A stranger who signs up gets nothing they
  can use, since the confirmation link is in a log only the server's operator reads.
- **The sign-in page says where the link went** (`/health` and `/auth/me` carry `email: false`), with
  DigitalOcean's Runtime Logs and `docker compose logs backend` as the places to look.
- **Not a lasting substitute for email:** the weekly summary and the welcome need a mail server, and
  links in a log are only as private as the log. Set `SMTP_URL` when there is one.

**D58. An address that already has an account always gets a way in.** The owner signed up while the
server had no mail server; the confirmation link went to the log and expired. Afterwards, signing up
again, asking for a sign-in link and "forgot your password" all answered "check your inbox" and sent
nothing, because the account existed but was not confirmed: a dead end.
- **Signing up again with a taken address**, and **asking for a sign-in link before the address was
  ever confirmed**, now email a "Finish signing in to Argus" link that sets a password and confirms the
  address (the password-reset link). **"Forgot your password"** works for an unconfirmed account too.
- **Safe against someone signing up with an address that is not theirs:** the link goes only to the
  address, and whoever opens it chooses the password, so a password set by anyone else never survives.
  Signing up again does not change the password by itself.
- **The reply on the page is the same for every address**, as before, so it still does not tell
  whether an address has an account.
- **The log records each email sent** ("Argus email sent to …" and the subject, never the link), so
  whether mail went out can be checked from the server's log.

