# Decisions

Every architectural choice in Jarvis and the reason for it. Section 0 is the plan written before any
code; the numbered records after it were added as each part was built.

## 0. Plan, assumptions and questions (written before coding)

**What is being built.** A private web app for one owner: a 3D avatar ("Jarvis") that talks and listens,
reads the owner's Gmail, Google Calendar, WhatsApp Business and SMS, plans the day, learns work
patterns from metadata, and turns every side effect into a card the owner must confirm.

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
5. The avatar must be an original model. No licensed GLB is available, so the repository builds its
   own original, stylised human at build time; a licensed ARKit-compatible GLB can replace it later
   without code changes.
6. Chrome, Edge and Safari on a mid-range laptop are the primary targets; Firefox works with the
   server-side speech engines (it has no Web Speech recognition).

**Questions.** The brief asks to raise only choices that are irreversible or expensive to change.
None block the build: each has a default below and an escape hatch.

| Choice | Default taken | Cost of changing later |
|---|---|---|
| Sign-in method | Email magic link | Low: passkeys can be added next to it (D3) |
| Backend stack | FastAPI + SQLAlchemy | High, hence justified in D1 |
| Avatar asset | Original generated model | None: replace one GLB file (D16) |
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

**D10. Draft-first is enforced by the server, not by the prompt.** The model has exactly the eight
contract tools. The only write tool, `propose_action`, inserts a row with status `pending`.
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
dependency. Behind several instances it should move to Redis.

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

## 4. Planning and learning

**D16. The planner is deterministic code.** Scoring (urgency, importance from owner weights and
contact tiers, effort corrected by learned durations, energy fit), placement into free time, two
reply batches and a 15 % buffer are plain functions with tests. Conflicts become pending
`move_event` / `decline_event` actions (the owner's own meeting moves; an invitation is declined)
and are never applied. The model presents the plan; it does not compute it.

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
