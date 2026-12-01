# Hermes Handoff

Last updated: 2026-12-01. Read this before working on Hermes in a new session.

Hermes is NOOMA Engineering's AI meeting participant. It joins Google Meet,
listens, and answers out loud when someone says "Hermes". Owner: Adam Higdon
(adam@nooma.engineering).

---

## Working rules (non-negotiable)

1. **Propose first.** Before building, deploying, or changing anything, say
   exactly what you will do and ask "Should I do these?" Wait for a yes.
2. **Flag, don't fix.** Mention issues you notice. Don't fix things nobody asked for.
3. **No Groundhogs.** When removing a feature, delete all related code (HTML,
   JS, CSS, variables, closing braces). Never comment code out or guard dead
   code with null checks.
4. **GitHub CI/CD only.** Never deploy with manual `wrangler deploy` or zip
   uploads. Commit to this repo with a descriptive message; the workflow deploys.
5. **Surgical edits.** Don't delete or overwrite code unless you're sure it must go.
6. **Design system for anything visual:** black background, white text, purple
   `#7C3AED` accent only. No shading or background fills. Inter font. No emojis;
   professional SVG icons only. No em dashes in documents or UI copy.
7. **No secrets in the repo.** API keys and tokens live in GitHub repository
   secrets, Worker secrets, or the `HERMES_API_KEYS` KV namespace. Never commit them.
8. **Tone:** positive and upbeat with Adam.

---

## Current state (what works today)

Hermes v3 is live in production and was tested end to end on 2026-12-01:

- One click (via a client calling `hermes-api /spawn`) sends a Recall.ai bot
  named "Hermes" into the meeting. The host admits it from the lobby
  (about 30 to 45 seconds after the click).
- On join it announces itself out loud and in chat (Illinois two-party consent).
- It answers only when addressed as "Hermes". Measured 1.1 to 1.8 seconds from
  the speaker finishing to Hermes's voice.
- "Hermes, stop" cuts it off. "Hermes, put X in the chat" posts to meeting chat.
  "Hermes, you can leave" makes it leave.
- Web search: answers current-events questions and can post sources to chat.
- After the call, `nooma-transcripts` emails a Claude-written recap to
  adam@nooma.engineering.

**Chrome extension v2** (the "Bring in Hermes" button in Meet) is built in
`chrome-extension/` and passed Adam's live test with the NOOMA persona on
2026-12-01. See "Chrome extension v2" below.

---

## Architecture

```
Chrome extension (chrome-extension/)
   |  POST /spawn  (Authorization: Bearer <API key>)
   v
hermes-api  (Cloudflare Worker, this repo: hermes-api/)
   |-- looks up the API key in KV HERMES_API_KEYS -> persona config
   |-- asks Recall.ai to create a bot with output_media.audio kind "openai"
   |   (Recall streams meeting audio straight into an OpenAI Realtime call)
   |-- starts a MeetingBrain Durable Object for that bot
   v
MeetingBrain (Durable Object, hermes-api/src/brain.js), one per bot
   |-- finds the OpenAI call ID in Recall's logs, attaches over OpenAI's
   |   server-side control WebSocket
   |-- wake word gating, greeting, "stop", tools (chat, leave, web_search)
   |-- posts transcript turns to nooma-transcripts (service binding)
   |-- rolls over to a fresh OpenAI session before the 60-minute limit
```

### Code map (`hermes-api/src/`)

| File | Purpose |
|---|---|
| `index.js` | HTTP routes `/health`, `/spawn`, `/leave`; builds the Recall bot request |
| `brain.js` | `MeetingBrain` Durable Object: OpenAI control socket, gating, tools, transcripts, rollover |
| `session.js` | OpenAI Realtime session settings (model `gpt-realtime-2.1`, voice, turn detection, tool schemas) |
| `personas.js` | Persona prompts (`adam`, `nooma`, `matador`) plus shared meeting rules |
| `wake.js` | "Hermes" wake word and "Hermes, stop" matching |
| `hermesTile.js` | Base64 JPEG shown as Hermes's video tile (source: `hermes-api/assets/hermes_tile.jpg`) |

### Code map (`chrome-extension/`)

Details in `chrome-extension/README.md`.

| File | Purpose |
|---|---|
| `background.js` | Service worker: all `/spawn` and `/leave` calls, bot records per meeting, error codes |
| `content.js` | Meet button and toasts (closed shadow root, re-injected if Meet removes it) |
| `popup.html` / `.css` / `.js` | Persona picker: add, rename, delete, "Joins as" dropdown |
| `icons.js` | Line icons shared by the button and popup |

