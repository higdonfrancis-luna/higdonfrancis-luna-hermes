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

**The missing piece:** the Chrome extension that shows the "Bring in Hermes"
button in Meet. The old v1 extension's code was lost. Building v2 is the next
task (spec below).

---

## Architecture

```
Chrome extension (to build)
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
| `personas.js` | Persona prompts (`adam`, `nooma`) plus shared meeting rules |
| `wake.js` | "Hermes" wake word and "Hermes, stop" matching |
| `hermesTile.js` | Base64 JPEG shown as Hermes's video tile (source: `hermes-api/assets/hermes_tile.jpg`) |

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

## Next task: Chrome extension v2 (approved spec)

Build in a new top-level folder `chrome-extension/` in this repo.

**Behavior**
- Manifest V3. Content script on `https://meet.google.com/*`.
- Show a **"Bring in Hermes"** button only on actual meeting pages (path matches
  a meeting code like `abc-defg-hij`), not on the Meet landing page.
- Clicking it calls `POST /spawn` with the current meeting URL (strip query
  string) and the selected persona's key.
- While Hermes is in, the button becomes **"Remove Hermes"**, which calls
  `POST /leave` with the stored `bot_id`. Remember the bot ID per meeting so it
  survives a page refresh (for example `chrome.storage.session` keyed by meeting code).
- On-screen status toasts: "Hermes is on his way", "Admit Hermes from the lobby",
  "Hermes left", and clear error messages (invalid key, network error).
- Meet's DOM changes often: inject the button as a fixed-position element of
  your own rather than inside Meet's toolbar, and re-inject if it disappears.

**Popup (persona picker)**
- A list of saved personas, each with a friendly name and an API key
  (for example "NOOMA" and "Adobe/Matador"). Add, rename, and delete entries.
- A dropdown chooses which persona joins. Persist everything in `chrome.storage.sync`.
- Keys are masked in the UI after saving.
- Designed so adding a future client Hermes (for example Matador) is just one more entry.

**Design:** black background, white text, purple `#7C3AED` accent, Inter font,
clean SVG icon (no emojis), no shading or fills beyond the black background.

**Permissions:** `storage`; host permissions for `https://meet.google.com/*` and
`https://hermes-api.adam-d1a.workers.dev/*`. Nothing else.

**Delivery:** commit to `phase2`, then give Adam a zip of `chrome-extension/` to
install with "Load unpacked" in his NOOMA Chrome profile (signed in as
adam@nooma.engineering). Chrome Web Store publishing is optional and later.

**No backend changes are needed** for this task.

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
