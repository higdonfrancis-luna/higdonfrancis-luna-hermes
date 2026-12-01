# Hermes Chrome extension (v2)

Adds a **Bring in Hermes** button to Google Meet. One click sends Hermes into
the meeting as the persona you picked; the same button removes him.

## Install

1. Unzip the extension somewhere permanent, for example
   `~/Applications/hermes-chrome-extension`. Keep it there: for unpacked
   extensions, Chrome ties your saved personas to the folder's location, so
   moving the folder means adding your keys again.
2. In your NOOMA Chrome profile, open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `chrome-extension` folder (the one
   with `manifest.json` in it).
5. Pin Hermes to the toolbar: click the puzzle piece icon, then the pin next to Hermes.
6. Refresh any Meet tabs that were already open.

## Add a persona

1. Click the Hermes icon in the toolbar.
2. Under **Add a persona**, type a name (for example NOOMA), paste its API
   key, and click **Add persona**.
3. **Joins as** picks which persona the Meet button brings in.

Keys are masked once saved. To change a key, delete the persona and add it
again. Each API key decides on the server which Hermes joins (persona prompt
and settings in the `HERMES_API_KEYS` KV namespace), so a new client Hermes is
just one more entry here.

## Use it in Meet

1. Open a meeting (`meet.google.com/abc-defg-hij`). The button sits at the
   top center of the screen with the selected persona under it ("as NOOMA").
   It doesn't appear on the Meet home page.
2. Click **Bring in Hermes**. You'll see "Hermes is on his way", then
   "Admit Hermes from the lobby". Admit him when Meet asks, usually 30 to 45
   seconds after the click.
3. Click **Remove Hermes** to take him out. The extension remembers each
   meeting's Hermes, so this still works after a page refresh.

## Update to a new version

1. Replace the files in the same folder. Don't move or rename it.
2. On `chrome://extensions`, click the reload icon on the Hermes card.
3. Refresh open Meet tabs. A tab that wasn't refreshed shows "Hermes was
   updated" when you click the button. Refreshing a Meet tab drops you from
   the call for a moment, so update between calls.

## Good to know

- If Hermes leaves on his own ("Hermes, you can leave", or the meeting ends),
  the button keeps saying **Remove Hermes** because hermes-api has no status
  endpoint yet. Clicking it is harmless and resets the button.
- A remembered Hermes expires after 12 hours, so recurring meetings that
  reuse the same link start fresh.
- There's no way to check a key without bringing in a bot, so a bad key shows
  up on your first click as "That API key didn't work".
- The extension talks to production hermes-api
  (`https://hermes-api.adam-d1a.workers.dev`), the only API host it has
  permission for.

## How it works

| File | Purpose |
|---|---|
| `manifest.json` | Manifest V3. Permissions: `storage`, plus host access to `meet.google.com` and hermes-api only. |
| `background.js` | Service worker. Makes every `/spawn` and `/leave` call, maps errors to codes, remembers each meeting's bot. |
| `content.js` | The button and toasts on Meet pages. Follows Meet's in-page navigation and re-injects the button if Meet removes it. |
| `icons.js` | Line icons shared by the button and the popup, built with DOM calls. |
| `popup.html`, `popup.css`, `popup.js` | The persona picker. |
| `icons/` | `hermes.svg` (128 px icon), `hermes-small.svg` (pixel-tuned for 16, 32 and 48 px), and the PNGs rendered from them. |
| `fonts/` | Inter variable font (Latin subset) and its SIL Open Font License. |

Storage:

- `chrome.storage.sync`: `personas` (`[{ id, name, key }]`) and `selectedPersonaId`.
- `chrome.storage.session` (memory only, cleared when Chrome quits, not
  readable by web pages): `bot:<meeting code>` with the bot ID, the persona
  that joined and its key (used to remove him), and when.

Security:

- API keys never reach the Meet page. The page script asks the background
  worker to bring Hermes to meeting X; the worker reads the key and calls
  hermes-api. Only status codes and persona names go back to the page.
- The button lives in a closed shadow root and is built without HTML strings,
  so Meet's styles can't touch it and Meet's Trusted Types policy can't block it.
- The Inter font reaches the page as bytes from the background worker, so no
  extension files are exposed to websites.
