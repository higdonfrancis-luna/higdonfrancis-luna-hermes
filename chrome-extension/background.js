// Hermes Chrome extension: background service worker.
//
// The Meet page script (content.js) never handles API keys. It asks this
// worker to bring Hermes into, or remove him from, a meeting by its code.
// This worker reads the selected persona's key from chrome.storage.sync,
// calls hermes-api, and remembers each meeting's bot in
// chrome.storage.session so the button survives a page refresh. Only status
// codes and persona names go back to the page.

const API_BASE = 'https://hermes-api.adam-d1a.workers.dev';
const MEETING_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const REQUEST_TIMEOUT_MS = 25000;
const FONT_PATH = 'fonts/InterVariable.woff2';

// Recurring meetings reuse the same code, so a remembered bot expires after
// 12 hours instead of lingering until the browser restarts.
const BOT_RECORD_TTL_MS = 12 * 60 * 60 * 1000;

let fontData = null;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!fromMeetTab(sender) || !message) return false;
  handleMessage(message)
    .then(sendResponse)
    .catch((error) => {
      console.error('[Hermes]', error);
      sendResponse({ ok: false, code: 'extension_error' });
    });
  return true; // The response is sent asynchronously.
});

// When personas or the selection change in the popup, open Meet tabs refresh
// their "as <persona>" label.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && (changes.personas || changes.selectedPersonaId)) notifyMeetTabs();
});

function fromMeetTab(sender) {
  return sender.id === chrome.runtime.id && typeof sender.url === 'string' && sender.url.startsWith('https://meet.google.com/');
}

async function handleMessage(message) {
  switch (message.type) {
    case 'state':
      return meetingState(message.meetingCode);
    case 'spawn':
      return spawn(message.meetingCode);
    case 'leave':
      return leave(message.meetingCode);
    case 'font':
      return font();
    default:
      return { ok: false, code: 'unknown_request' };
  }
}

// ───────────── Meeting actions ─────────────

async function meetingState(meetingCode) {
  const record = MEETING_CODE.test(meetingCode) ? await getBotRecord(meetingCode) : null;
  const { personas, selected } = await loadPersonas();
  if (record) {
    const persona = personas.find((p) => p.id === record.personaId);
    return { ok: true, inMeeting: true, personaName: persona ? persona.name : record.personaName };
  }
  return { ok: true, inMeeting: false, personaName: selected ? selected.name : null };
}

async function spawn(meetingCode) {
  if (!MEETING_CODE.test(meetingCode)) return { ok: false, code: 'not_a_meeting' };
  if (await getBotRecord(meetingCode)) {
    return { ...(await meetingState(meetingCode)), ok: false, code: 'already_in' };
  }

  const { selected } = await loadPersonas();
  if (!selected) return { ok: false, code: 'no_persona', inMeeting: false, personaName: null };
  const state = { inMeeting: false, personaName: selected.name };

  let response;
  try {
    response = await postJson('/spawn', selected.key, { meeting_url: 'https://meet.google.com/' + meetingCode });
  } catch (error) {
    return { ...state, ok: false, code: requestErrorCode(error) };
  }

  const botId = response.body && response.body.bot_id;
  if (!response.ok || !botId) {
    console.warn('[Hermes] /spawn failed', response.status, response.body);
    return { ...state, ok: false, code: spawnErrorCode(response), detail: errorDetail(response) };
  }

  await saveBotRecord(meetingCode, {
    botId,
    personaId: selected.id,
    personaName: selected.name,
    apiKey: selected.key,
    savedAt: Date.now(),
  });
  return { ok: true, inMeeting: true, personaName: selected.name };
}

async function leave(meetingCode) {
  if (!MEETING_CODE.test(meetingCode)) return { ok: false, code: 'not_a_meeting' };

  // No record means Hermes was already removed (or the record expired).
  const record = await getBotRecord(meetingCode);
  if (record) {
    let response;
    try {
      response = await postJson('/leave', record.apiKey, { bot_id: record.botId });
    } catch (error) {
      return { ...(await meetingState(meetingCode)), ok: false, code: requestErrorCode(error) };
    }
    if (!response.ok) {
      console.warn('[Hermes] /leave failed', response.status, response.body);
      return { ...(await meetingState(meetingCode)), ok: false, code: 'leave_failed', detail: errorDetail(response) };
    }
    await clearBotRecord(meetingCode);
  }
  return { ...(await meetingState(meetingCode)), ok: true };
}

// ───────────── hermes-api ─────────────

async function postJson(path, apiKey, payload) {
  const response = await fetch(API_BASE + path, {
    method: 'POST',
    headers: {
      'Authorization': 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null; // Non-JSON error page (for example a Cloudflare error).
  }
  return { ok: response.ok, status: response.status, body };
}

function requestErrorCode(error) {
  return error && error.name === 'TimeoutError' ? 'timeout' : 'network';
}

// hermes-api passes Recall.ai's own 4xx statuses through with a "Recall.ai:"
// prefix, so a Recall 401 or 403 is a server problem, not a bad persona key.
function spawnErrorCode({ ok, status, body }) {
  const error = body && typeof body.error === 'string' ? body.error : '';
  if (ok) return 'bad_response';
  if (status === 429) return 'busy';
  if (error.startsWith('Recall.ai:')) return 'start_failed';
  if (status === 401) return 'missing_key';
  if (status === 403) return 'invalid_key';
  if (status === 502) return 'start_failed';
  if (status >= 500) return 'server_error';
  return 'request_failed';
}

function errorDetail({ status, body }) {
  const error = body && typeof body.error === 'string' ? body.error : `HTTP ${status}`;
  return error.length > 160 ? error.slice(0, 157) + '...' : error;
}

// ───────────── Storage ─────────────

async function loadPersonas() {
  const data = await chrome.storage.sync.get(['personas', 'selectedPersonaId']);
  const personas = Array.isArray(data.personas) ? data.personas : [];
  const selected = personas.find((p) => p.id === data.selectedPersonaId) || personas[0] || null;
  return { personas, selected };
}

function recordKey(meetingCode) {
  return 'bot:' + meetingCode;
}

async function getBotRecord(meetingCode) {
  const key = recordKey(meetingCode);
  const record = (await chrome.storage.session.get(key))[key];
  if (!record) return null;
  if (Date.now() - record.savedAt > BOT_RECORD_TTL_MS) {
    await chrome.storage.session.remove(key);
    return null;
  }
  return record;
}

function saveBotRecord(meetingCode, record) {
  return chrome.storage.session.set({ [recordKey(meetingCode)]: record });
}

function clearBotRecord(meetingCode) {
  return chrome.storage.session.remove(recordKey(meetingCode));
}

// ───────────── Meet tabs ─────────────

async function notifyMeetTabs() {
  const tabs = await chrome.tabs.query({ url: 'https://meet.google.com/*' });
  for (const tab of tabs) {
    // Tabs opened before the extension was installed have no listener.
    chrome.tabs.sendMessage(tab.id, { type: 'refresh' }).catch(() => {});
  }
}

// The Meet page can't load extension files directly without exposing them to
// every page, so the button's Inter font is passed over as base64 instead.
async function font() {
  if (!fontData) {
    const response = await fetch(chrome.runtime.getURL(FONT_PATH));
    fontData = toBase64(await response.arrayBuffer());
  }
  return { ok: true, data: fontData };
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