### Deployed infrastructure (Cloudflare account `d1a509c436effca0b0181836b2473e9d`)

| Piece | URL / ID | Notes |
|---|---|---|
| `hermes-api` (production) | `https://hermes-api.adam-d1a.workers.dev` | Deployed from `main` by manual workflow run |
| `hermes-api-staging` | `https://hermes-api-staging.adam-d1a.workers.dev` | Deployed on every push to `phase2` |
| KV `HERMES_API_KEYS` | `1a141c5036154c459fdc789c5d27812b` | API key -> JSON config (shared by prod and staging) |
| `nooma-transcripts` Worker | `https://nooma-transcripts.adam-d1a.workers.dev` | Stores turns, Claude recap, Resend email, viewer page. Not in this repo yet |
| Recall.ai | region `us-west-2` | OpenAI key saved under Agents > OpenAI in the Recall dashboard |

Legacy pieces still deployed but no longer used by Hermes v3 (cleanup pending,
needs Adam's OK): `nooma-agent` (Pages), `nooma-realtime`, `nooma-spawn`, `vox-relay`.

### Deploys

`.github/workflows/deploy.yml`:
- Push to `phase2` -> deploys **staging**.
- Run the workflow manually on `main` -> deploys **production**.

Repository secrets: `CLOUDFLARE_API_TOKEN`, `RECALL_API_KEY`, `OPENAI_API_KEY`, `NOOMA_TOKEN`.

Flow: work on `phase2`, test on staging, fast-forward `main`, run the workflow on `main`.

---

## API contract (what the extension calls)

Base URL: `https://hermes-api.adam-d1a.workers.dev` (CORS open to all origins).

**Bring Hermes in**
```
POST /spawn
Authorization: Bearer <API key>
Content-Type: application/json

{ "meeting_url": "https://meet.google.com/abc-defg-hij" }
```
Success `200`:
```json
{ "bot_id": "uuid", "bot_name": "Hermes", "meeting_url": "...", "status": "spawned" }
```
Errors return JSON `{ "error": "..." }` with: `401` missing key, `403` invalid
key, `400` missing/invalid body, `502` Recall or brain startup failure.

**Remove Hermes**
```
POST /leave
Authorization: Bearer <API key>
Content-Type: application/json

{ "bot_id": "uuid" }
```
Success `200`: `{ "status": "left", "bot_id": "uuid" }`

**Health:** `GET /health` -> `{ "status": "ok", ... }`

### Personas and API keys

Each API key in KV maps to a config like:
```json
{ "name": "Adam Higdon", "bot_name": "Hermes", "persona": "nooma", "reasoning_effort": "low" }
```
Two keys exist today: one for the **NOOMA** persona (client and prospect calls)
and Adam's original key (**Adobe/Matador** context). Adam has both keys. They are
never stored in the repo.

---

## Chrome extension v2 (built 2026-12-01)

Built to the approved spec in `chrome-extension/`; passed Adam's live test in
his NOOMA Chrome profile on 2026-12-01.
Adam installs it with "Load unpacked" in his NOOMA Chrome profile (signed in as
adam@nooma.engineering); install and update steps are in
`chrome-extension/README.md`. Chrome Web Store publishing is optional and later.
No backend changes were needed.

- **Meet button:** a fixed pill at the top center, only on meeting pages
  (`/abc-defg-hij`, also `/_meet/abc-defg-hij`), with the selected persona under
  the label ("as NOOMA"). "Bring in Hermes" calls `POST /spawn` with the clean
  meeting URL; "Remove Hermes" calls `POST /leave` with the remembered `bot_id`.
- **Toasts:** "Hermes is on his way", then about 20 seconds later "Admit Hermes
  from the lobby"; "Hermes left"; clear errors (invalid key, no connection,
  25-second timeout, start failures with the server's message).
- **Popup:** saved personas (friendly name plus masked key) with add, rename,
  and delete, and a "Joins as" dropdown. Stored in `chrome.storage.sync`. To
  change a key, delete the persona and add it again.
- **Keys stay out of the Meet page:** the background service worker makes all
  hermes-api calls. Bot records live in `chrome.storage.session` keyed by
  meeting code and expire after 12 hours (recurring meetings reuse codes).
- **Permissions:** `storage`, plus host permissions for `meet.google.com` and
  `hermes-api.adam-d1a.workers.dev`. Nothing else. It always calls production hermes-api.
- **Tested** in headless Chromium with Playwright: the unpacked extension on a
  stand-in Meet page with a strict Google-style CSP and Trusted Types, with
  hermes-api mocked through `context.route` (which also intercepts the service
  worker's requests). Adam's live test in Meet passed on 2026-12-01.

---

## Next task: Matador persona (in progress, approved by Adam)

A dedicated Matador Hermes for calls with Nick Cohen and his staff.

- Done: the `matador` brief in `hermes-api/src/personas.js`, on `phase2`
  (staging). Matador is Nick's SEO agency for law firms (websites, Google
  rankings, AI search, intake and lead handling). Matador AI Visibility is
  white-labeled Faneros. Adam built their CallRail call intelligence dashboard
  (about 230 law firm clients) and Matador Leads. Hermes addresses "the
  Matador team" until someone's name comes up.
- Remaining:
  1. Adam adds a key to KV `HERMES_API_KEYS` with the value
     `{ "name": "Adam Higdon", "bot_name": "Hermes", "persona": "matador", "reasoning_effort": "low" }`.
  2. Test on staging: `POST /spawn` on `hermes-api-staging` with that key.
  3. Fast-forward `main` and run the deploy workflow on `main` (production).
  4. Adam adds "Matador" in the extension popup. No extension changes needed.
- Open question: what Matador Leads does. The brief only names it for now.
- Stopgap until production: Adam's original key (the `adam` persona) already
  knows Matador, the CallRail work, and Nick, but it also knows his Adobe role.

---

## Open items (each needs Adam's OK before starting)

1. **Cleanup:** delete legacy `nooma-agent`, `nooma-realtime`, `nooma-spawn`,
   `vox-relay`; retire the old Mac launcher (`~/projects/vox/start_meeting.sh`,
   now broken because `NOOMA_TOKEN` was rotated).
2. **Calendar auto-join** via Recall's Google Calendar integration for
   adam@nooma.engineering, with a rule (for example only events with "Hermes"
   in the title). Persona follows the calendar.
3. **Speaker names:** subscribe to Recall `participant_events.speech_on/off`
   so transcripts use real names instead of "A Higdon" for everyone.
4. **Knowledge bases per persona:** docs (repo files, PDFs, site content) in R2,
   indexed with Cloudflare AI Search, exposed as a `search_knowledge` tool.
   NOOMA Hermes sees only public-safe material; each client Hermes sees only its own.
5. **Pre-call brief:** a box in the extension to add notes or an agenda for one call.

## Flags (noticed, not fixed)

- `/leave` only checks that an API key is present, not that it's valid in KV.
- Recap email and viewer page in `nooma-transcripts` use orange accents (off design system).
- `nooma-transcripts` is not in this repo yet.
- Web search uses `gpt-6.2-astra`. Live searches took 8.7s and 16s before tuning;
  it now tries `minimal` reasoning effort first with automatic fallback to `low`.
  Check the `web_search` log lines for the new timings.
- hermes-api has no status endpoint, so the extension can't tell when Hermes
  leaves on his own ("Hermes, you can leave", or the meeting ends). The button
  keeps saying "Remove Hermes" until clicked, which is harmless. A
  `GET /status?bot_id=` endpoint would fix it.
- There's no way to check an API key when it's saved without spawning a bot,
  so a bad key only shows up on the first click.
- Unpacked extensions tie saved personas to the folder's path. Moving the
  extension folder loses them; update the files in place.

## Gotchas learned the hard way

- **Reading logs:** Workers observability stores the brain's JSON logs in the
  event's `source` object, not `$metadata.message`. Filter on `source.hermes`.
- **Durable Objects after a deploy:** an existing meeting's brain can keep
  running old code. Test changes with a fresh bot.
- **GitHub expressions treat `''` as false.** That's why the workflow uses
  `github.ref_name != 'main' && 'staging' || ''`.
- **New Workers take a minute to propagate.** Early requests can return
  Cloudflare error 1042 or random 404s; retry after about 60 seconds.
- **Workspace meetings:** the bot sits in the lobby until admitted; the brain
  can only attach after that.
- **Recall:** `automatic_audio_output` conflicts with `output_media`. Never send both.
- **Extension updates:** Chrome doesn't inject content scripts into tabs that
  were already open, so refresh Meet tabs after installing or reloading the
  extension (between calls, since a refresh drops you from the call briefly).
- **Testing the extension:** headless Playwright can't bring an unpacked
  extension back after `chrome.runtime.reload()`, so check reloads by hand.
