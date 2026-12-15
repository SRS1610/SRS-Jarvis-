# Argus

A private AI chief-of-staff for one owner. Argus reads your email, calendar and messages, plans
your day, learns how you work, and talks with you through an animated avatar. It drafts; it never
sends. Every message, invite reply and calendar change is a card that waits for your Confirm.

- **One owner.** No sign-up, no teams. Every connection is opt-in, shows what it allows, and can be revoked.
- **Voice first, text always.** Everything Argus says is also shown as captions and kept as text.
- **Draft first.** The model can only propose. Sending happens in one place, after your confirmation, and is written to an audit log.
- **Learning with consent.** Patterns are suggested with their evidence. Only the ones you accept shape a plan.
- **On your phone too.** Install it from the browser onto the home screen; it opens full screen, like an app.
- **Looking back.** At the end of the working day Argus reminds you to review it; Insights lists what to
  try, each with the numbers behind it; and on Monday it can email you last week's figures.

Why things are built the way they are is recorded in [DECISIONS.md](DECISIONS.md).

## Contents

1. [Try it in demo mode](#try-it-in-demo-mode)
2. [Run it with Docker Compose](#run-it-with-docker-compose)
3. [Argus for Mac](#argus-for-mac)
4. [Argus on your phone](#argus-on-your-phone)
5. [Connect real accounts](#connect-real-accounts)
6. [Environment variables](#environment-variables)
7. [Architecture](#architecture)
8. [Adding a connector](#adding-a-connector)
9. [Tests and checks](#tests-and-checks)
10. [Deploying](#deploying)
11. [Privacy and data handling](#privacy-and-data-handling)
12. [What has and has not been verified](#what-has-and-has-not-been-verified)

## Try it in demo mode

Demo mode needs no accounts and no keys. It runs the real application (the conversation loop, the
tools, the planner, the audit log, the confirmation cards) on a made-up owner with made-up mail,
calendar, WhatsApp and SMS. Sends are simulated, and unless you add a Claude or speech key nothing
leaves your machine.

You need Python 3.12 or later and Node.js 20.9 or later.

```bash
cp .env.example .env            # DEMO_MODE=true is the default

# Terminal 1: the API on http://127.0.0.1:8000 (SQLite file, no other services)
cd backend
python -m venv .venv && . .venv/bin/activate
pip install -e ".[dev]"
uvicorn app.main:app --port 8000

# Terminal 2: the web app on http://localhost:3000
cd frontend
npm ci
npm run dev
```

Open <http://localhost:3000> (use exactly the address in `FRONTEND_URL`; requests from any other
origin are refused). On the sign-in page choose:

- **Open the demo workspace** to land in a day that is already in progress: three connected
  accounts, an inbox with messages that need replies, a calendar with one clash, tasks, and two
  weeks of history with learned patterns waiting for your decision.
- **Start from onboarding** to walk through the five set-up steps first.

Things to try: hold Space and say "What needs my reply today?", press `/` for the command bar, ask
"Draft a reply to Maria", then Confirm the card. Settings → Demo resets the made-up world.

Without an `ANTHROPIC_API_KEY` the conversation is answered by an offline, rule-based stand-in that
uses the same tools and the same confirmation path. It understands the requests on the quick chips
and a few more: draft a reply to someone, decline a meeting, "note that …", questions about the
calendar and about what Argus has learned.
With a key, Claude answers.

## Run it with Docker Compose

```bash
cp .env.example .env
openssl rand -base64 32     # paste the output into .env as MASTER_KEY
openssl rand -hex 24        # paste the output into .env as POSTGRES_PASSWORD
docker compose up --build
```

Compose refuses to start until both are set. Then open <http://localhost:3000>.

This starts six containers: the web app, the API, a worker, a scheduler, PostgreSQL 16 with
pgvector, and Redis. Only the web app is published, on `127.0.0.1:3000` by default (`WEB_BIND`,
`WEB_PORT`). The database schema is created by Alembic migrations when the API starts.

Keep a copy of `MASTER_KEY` somewhere safe. It encrypts the stored tokens and message text; without
it they cannot be read.

## Argus for Mac

A Mac app that runs the whole of Argus on your own computer, with nothing else to install. It needs
macOS 12 or later.

1. Open this repository's **Releases** page and the release **Argus for Mac (latest build)**.
   Download `Argus-…-apple-silicon.dmg` for a Mac with an M1 to M4 chip, or `Argus-…-intel.dmg`
   for an Intel Mac. Apple menu → About This Mac shows which one you have.
2. Open the disk image and drag **Argus** onto **Applications**.
3. Open Argus from Applications. The first time, macOS says it cannot check the app, because it is
   not notarised by Apple. Choose **Done**, open System Settings → Privacy & Security, scroll down
   to the message about Argus and choose **Open Anyway**. You need to do this once.
4. A small Argus window appears and, after a few seconds, your browser opens
   <http://localhost:3765>. Choose **Open the demo workspace** to try it.

**Coming from Jarvis** (Argus's old name): quit Jarvis, install Argus as above and open it. On its
first start Argus takes over Jarvis's data folder, settings and key; when macOS asks whether Argus
may use the "Jarvis" keychain item, choose **Always Allow**. Then move the old Jarvis app to the Bin.

Argus opens in Google Chrome if you have it, because Chrome's speech recognition is what lets you
talk to Argus without a speech key. Hold Space, or click the microphone, and allow the microphone
when Chrome asks. Other browsers work for everything else.

- **Settings:** the Argus menu → **Edit Settings…** opens the settings file. It starts in demo
  mode, with made-up weather; set `WEATHER_PROVIDER=open-meteo` for the real weather. To use your own accounts set `DEMO_MODE=false` and the values described under
  [Connect real accounts](#connect-real-accounts), save, then choose **Restart Argus**. For Google,
  register `http://localhost:3765/api/connections/google/callback` and
  `http://localhost:3765/api/auth/google/callback` as redirect URIs. Without
  `SMTP_URL`, your sign-in link is written to the log (Argus menu → **Show Logs**, `api.log`).
- **Your data** stays on this Mac: the database and the settings file are in
  `~/Library/Application Support/Argus`, the logs in `~/Library/Logs/Argus`. The master key that
  encrypts tokens and message text is in your login keychain, as **Argus master key**. Back it up with the
  database if you move to another Mac.
- **While it runs:** Argus listens on this Mac only (127.0.0.1) and stops when you quit it (⌘Q).
  Closing the window leaves it running; click the Dock icon to bring the window back. The morning
  brief and the other scheduled jobs run only while Argus is open and the Mac is awake.
- **What a Mac at home cannot do:** receive webhooks. WhatsApp, SMS through Twilio and Gmail's push
  notifications need a public HTTPS address to call. Gmail and Google Calendar still sync, by
  checking every five minutes. For WhatsApp and SMS, deploy Argus on a server
  ([Deploying](#deploying)).

## Argus on your phone

Argus is also a phone app you install from the browser, with no app store: it opens from its own icon,
full screen, and works by touch and voice like the desktop.

1. Open Argus's HTTPS address on the phone and sign in.
2. **iPhone:** in Safari tap Share, then **Add to Home Screen**. **Android:** in Chrome open the
   menu (⋮) and choose **Install app** (Settings → Argus on your phone has an **Install Argus**
   button where the browser offers it).
3. Open Argus from the new icon. An app on the home screen does not share the browser's sign-in, so
   ask for a sign-in email and type the six-digit code from it: the link in the same email opens
   the browser instead.

The phone keeps nothing of yours. Pages, messages and plans always come from your Argus server; the
app stores only its own code, icons and a page that says when Argus cannot be reached. Signing out,
or Settings → Devices, ends the phone's access.

A phone needs to reach Argus over **HTTPS**: browsers install only from a secure address. Argus
on a rented server ([Deploying](#deploying), step by step, no domain needed) is reachable at once. The Mac app listens on the Mac
itself only, so a phone cannot reach it on its own.

To build it yourself on a Mac with Xcode's command line tools, Node.js 22 and
[uv](https://docs.astral.sh/uv/): `packaging/macos/build.sh 0.1.0`, then
`packaging/macos/smoke-test.sh dist/macos/Argus-0.1.0-*.dmg` to try the result. The
`Mac app` workflow does both on GitHub's Macs for every change and updates the release.

## Connect real accounts

Set `DEMO_MODE=false`, `OWNER_EMAIL` (the only address that can sign in), `OWNER_NAME` and
`OWNER_TIMEZONE`. Sign-in is by one-time email link, with a six-digit code in the same email for the app on a
phone's home screen: set `SMTP_URL` and `MAIL_FROM`. Until `SMTP_URL` is set, in production too,
each sign-in link, code and confirmation link is written to the API log instead, on a line with
`Argus email`, and the sign-in page says so (D57). On DigitalOcean App Platform that log is the app's
**Runtime Logs**; with Docker, `docker compose logs backend`. So a new server can be signed in to
before it has a mail server: create an account, open the confirmation link from the log, then sign
in with the password.

With a mail server set, Argus also welcomes you by email once, soon after your account is created
(no sign-in link in it), and Settings → Email can send a test message to check the server works.
Argus only ever emails you. Most providers want an app password rather than your normal one
(Gmail: `smtp://you%40gmail.com:<app password>@smtp.gmail.com:587`); write `@` in the user name
as `%40`.

The providers call Argus back, so it needs a public HTTPS address. In the examples below it is
`https://argus.example.com`, with `FRONTEND_URL=https://argus.example.com` and
`BASE_URL=https://argus.example.com/api`.

| Service | What to set up | Where it goes |
|---|---|---|
| **Claude** | An Anthropic API key. | `ANTHROPIC_API_KEY` |
| **Google** (Gmail + Calendar) | A Google Cloud project with the Gmail API and Calendar API enabled, and an OAuth client of type "Web application" with two redirect URIs: `https://argus.example.com/api/connections/google/callback` (connecting Gmail and Calendar) and `https://argus.example.com/api/auth/google/callback` (the **Sign in with Google** button, which appears once these are set and lets in only the owner's Google account). | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` |
| Gmail push (optional) | A Pub/Sub topic with a push subscription to `https://argus.example.com/api/webhooks/gmail?token=<GOOGLE_WEBHOOK_TOKEN>`. Without it Argus polls every five minutes. | `GOOGLE_PUBSUB_TOPIC`, `GOOGLE_WEBHOOK_TOKEN` |
| **Other mailboxes** (IMAP) | Nothing on the server. Outlook.com, Yahoo, iCloud, Fastmail, Zoho or a company mail server: the address and an app password are entered on the Connections page, and the servers are filled in from the address. Works on a Mac at home too: Argus checks the inbox every five minutes. | Entered on the Connections page |
| **WhatsApp Business** | A Meta app with the WhatsApp Business Cloud API and a business phone number. Webhook callback `https://argus.example.com/api/webhooks/whatsapp`, subscribed to `messages`, and to `calls` if you want to see calls (calling must be switched on for the number). | `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`; the access token and phone number ID are entered on the Connections page |
| **SMS** | A Twilio number whose "a message comes in" webhook is `https://argus.example.com/api/webhooks/twilio/sms` (POST). | Account SID, auth token and number are entered on the Connections page |
| **Weather** (optional) | Nothing: Open-Meteo needs no key. Choose your town in Settings → Weather. Its free service is for non-commercial use; a paid Open-Meteo plan is not supported yet. | `WEATHER_PROVIDER` |
| **Voice** (optional) | ElevenLabs or OpenAI for speech, Deepgram or OpenAI for transcription. Without keys the browser's own voices and speech recognition are used. | `ELEVENLABS_API_KEY`, `OPENAI_API_KEY`, `DEEPGRAM_API_KEY` |

Then sign in and use the Connections page (or onboarding). Google starts read-only; sending email
and changing the calendar are separate permissions you add there when you want them, account by
account. You can connect several Google accounts, several other mailboxes and several WhatsApp
Business numbers (each number on the same Meta app and webhook). A reply leaves from the account the
message came to; a new message leaves from the first account unless you choose another on the card. The page
shows each webhook address with a copy button. Tokens typed into the page are stored encrypted and
are never shown again.

WhatsApp means the official Business Cloud API for a business number. Reading a personal WhatsApp
account through unofficial libraries is not supported and will not be.

Calls work the same way. With calling switched on for the business number and the webhook
subscribed to `calls`, every call that ends appears in the inbox with a phone icon. A missed call waits
in the reply queue, and "Who called me today?" gets a count and a list. Argus does not see calls to
a personal WhatsApp or to an ordinary phone line, and it cannot place or answer a call.

## Environment variables

All configuration comes from the environment. `.env.example` lists every variable with a comment;
copy it to `.env`, which is git-ignored. The API reads `.env` from the repository root or from
`backend/`; Docker Compose reads the one in the root. Running the web app directly, set `API_URL`
in the shell or in `frontend/.env.local` if the API is not on `http://127.0.0.1:8000`.

Keep comments in `.env` on their own lines: Docker Compose reads `KEY=   # note` as the note being
the value. The API ignores a value that starts with `#` and says so in its log, so a stray note
cannot become a key or a webhook secret.

| Variable | Default | Meaning |
|---|---|---|
| `ENV` | `dev` | `prod` turns on Secure cookies and HSTS, requires `MASTER_KEY`, and stops logging sign-in links. |
| `DEMO_MODE` | `false` (`true` in `.env.example`) | Made-up data, simulated sends, one-click sign-in. |
| `DEMO_CLOCK` | unset | Demo only: the local time the demo day starts at, so a full day lies ahead. |
| `OWNER_EMAIL`, `OWNER_NAME`, `OWNER_TIMEZONE` | `owner@example.com`, `Owner`, `Asia/Manila` | The one owner. Only this address can sign in. |
| `FRONTEND_URL` | `http://localhost:3000` | Where the browser opens Argus. Requests from other origins are refused. |
| `BASE_URL` | `http://localhost:8000` (`http://localhost:3000/api` in `.env.example`) | The API as the outside world reaches it: prefix of the Google redirect URI and the webhook addresses. |
| `API_URL` | `http://127.0.0.1:8000` | Read by the web app: where it sends `/api/*`. |
| `NEXT_PUBLIC_API_WS_URL` | empty | `wss://…` address of the API, only for Deepgram live transcription. Read when the web app is built. |
| `WEB_BIND`, `WEB_PORT` | `127.0.0.1`, `3000` | Docker Compose: where the web app is published. |
| `DATABASE_URL` | `sqlite:///./jarvis.db` | `postgresql://…` in production. Compose sets it. |
| `POSTGRES_PASSWORD` | empty | Docker Compose: password of the bundled database. Required there. Letters and digits only. |
| `REDIS_URL` | empty | Enables the worker queue. Empty: the API runs the scheduled jobs itself. Compose sets it. |
| `MASTER_KEY` | empty | 32 random bytes, base64. Key of the token vault and message encryption. Required in production and by Compose. |
| `RETENTION_DAYS` | `30` | Message text is deleted after this many days; metadata is kept. Also a setting in the app. |
| `SMTP_URL`, `MAIL_FROM` | empty, `argus@localhost` | Mail server for sign-in links, the welcome and the Monday summary (`smtp://user:pass@host:587` or `smtps://…:465`). |
| `SESSION_DAYS` | `14` | How long a sign-in lasts. |
| `ANTHROPIC_API_KEY` | empty | Claude API key. Empty: the offline stand-in answers. |
| `LLM_PROVIDER` | `auto` | `auto`, `anthropic` or `scripted` (the offline stand-in). |
| `SMART_MODEL`, `FAST_MODEL` | `claude-opus-5-5`, `claude-haiku-5-5` | Conversation and drafting; triage. |
| `ARGUS_EFFORT` | `low` | `low`, `medium` or `high`. Low favours a fast first spoken word. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | empty | OAuth client for Gmail and Calendar. |
| `GOOGLE_PUBSUB_TOPIC`, `GOOGLE_WEBHOOK_TOKEN` | empty | Gmail and Calendar push. Optional. |
| `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | empty | Verify every WhatsApp webhook delivery and the subscription handshake. |
| `WEATHER_PROVIDER` | `auto` | `open-meteo`, `demo` (made-up weather, offline) or `off`. `auto` is `demo` in demo mode, else `open-meteo`. |
| `WEATHER_URL`, `GEOCODING_URL` | Open-Meteo's forecast and place search | Where forecasts and town searches are sent. |
| `TTS_PROVIDER`, `STT_PROVIDER` | `auto` | `auto` picks the best engine that has a key, else the browser. |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `OPENAI_API_KEY`, `DEEPGRAM_API_KEY` | empty | Speech providers. |
| `RATE_LIMIT_PER_MINUTE` | `240` | General request limit per client. Sign-in, webhooks and conversation have their own. |
| `TRUST_PROXY` | `false` | `true` only behind a reverse proxy you control that sets `X-Forwarded-For`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | empty | Send traces to an OpenTelemetry collector. |

## Architecture

```mermaid
flowchart TB
  owner(["Owner's browser"])

  subgraph jarvis ["Argus"]
    web["Web app (Next.js)<br/>interface, avatar, voice<br/>passes /api/* to the API"]
    api["API (FastAPI)<br/>sign-in, tools, planner,<br/>pending actions, audit log"]
    redis[("Redis<br/>job queue")]
    worker["Worker + scheduler<br/>sync, morning brief,<br/>learning, retention"]
    db[("PostgreSQL 16<br/>+ pgvector")]
    web --> api
    api --> redis
    redis --> worker
    api --> db
    worker --> db
  end

  subgraph providers ["The owner's accounts"]
    claude["Claude API"]
    google["Gmail +<br/>Calendar"]
    wa["WhatsApp Business<br/>Cloud API"]
    twilio["Twilio SMS"]
    speech["Speech: ElevenLabs,<br/>OpenAI, Deepgram"]
  end

  owner <-->|"one origin, HTTPS"| web
  api <-->|"reads, and sends<br/>after a Confirm"| providers
  worker -->|"sync"| providers
  providers -.->|"webhooks and push,<br/>to /api/webhooks/*"| web
```

**One origin.** The browser only talks to the web app, which passes `/api/*` to the API. Cookies
are first-party, there is no CORS, and one TLS certificate covers the interface, the Google
redirect and the provider webhooks.

**How a side effect happens.** This is the rule the product rests on.

1. You ask for something. The API runs a tool-use loop against Claude with nine tools: get
   today's brief, build a new plan for the day (Argus's own suggestion, nothing is sent or moved),
   search the inbox, read a thread, read the calendar, draft a reply (text only), read insights,
   save a note, and `propose_action`.
2. `propose_action` is the only tool that can lead to a side effect, and all it does is store a
   row with status `pending` and return its id. The interface shows it as a card.
3. Nothing runs until the interface calls `POST /actions/{id}/confirm` with your session and CSRF
   token. The server validates the payload again against the live state, claims the row so it
   cannot run twice, writes an `action_confirmed` audit record, and only then calls the provider.
4. The first use of each channel asks once more. So does a draft whose recipient came from the
   content of a message rather than from you.

Text from emails and messages is treated as data. It reaches the model with card numbers, ID
numbers, passwords and one-time codes masked, and it cannot trigger a tool call on its own.

**Repository layout**

```
backend/
  app/
    main.py            application, middleware, routers
    routes/            HTTP API: auth, connections + webhooks, inbox, plan, chat, insights
    jarvis/            the conversation: tool loop, tools, prompts, Claude and offline providers
    connectors/        Google, WhatsApp Business, Twilio SMS
    actions.py         pending actions: propose, edit, confirm, cancel
    executors.py       the only code that sends or changes anything
    planner.py         scoring, scheduling, conflicts, end-of-day review
    learning.py        activity events -> daily features -> suggested patterns
    improvements.py    what to try, from the daily features; the weekly summary email
    items.py sync.py   the unified inbox, sync and revocation
    vault.py redact.py audit.py security.py
    jobs.py worker.py  scheduled work
    demo.py            the made-up world
  migrations/          Alembic
  tests/
frontend/
  src/app/             screens: Today, Inbox, Calendar, Plan, Insights, Connections, Settings, onboarding, sign-in
  src/components/      shell (rail, dock, drawer), jarvis (stage, conversation, cards), avatar, viz, ui
  src/lib/             API client, conversation store, voice (speech in and out), avatar driver and lip sync
  e2e/                 Playwright tests
docker-compose.yml  .env.example  DECISIONS.md
```

**The avatar.** One portrait image is animated by a fragment shader through React Three Fiber: the
mouth follows the speech, the eyes blink and follow the pointer, the head moves, and the state
(idle, listening, thinking, speaking, error) shows in the motion and is always also written next
to it. Lip sync uses character timestamps from the speech provider when there are any, word
boundaries from the browser's voices otherwise, and the audio level as a last resort. The portrait
loads after the page and adapts its quality to the device. Where WebGL is missing, or the machine
has no graphics chip, or the portrait stays under 20 frames a second at its lowest quality, a
simpler version of the same portrait takes over, driven by the same states; Settings → Look says
when and why, and lets the owner fix a quality instead (D26). The image is
`frontend/public/avatar/argus-portrait.webp` (and a smaller `-sm` copy); see D23 in DECISIONS.md
before replacing it or running Argus for anyone else.

**Your own face.** Settings → Argus's face takes a photo of you, has you mark your eyes and mouth,
and draws you into the portrait's scene in its hologram style; the living portrait then blinks and
speaks with your face. The photo stays in your browser: only the finished picture is saved, encrypted,
on your Argus server, and you can switch back or delete it there (D47).

## Adding a connector

A connector turns one provider's data into the two shapes the rest of Argus understands,
`NormalizedItem` (a message) and `NormalizedEvent` (a calendar event), both in
`backend/app/items.py`. Storage, encryption, triage, search, the inbox and the planner are shared.

1. **Read.** Create `backend/app/connectors/<name>.py`. Write pure `parse_*` functions from the
   provider's payloads to `NormalizedItem` / `NormalizedEvent`, and a client that takes its
   credentials from the vault with `secrets_of(conn)` and raises `ConnectorError` on failure.
2. **Connect.** In `backend/app/routes/connections.py` add the provider to `PROVIDERS` and its
   scopes to `SCOPE_LABELS`, and add an endpoint that checks the credentials against the provider
   before saving them with `store_secrets`. If the provider pushes, add a webhook endpoint that
   verifies the provider's signature before reading the body, then calls `ingest_items`.
3. **Sync and revoke.** In `backend/app/sync.py` add the provider to `SOURCES` and `CHANNELS`
   (revocation uses them to delete the right data), and a branch in `sync_connection` if it polls.
4. **Send (optional).** Add the action type to `ACTION_TYPES` and `CHANNEL` in
   `backend/app/actions.py` with its payload model and preview, and an executor in
   `backend/app/executors.py` (`_REAL`, and `_DEMO` for demo mode). Never call a provider's write
   API from anywhere else: executors run only after a confirmation.
5. **Demo and tests.** Add sample data in `backend/app/demo.py`, recorded payloads in
   `backend/tests/fixtures/` and tests in `backend/tests/test_connectors.py`.
6. **Interface.** Add the channel's label in `frontend/src/lib/format.ts` (`CHANNEL_LABEL`) and its
   icon in `frontend/src/components/jarvis/source.tsx`, a connect form in
   `frontend/src/components/jarvis/connect.tsx` (used by Connections and onboarding), and the
   first-use text in `frontend/src/components/jarvis/action-card.tsx`.

If the connector needs a new column, change the model and run
`alembic revision --autogenerate -m "<what changed>"` in `backend/` against a PostgreSQL database.

## Tests and checks

```bash
# API: 164 tests. On SQLite 2 are skipped (they need PostgreSQL); CI runs all of them on
# PostgreSQL 16 + pgvector through the migrations (set TEST_DATABASE_URL to do the same)
cd backend
ruff check . && mypy app && pytest

# Web app
cd frontend
npm run lint && npm run typecheck
npm test                                   # unit tests (vitest)
npx playwright install chromium            # once
PYTHON=../backend/.venv/bin/python npm run e2e
```

The end-to-end tests start the real API in demo mode with a temporary database and the offline
model, build the web app for production, and drive it in Chromium: sign-in, the conversation, every
confirmation path, inbox, plan, insights, connections, settings, onboarding, voice (with stand-in
speech engines), the avatar, a phone layout, WCAG 2.2 A and AA checks with axe on every screen in
both themes, and that no screen moves while its data loads (in a desktop window and a phone-sized
one). They contact nothing outside the machine and need no key. Neither test
suite reads your `.env`, so real keys in it are never used by a test. The test browser draws with
a software renderer on every machine, so a run does not depend on the graphics chip it happens to
have (D41 in DECISIONS.md says what that means for the avatar tests).

CI (`.github/workflows/ci.yml`) runs all of the above plus `pip-audit` and `npm audit`.

## Deploying

### On a rented server, step by step

This puts Argus on a server of your own, at an HTTPS address, so your phone and any computer can
reach it. No domain is needed: the address is made from the server's IP through
[sslip.io](https://sslip.io), for example `https://203-0-113-5.sslip.io`.

1. **Rent a server.** Any provider will do (Hetzner, DigitalOcean, Linode, Vultr, …). Choose
   **Ubuntu 24.04**, at least **2 GB of memory (4 GB is better)**, and a public IPv4 address. Add
   your SSH key when the provider offers to.
2. **Have a mail account to send from.** Argus signs you in by email. With Gmail, turn on 2-Step
   Verification and make an app password (Google Account → Security → App passwords).
3. **Log in to the server** from a terminal: `ssh root@<server IP>`.
4. **Run the installer:**

   ```bash
   curl -fsSL https://raw.githubusercontent.com/SRS1610/SRS-Jarvis-/main/deploy/install.sh -o install.sh
   bash install.sh
   ```

   It installs Docker and a firewall (only SSH, 80 and 443 open), asks for your email address,
   name, time zone, mail server and (optionally) Anthropic key, and makes the secrets itself. The
   first build takes several minutes. It ends by printing Argus's address.
5. **Open the address** and sign in with your email. On the phone, open the same address and add it
   to the home screen ([Argus on your phone](#argus-on-your-phone)).
6. **Copy `/opt/argus/.env` somewhere safe**, away from the server
   (`scp root@<server IP>:/opt/argus/.env .`). Its `MASTER_KEY` is the only key to your stored
   tokens and messages: without it the backups cannot be read.

After that:

- **Updates:** `cd /opt/argus && bash deploy/update.sh`.
- **Backups:** the database is dumped every night to `/var/backups/argus` (two weeks are kept). Copy
  them off the server from time to time.
- **Logs:** `cd /opt/argus && docker compose -f docker-compose.yml -f deploy/compose.server.yml logs --tail 100 api`.
- **A domain of your own:** see [Your own domain](#your-own-domain). Google may refuse an sslip.io
  address as an OAuth redirect when you connect Gmail; a domain is then the way.

The pieces are in `deploy/`: `compose.server.yml` adds [Caddy](https://caddyserver.com), which gets
and renews the HTTPS certificate by itself; `install.sh`, `update.sh` and `backup.sh` do the rest.

### On DigitalOcean, with CI/CD

The same server setup as above, on a DigitalOcean Droplet, plus continuous delivery: every push to
the branch is tested, built and deployed by GitHub Actions (`.github/workflows/deploy.yml`).

```
push → all checks (ci.yml) → API and web images built, stored in GitHub's registry
     → the Droplet switches to them → Argus must answer over HTTPS, or the run fails
```

Nothing is built or deployed if a check fails, and the server no longer builds anything itself.

1. **Create the Droplet.** In DigitalOcean: **Create → Droplets**, image **Ubuntu 24.04 (LTS)**,
   size **Basic / Regular** with at least **2 GB** of memory, a region near you, and your SSH key
   under Authentication. Turning on DigitalOcean's backups is a good idea.
2. **Install Argus on it**, as in [On a rented server](#on-a-rented-server-step-by-step), steps 2 to
   4: `ssh root@<Droplet IP>`, then download and run `deploy/install.sh`. (This first time the
   server builds Argus itself; after that GitHub does.)
3. **Let GitHub deploy.** Still on the Droplet, run:

   ```bash
   bash /opt/argus/deploy/ci-setup.sh
   ```

   It prints three values. In GitHub, open the repository's **Settings → Secrets and variables →
   Actions** and add the variable `DEPLOY_HOST` and the secrets `DEPLOY_KNOWN_HOSTS` and
   `DEPLOY_SSH_KEY` exactly as printed. The key it makes can only deploy a commit of Argus: it
   cannot open a shell or reach anything else.
4. **Deploy.** In GitHub, **Actions → Deploy → Run workflow** (or push a commit to the branch).
   The checks take about 20 minutes, mostly the browser tests; the images and the deploy a few more.
5. *Optional:* **Settings → Environments → production → Required reviewers**, and add yourself.
   Each deploy then waits for your click after the checks pass.

After that:

- **Roll back:** open an earlier successful run of **Deploy** and choose **Re-run all jobs**.
- **The images** are private packages of the repository (its **Packages** list). The Droplet pulls
  them with a token that expires when the deploy job ends.
- **Backups, logs and a domain** work as described for a rented server. `deploy/update.sh` is not
  used on a Droplet that GitHub deploys to; it says so if run.

### Your own domain

Argus can move from its `sslip.io` address to a name of yours, such as `argus.example.com`, on a
rented server or a DigitalOcean Droplet. HTTPS comes with it, as before.

1. **Point the name at the server.** Add an **A record**: name `argus` (or `@` for the bare
   domain), value the server's IPv4 address. Remove any other A or AAAA record for that name.
   - Domain bought elsewhere: add the record at that company's DNS settings.
   - DNS at DigitalOcean: **Networking → Domains**, add your domain (and, at the company you bought
     it from, set its nameservers to `ns1.digitalocean.com`, `ns2.digitalocean.com` and
     `ns3.digitalocean.com`). Then create an A record with hostname `argus` and choose your Droplet.
   - Cloudflare: set the record to **DNS only** (grey cloud), so the certificate can be issued.
2. **Switch Argus over.** On the server (`ssh root@<server IP>`):

   ```bash
   cd /opt/argus && bash deploy/set-domain.sh argus.example.com
   ```

   It checks that the name points to this server (and says what to fix if not), updates the
   settings, restarts, waits for HTTPS and keeps the previous settings in a file beside them.
3. **Do what it lists:** sign in again at the new address, put Argus on the phone's home screen
   again from it, and give the new webhook and Google sign-in addresses to Google, Meta and
   Twilio if you use them.

GitHub's deploys keep working without a change: they reach the server by its IP address and then
check Argus at whatever address it has. A new server can start on the domain straight away:
`ARGUS_HOST=argus.example.com bash install.sh`.

### Sign in with Google on a server

The **Sign in with Google** button appears once the server has a Google OAuth client. On the server:

```bash
cd /opt/argus && git pull && bash deploy/set-google.sh
```

It prints the steps in Google Cloud Console and the two redirect URIs for this server's address,
asks for the Client ID and Client secret Google shows, saves them, restarts Argus and checks that
the sign-in page offers Google. Only the Google account whose address is `OWNER_EMAIL` gets in.
Google may refuse an sslip.io address; give Argus [its own domain](#your-own-domain) first if it
does. With GitHub's deploys, run `git checkout main && git pull` instead of `git pull`.

### On Render, step by step

[Render](https://render.com) runs Argus for you: no server to log in to, update or secure. It costs
more each month than a small rented server: two paid items, the web service (Starter) and the
database (Basic 256 MB); see Render's pricing page for today's prices. The address is
`https://<name>.onrender.com`, with HTTPS included.

1. **Have a mail account to send from**, as for a server: a Gmail app password works (Google Account
   → Security → App passwords).
2. **Create a Render account** and connect it to GitHub, giving it access to this repository.
3. In Render's dashboard choose **New → Blueprint** and pick this repository (branch `main`).
4. **Fill in what Render asks for:** `OWNER_EMAIL` (the only address that can sign in),
   `OWNER_NAME`, `OWNER_TIMEZONE` (for example `Asia/Manila`), `SMTP_URL`
   (`smtp://you%40gmail.com:<app password without spaces>@smtp.gmail.com:587`), `MAIL_FROM`
   (your Gmail address) and, if you have one, `ANTHROPIC_API_KEY`. Then **Apply**.
5. **Wait for the first build** (ten minutes or so). The service page then shows the address.
   Open it, sign in, and on the phone add it to the home screen
   ([Argus on your phone](#argus-on-your-phone)).
6. **Copy `MASTER_KEY`** from the service's **Environment** page and keep it somewhere safe. It is
   the only key to your stored tokens and messages: the database's backups cannot be read without it.

After that, every push to the branch is deployed by Render on its own. Both pieces are in the
Oregon region; to put them nearer you (for example `singapore` or `frankfurt`), change both
`region` lines in `render.yaml` before step 3. A domain of your own: add it to the service in
Render and set `FRONTEND_URL` to `https://<your domain>`.

On Render, live word-by-word transcription (Deepgram) is not used: Argus records what you say and
then transcribes it, or uses the browser's own speech recognition. Google may refuse an
`onrender.com` address when you connect Gmail; a domain of your own is then the way.

### Your own setup

- Put a reverse proxy with TLS in front of the web app (the only published port) and set
  `ENV=prod`, `FRONTEND_URL=https://<host>` and `BASE_URL=https://<host>/api`.
- If that proxy sets `X-Forwarded-For` (nginx, Caddy and Traefik can), set `TRUST_PROXY=true`.
  Each visitor then has their own rate limit. Without it all visitors share one, and someone
  flooding the site can lock you out as well. Never set it without such a proxy in front: the
  header would be whatever the caller sent.
- Set `MASTER_KEY` and back it up separately from the database.
- The API and the worker need outbound HTTPS to the providers you use. Nothing else is called.
- The API is one process by design: one owner, in-process rate limits. Scale by giving it a bigger
  machine, not more copies.
- Back up the `db` volume. Redis holds only a queue and needs no backup.

## Privacy and data handling

- **Stored:** message metadata, encrypted message text (deleted after `RETENTION_DAYS`), calendar
  events, tasks, plans, activity metadata (when things were done, never what a message says),
  encrypted provider tokens, and the audit log.
- **Sent to the model:** only what a request needs, with card numbers, national-ID shapes,
  passwords and one-time codes masked first. With a Claude key that means the Claude API; what
  Argus says aloud also goes to the speech provider, if you configured one. Check those
  providers' terms for how they handle it.
- **Never inferred or stored:** health, religion, politics, sexual orientation, finances,
  relationships or other sensitive categories. Learning uses activity metadata only.
- **Your controls:** Settings → Privacy and data exports everything as JSON (without tokens) or
  deletes everything. Revoking a connection deletes its tokens at once and its synced data in the same
  request, with a retry until the 24-hour deadline if that fails.
- **Google API data** is used only to provide these features to you, following the Google API
  Services User Data Policy including its Limited Use requirements. It is not used to train
  models, not sold, and not passed to anyone except the providers above, and to them only to
  answer your own request. If you offer your deployment to other Google users, the OAuth
  verification and that policy become your responsibility.
- **Weather:** nothing is sent until you choose a town in Settings → Weather. Then Open-Meteo
  receives the town's position, rounded to about a kilometre, and your time zone, at most every half
  hour and only while Argus is open or asked about the weather. It gets no key, name or address.
  Searching for a town sends what you type. Settings → Weather turns it off.
- **WhatsApp** is used through the official Business Cloud API under the WhatsApp Business
  Policy: outside the 24-hour reply window only approved templates can be sent, and nothing is
  sent without your confirmation.
- Export, deletion, a retention limit, data minimisation and an audit trail are built in to
  support what the GDPR and the Philippine Data Privacy Act require (access, erasure, storage
  limitation). This is not legal advice. The people who write to you have rights in their
  messages too, and if you run Argus for someone else you are responsible for their data.

## What has and has not been verified

Verified while building, in demo mode:

- Every check under [Tests and checks](#tests-and-checks) passes: the API's 164 tests on
  PostgreSQL 16 with pgvector in CI (162 of them also on SQLite), `ruff`, `mypy` and `pip-audit`; the web
  app's 78 unit tests, type check and lint; and the 127 end-to-end tests (116 in a desktop window,
  11 on an emulated phone).
- The whole stack under Docker Compose: six containers, PostgreSQL 16 with pgvector, the Alembic
  migrations, the worker and the scheduler, built from this repository's files. The build machine
  needed two additions of its own that are not in the repository: its network proxy's certificate
  inside the images, and a mirror for the base images.
- Lighthouse 12 with its desktop settings, on that stack: accessibility 100 and best practices 100
  on the sign-in page and on all seven screens, performance 98 or 99, total blocking time at most
  60 ms, and no layout shift (0) on any of them. That machine has no graphics chip, so these are
  the figures with the simple portrait, which such a machine is given (D26).
- The Mac app, on GitHub's macOS 15 machines, Apple silicon and Intel: built from this repository,
  copied out of its disk image, started, signed in to the demo, answered "What appointments do I
  have?" through the web app, quit with nothing left running, and started again with the same key
  and data.
- Many requests at once for the same day's plan and learning, on that stack's PostgreSQL: 24
  simultaneous requests all answered, and 60 demo resets during the minute scheduler's run all
  succeeded, with no error in the API's or the worker's log (D5).

Not verified:

- Live calls to Google, Meta, Twilio, Anthropic, ElevenLabs, OpenAI, Deepgram and Open-Meteo: none
  of them was called while building (there were no provider accounts, and Open-Meteo was not
  tried). Those paths are written against the providers' documented APIs and tested with recorded
  payloads and fakes. Expect to adjust details on first contact with real accounts.
- WhatsApp calls in particular: Meta's calling documentation could not be opened from the build
  machine, so the calls webhook follows its documented payload as remembered, not as rechecked
  (D45). The field names are the first thing to check with a real number.
- The living portrait's frame rate on a real graphics chip. Every machine used here drew in
  software, where the living portrait reached 9 to 10 frames a second; that is why such machines
  get the simple portrait. On a real chip the avatar measures itself and draws fewer pixels, or
  hands over to the simple portrait, when it falls behind. How a mid-range laptop fares has not
  been measured.
- Real voices and a real microphone: the tests use stand-in speech engines, because a headless
  browser has neither.
- The Mac app on a person's Mac: the first start through Open Anyway, the microphone, and macOS
  12 to 14. The build checks that nothing in the app asks for a newer macOS than 12, but it only
  ever ran on macOS 15.
- The server installer (`deploy/install.sh`) on a real rented server: its scripts were checked
  for syntax and the combined compose file was checked by `docker compose config`, but no server
  was rented, so Docker's installation, the firewall and the HTTPS certificate were not seen
  working.
- The DigitalOcean CI/CD path in full: no Droplet was created and the images were never pushed to
  GitHub's registry. What was run: actionlint on both workflows; `docker compose config` on the
  three compose files (each service points at its image); `deploy/ci-setup.sh`, and the deploy
  over a real SSH connection to a test SSH server with that key, with stand-ins for `docker` and
  `curl`: the key ran the deploy (code moved to the commit, registry sign-in with the token from
  standard input, pull, restart, health check) and was refused a shell, any other command, a
  terminal and tunnelling; a fake host key was caught; a commit from another branch, a bad id and
  a failed health check all stopped the deploy.
- Moving to your own domain (`deploy/set-domain.sh`): run with stand-ins for DNS, `curl` and
  `docker`, it refused a missing name, a wrong address and a name pointing elsewhere (each with
  what to fix), and for a good name updated the settings, kept the old ones and restarted. No real
  domain, DNS record or certificate was involved.
- `deploy/set-google.sh`: run with stand-ins for `docker` and `curl`, it refused demo mode, a
  malformed Client ID and a malformed secret, saved good ones (keeping the old settings), restarted,
  and told an older Argus and a server that does not answer apart. Not run on a real server.
- Signing in with Google against Google itself: no Google OAuth client was available. The API's
  tests stand in for Google and check that only the owner's verified address gets a session, that
  an identity for another app, from another issuer, unverified or past its expiry is refused, and
  that the answer must reach the browser that asked. The sign-in page was driven in a browser: the
  button sends it to Google asking for `openid email` only, and a refusal comes back to the page
  with its reason.
- Render (`render.yaml`, `deploy/render/`): Render's own documentation could not be opened from
  the build machine, so the Blueprint follows its format as remembered; Render checks the file when
  the Blueprint is created and names anything it does not accept. Docker could not run there
  either, so the image was not built. What did run: the start script with the web app's
  standalone build and the API, as they sit in the image (both reachable, sign-in, pages and a
  chat answered through the web app, about 205 MB of memory in all), and its handling of a crash,
  a stop and a missing address.
- Screen readers: every screen passes axe's WCAG 2.2 A and AA rules and was built with screen
  readers in mind, but none has been tried with NVDA, JAWS, VoiceOver or TalkBack.
