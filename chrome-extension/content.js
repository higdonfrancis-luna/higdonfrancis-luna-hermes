// Hermes Chrome extension: the "Bring in Hermes" button on Google Meet.
//
// Meet rewrites its page constantly, so the button lives in its own fixed
// element on <html> (not inside Meet's toolbar), inside a closed shadow root
// so Meet's styles can't reach it. A one-second check follows Meet's in-page
// navigation and puts the button back if it ever disappears.
//
// This script never sees API keys. The background worker makes every
// hermes-api call and only sends back a status and the persona's name.

(() => {
  // Meeting pages look like /abc-defg-hij (the installed Meet app uses /_meet/abc-defg-hij).
  const MEETING_PATH = /^\/(?:_meet\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i;
  const CHECK_EVERY_MS = 1000;
  // Hermes reaches the lobby about 30 to 45 seconds after the click.
  const ON_THE_WAY_MS = 20000;
  const LOBBY_REMINDER_MS = 60000;
  const NOTICE_MS = 6000;
  const ERROR_MS = 12000;
  const FONT_FAMILY = 'Hermes Inter';

  const NOTICES = {
    onTheWay: { icon: 'clock', title: 'Hermes is on his way', body: 'He’ll ask to join in about 30 seconds.', ms: ON_THE_WAY_MS },
    lobby: { icon: 'admit', title: 'Admit Hermes from the lobby', body: 'Click Admit when Meet shows his request.', ms: LOBBY_REMINDER_MS },
    left: { icon: 'check', title: 'Hermes left', body: '', ms: NOTICE_MS },
    alreadyIn: { icon: 'info', title: 'Hermes is already in this meeting', body: 'Use Remove Hermes to take him out.', ms: NOTICE_MS },
  };

  // Error codes where the server's own message helps explain what happened.
  const SHOW_DETAIL = new Set(['start_failed', 'server_error', 'request_failed', 'bad_response', 'leave_failed']);

  // Inline !important styles beat anything Meet's own CSS could apply.
  const HOST_STYLE = [
    ['all', 'initial'],
    ['position', 'fixed'],
    ['top', '0'],
    ['left', '0'],
    ['right', '0'],
    ['z-index', '2147483647'],
    ['display', 'block'],
    ['pointer-events', 'none'],
  ];

  const CSS = `
    .stack {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      padding: 12px 16px 0;
      font-family: "${FONT_FAMILY}", Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      font-size: 14px;
      line-height: 1.3;
      color: #FFFFFF;
      -webkit-font-smoothing: antialiased;
    }

    .pill,
    .toast {
      box-sizing: border-box;
      border: 1px solid #7C3AED;
      background: #000000;
      color: #FFFFFF;
      pointer-events: auto;
    }

    .pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-height: 40px;
      margin: 0;
      padding: 6px 18px 6px 14px;
      border-radius: 999px;
      font: inherit;
      text-align: left;
      cursor: pointer;
      -webkit-appearance: none;
      appearance: none;
    }

    .pill:hover:not(:disabled) {
      border-width: 2px;
      padding: 5px 17px 5px 13px;
    }

    .pill:focus-visible {
      outline: 2px solid #7C3AED;
      outline-offset: 3px;
    }

    .pill:disabled {
      cursor: default;
    }

    .pill[aria-busy="true"] {
      cursor: progress;
    }

    .mark,
    .spinner {
      display: block;
      flex: none;
    }

    .spinner {
      display: none;
      color: #7C3AED;
      animation: hermes-spin 0.9s linear infinite;
    }

    .pill[aria-busy="true"] .mark {
      display: none;
    }

    .pill[aria-busy="true"] .spinner {
      display: block;
    }

    .text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .label {
      font-size: 14px;
      font-weight: 500;
      line-height: 18px;
      white-space: nowrap;
    }

    .persona {
      max-width: 220px;
      overflow: hidden;
      font-size: 11px;
      line-height: 14px;
      color: rgba(255, 255, 255, 0.72);
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .persona:empty {
      display: none;
    }

    .toast {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      width: max-content;
      max-width: min(360px, calc(100vw - 32px));
      padding: 10px 8px 10px 12px;
      border-radius: 12px;
    }

    .toast[hidden] {
      display: none;
    }

    .toast-icon {
      display: block;
      flex: none;
      margin-top: 1px;
      color: #7C3AED;
    }

    .toast-icon svg {
      display: block;
    }

    .toast-text {
      flex: 1;
      min-width: 0;
    }

    .toast-title,
    .toast-body,
    .toast-detail {
      margin: 0;
    }

    .toast-title {
      font-size: 13px;
      font-weight: 500;
      line-height: 18px;
    }

    .toast-body {
      margin-top: 2px;
      font-size: 12px;
      line-height: 16px;
      color: rgba(255, 255, 255, 0.72);
    }

    .toast-detail {
      margin-top: 6px;
      font-size: 11px;
      line-height: 15px;
      color: rgba(255, 255, 255, 0.56);
      overflow-wrap: anywhere;
    }

    .toast-body:empty,
    .toast-detail:empty {
      display: none;
    }

    .toast-close {
      display: grid;
      flex: none;
      place-items: center;
      width: 24px;
      height: 24px;
      margin: -3px 0 -3px 4px;
      padding: 0;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: rgba(255, 255, 255, 0.72);
      cursor: pointer;
    }

    .toast-close:hover {
      color: #FFFFFF;
    }

    .toast-close:focus-visible {
      outline: 2px solid #7C3AED;
      outline-offset: 1px;
    }

    @keyframes hermes-spin {
      to {
        transform: rotate(360deg);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .spinner {
        animation-duration: 2.4s;
      }
    }
  `;

  let ui = null;
  let meetingCode = null;
  let inMeeting = false;
  let personaName = null;
  let stateLoaded = false;
  let busy = false;
  let fontRequested = false;
  let lobbyTimer = 0;
  let toastTimer = 0;

  // The background worker asks open Meet tabs to refresh when personas change.
  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'refresh' && meetingCode && !busy) refreshState();
  });

  setInterval(tick, CHECK_EVERY_MS);
  tick();

  // ───────────── Page tracking ─────────────

  function tick() {
    const code = currentMeetingCode();
    if (code !== meetingCode) enterMeeting(code);
    if (code) mount();
    else unmount();
  }

  function currentMeetingCode() {
    const match = MEETING_PATH.exec(location.pathname);
    return match ? match[1].toLowerCase() : null;
  }

  // Meet moved to another page (or another meeting) without a reload.
  function enterMeeting(code) {
    meetingCode = code;
    inMeeting = false;
    personaName = null;
    stateLoaded = false;
    busy = false;
    clearTimeout(lobbyTimer);
    hideToast();
    render();
    if (code) refreshState();
  }

  function mount() {
    if (!ui) {
      ui = buildUi();
      render();
    }
    if (!ui.host.isConnected) document.documentElement.append(ui.host);
    if (!fontRequested) {
      fontRequested = true;
      loadFont();
    }
  }

  function unmount() {
    if (ui && ui.host.isConnected) ui.host.remove();
  }

  // ───────────── Actions ─────────────

  async function refreshState() {
    const code = meetingCode;
    const state = await ask({ type: 'state', meetingCode: code });
    if (code !== meetingCode || busy) return;
    applyState(state);
    render();
  }

  async function onButtonClick() {
    tick(); // Act on the page as it is now, not as of the last check.
    if (busy || !meetingCode || !stateLoaded) return;
    const code = meetingCode;
    const action = inMeeting ? 'leave' : 'spawn';
    busy = true;
    clearTimeout(lobbyTimer);
    hideToast();
    render();

    const result = await ask({ type: action, meetingCode: code });
    if (code !== meetingCode) return; // Meet navigated away, which reset everything.
    busy = false;
    applyState(result);
    render();

    if (result.ok && action === 'spawn') {
      showNotice('onTheWay');
      lobbyTimer = setTimeout(() => showNotice('lobby'), ON_THE_WAY_MS);
    } else if (result.ok) {
      showNotice('left');
    } else if (result.code === 'already_in') {
      showNotice('alreadyIn');
    } else {
      showError(action, result);
    }
  }

  function applyState(state) {
    if (typeof state.inMeeting === 'boolean') {
      inMeeting = state.inMeeting;
      personaName = state.personaName || null;
    }
    stateLoaded = true;
  }

  async function ask(message) {
    try {
      const response = await chrome.runtime.sendMessage(message);
      return response || { ok: false, code: 'extension_error' };
    } catch {
      // After the extension is reloaded or updated, this page's copy of the
      // script can't reach it until the page is refreshed.
      return { ok: false, code: chrome.runtime && chrome.runtime.id ? 'extension_error' : 'orphaned' };
    }
  }

  // ───────────── Interface ─────────────

  function render() {
    if (!ui) return;
    if (busy) ui.label.textContent = inMeeting ? 'Removing Hermes' : 'Bringing in Hermes';
    else ui.label.textContent = inMeeting ? 'Remove Hermes' : 'Bring in Hermes';
    if (!stateLoaded) ui.persona.textContent = '';
    else ui.persona.textContent = personaName ? `as ${personaName}` : 'No persona yet';
    ui.button.disabled = busy || !stateLoaded;
    ui.button.setAttribute('aria-busy', String(busy));
  }

  function showNotice(kind) {
    showToast(NOTICES[kind]);
  }

  function showError(action, result) {
    const detail = SHOW_DETAIL.has(result.code) && result.detail ? result.detail : '';
    showToast({ icon: 'alert', ms: ERROR_MS, alert: true, detail, ...errorCopy(action, result) });
  }

  function errorCopy(action, { code, personaName: name }) {
    const persona = name || 'this persona';
    switch (code) {
      case 'no_persona':
        return { title: 'Add a persona first', body: 'Click the Hermes icon in your Chrome toolbar and add your API key.' };
      case 'invalid_key':
        return { title: 'That API key didn’t work', body: `Check the ${persona} key in the Hermes popup.` };
      case 'missing_key':
        return { title: 'No API key was sent', body: `Delete and re-add ${persona} in the Hermes popup.` };
      case 'network':
        return { title: 'Can’t reach Hermes', body: 'Check your internet connection and try again.' };
      case 'timeout':
        return action === 'spawn'
          ? { title: 'Hermes didn’t answer in time', body: 'If he shows up in the lobby, admit him. Otherwise, try again.' }
          : { title: 'Removing Hermes took too long', body: 'Try again, or remove him from the People panel in Meet.' };
      case 'busy':
        return { title: 'Hermes is busy right now', body: 'Try again in a minute.' };
      case 'server_error':
        return { title: 'Something went wrong on the Hermes server', body: 'Try again in a moment.' };
      case 'leave_failed':
        return { title: 'Couldn’t remove Hermes', body: 'Try again, or remove him from the People panel in Meet.' };
      case 'orphaned':
        return { title: 'Hermes was updated', body: 'Refresh this page to keep using it.' };
      default:
        return action === 'spawn'
          ? { title: 'Hermes couldn’t start', body: 'Try again in a moment.' }
          : { title: 'Couldn’t remove Hermes', body: 'Try again in a moment.' };
    }
  }

  function showToast({ icon, title, body = '', detail = '', ms, alert = false }) {
    if (!ui) return;
    clearTimeout(toastTimer);
    ui.toastIcon.replaceChildren(HermesIcons.create(icon));
    ui.toastTitle.textContent = title;
    ui.toastBody.textContent = body;
    ui.toastDetail.textContent = detail;
    ui.toast.setAttribute('role', alert ? 'alert' : 'status');
    ui.toast.hidden = false;
    toastTimer = setTimeout(hideToast, ms);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    if (ui) ui.toast.hidden = true;
  }

  function buildUi() {
    const host = document.createElement('hermes-meet-button');
    for (const [property, value] of HOST_STYLE) host.style.setProperty(property, value, 'important');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];

    const mark = HermesIcons.create('mark');
    mark.classList.add('mark');
    const spinner = HermesIcons.create('spinner');
    spinner.classList.add('spinner');
    const label = element('span', 'label');
    const persona = element('span', 'persona');
    const text = element('span', 'text');
    text.append(label, persona);
    const button = element('button', 'pill');
    button.type = 'button';
    button.append(mark, spinner, text);
    button.addEventListener('click', onButtonClick);

    const toastIcon = element('span', 'toast-icon');
    const toastTitle = element('p', 'toast-title');
    const toastBody = element('p', 'toast-body');
    const toastDetail = element('p', 'toast-detail');
    const toastText = element('div', 'toast-text');
    toastText.append(toastTitle, toastBody, toastDetail);
    const close = element('button', 'toast-close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss');
    close.append(HermesIcons.create('close'));
    close.addEventListener('click', hideToast);
    const toast = element('div', 'toast');
    toast.hidden = true;
    toast.append(toastIcon, toastText, close);

    const stack = element('div', 'stack');
    stack.append(button, toast);
    root.append(stack);
    return { host, button, label, persona, toast, toastIcon, toastTitle, toastBody, toastDetail };
  }

  function element(tag, className) {
    const node = document.createElement(tag);
    node.className = className;
    return node;
  }

  // Meet's page rules can block fonts loaded by URL, so the background worker
  // hands over the font bytes and they are registered directly.
  async function loadFont() {
    const result = await ask({ type: 'font' });
    if (!result.ok || !result.data) return;
    try {
      const binary = atob(result.data);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const face = new FontFace(FONT_FAMILY, bytes.buffer, { weight: '100 900', style: 'normal' });
      document.fonts.add(await face.load());
    } catch {
      // The button keeps working with the system font.
    }
  }
})();
