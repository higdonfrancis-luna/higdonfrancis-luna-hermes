# Hermes

Hermes is NOOMA Engineering's AI meeting participant. It joins Google Meet,
Zoom, or Teams, listens, and answers out loud when someone says "Hermes".

## How it works

1. The Chrome extension (or any client with an API key) calls `hermes-api /spawn`.
2. `hermes-api` asks Recall.ai to send a bot whose audio runs through
   Recall's direct OpenAI Realtime integration (`gpt-realtime-2.1`).
3. A `MeetingBrain` Durable Object attaches to that OpenAI call over the
   server-side control WebSocket. It:
   - answers only when addressed as "Hermes" (and stops on "Hermes, stop")
   - announces itself on join, out loud and in chat
   - posts chat messages and leaves the call when asked
   - searches the web when asked about things it doesn't know (OpenAI
     Responses API `web_search`), speaks a short answer, and can post sources to chat
   - streams transcript turns to `nooma-transcripts` for the recap email
   - rolls over to a fresh OpenAI session before the 60-minute limit
   - logs per-answer latency (`"hermes":"latency"` in Workers logs)

## Personas

Each API key in the `HERMES_API_KEYS` KV namespace maps to a JSON config:

```json
{ "name": "Adam Higdon", "bot_name": "Hermes", "persona": "nooma", "reasoning_effort": "low" }
```

- `persona`: `adam` (default, Adobe/Matador context), `nooma` (NOOMA Engineering client calls), or `matador` (calls with Nick Cohen's Matador team)
- `reasoning_effort`: `minimal`, `low` (default), `medium`, `high`, `xhigh`

Persona prompts live in `hermes-api/src/personas.js`.

## Chrome extension

`chrome-extension/` adds a **Bring in Hermes** button to Google Meet, plus a
popup for saving personas (a name and its API key) and choosing which one
joins. It's installed with "Load unpacked", not deployed by the workflow.
Install and update steps: `chrome-extension/README.md`.

## Deploys

GitHub Actions (`.github/workflows/deploy.yml`):

- Push to `phase2` deploys **staging** (`hermes-api-staging`).
- Run the workflow manually on `main` to deploy **production** (`hermes-api`).

Repository secrets: `CLOUDFLARE_API_TOKEN`, `RECALL_API_KEY`, `OPENAI_API_KEY`, `NOOMA_TOKEN`.

One-time Recall setup: save the same OpenAI project key under
**Agents > OpenAI** in the Recall dashboard (us-west-2 region).
