// MeetingBrain: one Durable Object per Hermes bot.
//
// Recall.ai opens the OpenAI Realtime call and streams meeting audio into it.
// This object attaches to that same call over OpenAI's server-side control
// WebSocket and decides when Hermes speaks (wake word "Hermes"), runs tools,
// posts transcript turns to nooma-transcripts, and rolls over to a fresh
// OpenAI session before the 60-minute session limit.
//
// All outbound HTTP (Recall, transcripts) runs from alarm() through a small
// queue, so each burst of work happens in its own invocation.

import { DurableObject } from 'cloudflare:workers';
import { buildSession } from './session.js';
import { personaInstructions } from './personas.js';
import { isAddressedToHermes, isStopCommand } from './wake.js';

const RECALL_API_BASE = 'https://us-west-2.recall.ai/api/v1';
const OPENAI_CONTROL_URL = 'https://api.openai.com/v1/realtime';
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

// Web search runs on OpenAI's Responses API web_search tool, with low effort
// and low search context to keep spoken lookups quick.
const SEARCH_MODEL = 'gpt-6.2-astra';
const SEARCH_TIMEOUT_MS = 20000;
const SEARCH_MAX_SOURCES = 3;
const SEARCH_INSTRUCTIONS =
  'You are a research helper for a voice assistant in a live meeting. Answer the question in two to four short, plain sentences that sound natural when spoken. No markdown, no lists, no URLs in the text. If sources disagree or the answer is uncertain, say so briefly.';

// Recall sends one mixed audio stream, so speakers can't be told apart.
// Same label the nooma-agent page used, which the recap prompt expects.
const SPEAKER_LABEL = 'A Higdon';

const QUIET_MS = 400; // pause after the speaker stops before Hermes answers
const DISCOVERY_INTERVAL_MS = 2000;
const FIRST_DISCOVERY_TIMEOUT_MS = 15 * 60 * 1000; // bot may wait in the lobby
const ROLLOVER_DISCOVERY_TIMEOUT_MS = 2 * 60 * 1000;
const TICK_MS = 5000;
const STATUS_CHECK_MS = 60 * 1000;
const ROLLOVER_AFTER_MS = 55 * 60 * 1000; // OpenAI caps sessions at 60 minutes
const RECENT_TURNS = 60;
const RECAP_CHARS = 12000;
const CHAT_LIMIT = 480; // Google Meet allows 500 characters
const JOBS_PER_TICK = 20;
const ENDED_CODES = new Set(['call_ended', 'done', 'fatal', 'recording_done', 'analysis_done', 'media_expired']);

const GREETING =
  "Hi everyone, I'm Hermes, Adam's AI assistant. Just so you know, I'm an AI and I'm listening to this call. Say my name anytime you'd like my help.";
const CHAT_GREETING = 'Hermes (AI assistant) is on this call and listening. Say "Hermes" to ask a question.';

function log(event, fields = {}) {
  console.log(JSON.stringify({ hermes: event, ...fields }));
}

export class MeetingBrain extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.meeting = null;
    this.ws = null;
    this.queue = [];
    this.resetTurnState();
  }

  resetTurnState() {
    this.userSpeaking = false;
    this.wakeArmed = false;
    this.armedItemId = null;
    this.responseInFlight = false;
    this.activeResponseId = null;
    this.quietTimer = null;
    this.lastStoppedAt = 0;
    this.partials = new Map();
    this.handledItems = new Set();
    this.timing = null;
  }

  // ───────────── RPC from hermes-api ─────────────

  async start({ botId, meetingId, meetingUrl, persona, reasoningEffort, spawnedAtMs }) {
    this.meeting = {
      botId,
      meetingId,
      meetingUrl,
      persona,
      reasoningEffort,
      phase: 'discovering',
      discoverFromMs: spawnedAtMs - 5000,
      discoverDeadlineMs: spawnedAtMs + FIRST_DISCOVERY_TIMEOUT_MS,
      callId: null,
      prevCallIds: [],
      sessionStartedAtMs: 0,
      greeted: false,
      lastStatusCheckMs: Date.now(),
      recap: '',
      recent: [],
    };
    await this.save();
    await this.ctx.storage.setAlarm(Date.now());
    log('start', { botId, meetingId, persona });
  }

  async stop() {
    await this.load();
    if (this.meeting) await this.finish('leave requested');
  }

  // ───────────── State ─────────────

  async load() {
    if (!this.meeting) this.meeting = (await this.ctx.storage.get('meeting')) || null;
    return this.meeting;
  }

  async save() {
    await this.ctx.storage.put('meeting', this.meeting);
  }

  instructions() {
    const m = this.meeting;
    const base = personaInstructions(m.persona);
    if (!m.recap) return base;
    return `${base}\n\nEARLIER IN THIS MEETING (your memory of the conversation so far, oldest first):\n${m.recap}`;
  }

  rememberTurn(speaker, text) {
    const m = this.meeting;
    m.recent.push({ speaker, text });
    if (m.recent.length > RECENT_TURNS) m.recent.splice(0, m.recent.length - RECENT_TURNS);
  }

  // ───────────── Alarm loop ─────────────

  async alarm() {
    const m = await this.load();
    if (!m || m.phase === 'done') return;
    try {
      await this.drainQueue();
      const now = Date.now();
      if (m.phase === 'discovering') {
        await this.discoverAndConnect();
      } else if (m.phase === 'rollover') {
        await this.rollover();
      } else if (m.phase === 'connected') {
        if (!this.ws) {
          await this.handleSessionLoss();
        } else if (now - m.sessionStartedAtMs > ROLLOVER_AFTER_MS) {
          m.phase = 'rollover';
          await this.rollover();
        } else if (now - m.lastStatusCheckMs > STATUS_CHECK_MS) {
          m.lastStatusCheckMs = now;
          if (await this.botHasEnded()) await this.finish('bot left the call');
        }
      }
    } catch (e) {
      log('alarm_error', { message: e.message, phase: m.phase });
    }
    if (this.meeting && this.meeting.phase !== 'done') {
      await this.save();
      const delay = this.queue.length ? 100 : this.meeting.phase === 'connected' ? TICK_MS : DISCOVERY_INTERVAL_MS;
      await this.ctx.storage.setAlarm(Date.now() + delay);
    }
  }

  enqueue(job) {
    this.queue.push(job);
    this.ctx.storage.setAlarm(Date.now() + 50).catch((e) => log('set_alarm_error', { message: e.message }));
  }

  async drainQueue() {
    const jobs = this.queue.splice(0, JOBS_PER_TICK);
    for (const job of jobs) {
      try {
        await this.runJob(job);
      } catch (e) {
        log('job_error', { kind: job.kind, message: e.message });
      }
    }
  }

  async runJob(job) {
    const m = this.meeting;
    if (job.kind === 'append') {
      await this.transcripts('append', { speaker: job.speaker, text: job.text, meeting_url: m.meetingUrl });
    } else if (job.kind === 'finalize') {
      await this.transcripts('finalize', {});
    } else if (job.kind === 'chat') {
      await this.recall('POST', `bot/${m.botId}/send_chat_message/`, {
        to: 'everyone',
        message: job.message.slice(0, CHAT_LIMIT),
      });
    } else if (job.kind === 'tool') {
      await this.runTool(job);
    }
  }

  // ───────────── Connecting to the OpenAI call ─────────────

  async discoverAndConnect() {
    const m = this.meeting;
    if (Date.now() > m.discoverDeadlineMs) {
      await this.finish('OpenAI call never started');
      return;
    }
    const callId = await this.findCallId();
    if (callId) await this.connect(callId);
  }

  // Recall logs an openai_session_created event with the call ID once the
  // bot is in the meeting. Recall's own OpenAI sample app uses this lookup.
  async findCallId() {
    const m = this.meeting;
    const result = await this.recall('POST', 'logs', {
      filters: { bot_id: { equals: [m.botId] } },
      search: 'openai_session_created',
      start_time: m.discoverFromMs,
      end_time: Date.now(),
      time_order: 'desc',
      limit: 10,
    });
    for (const event of result?.events || []) {
      if (
        event?.bot_id === m.botId &&
        event.code === 'openai_session_created' &&
        event.target === 'audio' &&
        typeof event.call_id === 'string' &&
        /^rtc_[A-Za-z0-9_-]{1,252}$/.test(event.call_id) &&
        !m.prevCallIds.includes(event.call_id)
      ) {
        return event.call_id;
      }
    }
    await this.logDiscoveryDebug();
    return null;
  }

  // TEMPORARY DIAGNOSTIC: logs Recall's OpenAI-related entries for this bot
  // while the call ID isn't found. Remove once the cause is fixed.
  async logDiscoveryDebug() {
    const m = this.meeting;
    m.debugPolls = (m.debugPolls || 0) + 1;
    if (m.debugPolls !== 1 && m.debugPolls % 10 !== 0) return;
    let entries;
    try {
      const result = await this.recall('POST', 'logs', {
        filters: { bot_id: { equals: [m.botId] } },
        search: 'openai',
        start_time: m.discoverFromMs,
        end_time: Date.now(),
        time_order: 'desc',
        limit: 10,
      });
      entries = (result?.events || []).map((e) => {
        const { bot, request_payload, ...rest } = e || {};
        return JSON.stringify(rest).slice(0, 700);
      });
    } catch (e) {
      entries = ['lookup error: ' + e.message];
    }
    let status = null;
    try {
      const bot = await this.recall('GET', `bot/${m.botId}/`);
      const changes = bot?.status_changes || [];
      const last = changes[changes.length - 1];
      status = `${bot?.status?.code || last?.code} ${last?.sub_code || ''} ${last?.message || ''}`.trim();
    } catch (e) {
      status = 'error: ' + e.message;
    }
    log('discovery_debug', { polls: m.debugPolls, botStatus: status, openaiEntries: entries });
  }

  async connect(callId) {
    const m = this.meeting;
    const resp = await fetch(`${OPENAI_CONTROL_URL}?call_id=${encodeURIComponent(callId)}`, {
      headers: { Upgrade: 'websocket', Authorization: `Bearer ${this.env.OPENAI_API_KEY}` },
    });
    const ws = resp.webSocket;
    if (!ws) throw new Error(`OpenAI control connection refused (HTTP ${resp.status})`);
    ws.accept();

    this.closeSocket();
    this.resetTurnState();
    this.ws = ws;
    ws.addEventListener('message', (e) => this.onMessage(e.data));
    ws.addEventListener('close', () => this.onSocketClosed(ws));
    ws.addEventListener('error', () => this.onSocketClosed(ws));

    const isNewCall = m.callId !== callId;
    m.callId = callId;
    m.phase = 'connected';
    if (isNewCall) m.sessionStartedAtMs = Date.now();

    const { model, ...session } = buildSession(this.instructions(), m.reasoningEffort);
    this.send({ type: 'session.update', session });
    log('connected', { callId, reattached: !isNewCall });

    if (!m.greeted) {
      m.greeted = true;
      this.responseInFlight = true;
      this.send({
        type: 'response.create',
        response: { input: [], instructions: `Say exactly this, word for word, and nothing else: "${GREETING}"` },
      });
      this.enqueue({ kind: 'chat', message: CHAT_GREETING });
    }
    await this.save();
  }

  onSocketClosed(ws) {
    if (ws !== this.ws) return;
    this.ws = null;
    this.clearQuietTimer();
    log('control_socket_closed', { callId: this.meeting?.callId });
    this.ctx.storage.setAlarm(Date.now()).catch(() => {});
  }

  closeSocket() {
    const ws = this.ws;
    this.ws = null;
    this.clearQuietTimer();
    if (ws) {
      try {
        ws.close(1000, 'hermes');
      } catch {
        // already closed
      }
    }
  }

  // The control socket dropped (or this object restarted). Reattach to the
  // same call if it's still alive, otherwise start a fresh session.
  async handleSessionLoss() {
    if (await this.botHasEnded()) {
      await this.finish('bot left the call');
      return;
    }
    try {
      await this.connect(this.meeting.callId);
    } catch (e) {
      log('reattach_failed', { message: e.message });
      this.meeting.phase = 'rollover';
      await this.rollover();
    }
  }

  // Replace the bot's OpenAI audio source with a fresh session seeded with a
  // recap of the conversation so far, then attach to the new call.
  async rollover() {
    const m = this.meeting;
    const recap = m.recent.map((t) => `${t.speaker}: ${t.text}`).join('\n');
    m.recap = recap.length > RECAP_CHARS ? recap.slice(recap.length - RECAP_CHARS) : recap;
    if (m.callId) m.prevCallIds = [...m.prevCallIds, m.callId].slice(-5);
    this.closeSocket();

    const startedAt = Date.now();
    await this.recall('POST', `bot/${m.botId}/output_media/`, {
      audio: { kind: 'openai', config: { session: buildSession(this.instructions(), m.reasoningEffort) } },
    });
    m.phase = 'discovering';
    m.discoverFromMs = startedAt - 2000;
    m.discoverDeadlineMs = startedAt + ROLLOVER_DISCOVERY_TIMEOUT_MS;
    log('rollover', { previousCallId: m.callId, recapTurns: m.recent.length });
  }

  async botHasEnded() {
    const bot = await this.recall('GET', `bot/${this.meeting.botId}/`);
    const changes = bot?.status_changes || [];
    const code = bot?.status?.code || changes[changes.length - 1]?.code;
    return ENDED_CODES.has(code);
  }

  async finish(reason) {
    const m = this.meeting;
    if (!m || m.phase === 'done') return;
    m.phase = 'done';
    this.closeSocket();
    this.queue.push({ kind: 'finalize' });
    while (this.queue.length) await this.drainQueue();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    log('finished', { reason, botId: m.botId });
  }

  // ───────────── Realtime events ─────────────

  send(event) {
    if (this.ws) this.ws.send(JSON.stringify(event));
  }

  onMessage(data) {
    let ev;
    try {
      ev = JSON.parse(data);
    } catch {
      return;
    }

    switch (ev.type) {
      case 'input_audio_buffer.speech_started':
        this.userSpeaking = true;
        this.clearQuietTimer();
        break;

      case 'input_audio_buffer.speech_stopped':
        this.userSpeaking = false;
        this.lastStoppedAt = Date.now();
        if (this.wakeArmed) this.startQuietTimer();
        break;

      case 'conversation.item.input_audio_transcription.delta': {
        const text = (this.partials.get(ev.item_id) || '') + (ev.delta || '');
        this.partials.set(ev.item_id, text);
        if (!this.wakeArmed && !this.handledItems.has(ev.item_id) && isAddressedToHermes(text)) {
          this.arm(ev.item_id, 'streaming');
        }
        break;
      }

      case 'conversation.item.input_audio_transcription.completed':
        this.onTranscript(ev.item_id, (ev.transcript || '').trim());
        break;

      case 'response.created':
        this.responseInFlight = true;
        this.activeResponseId = ev.response?.id || null;
        if (this.timing) this.timing.createdAt = Date.now();
        break;

      case 'output_audio_buffer.started':
        this.logLatency();
        break;

      case 'response.output_audio_transcript.done': {
        const text = (ev.transcript || '').trim();
        if (text) this.addTurn('Hermes', text);
        break;
      }

      case 'response.done':
        this.responseInFlight = false;
        this.activeResponseId = null;
        this.collectToolCalls(ev.response);
        if (this.wakeArmed && !this.userSpeaking) this.startQuietTimer();
        break;

      case 'error':
        if (ev.error?.code !== 'response_cancel_not_active') {
          log('openai_error', { code: ev.error?.code, message: ev.error?.message });
        }
        break;
    }
  }

  onTranscript(itemId, transcript) {
    if (transcript) this.addTurn(SPEAKER_LABEL, transcript);
    if (!transcript || !isAddressedToHermes(transcript)) {
      this.partials.delete(itemId);
      return;
    }
    if (isStopCommand(transcript)) {
      this.handledItems.add(itemId);
      this.disarm();
      this.silence();
      return;
    }
    if (this.handledItems.has(itemId)) return; // already answered from streaming text
    if (!this.wakeArmed) this.arm(itemId, 'final transcript');
  }

  addTurn(speaker, text) {
    this.rememberTurn(speaker, text);
    this.enqueue({ kind: 'append', speaker, text });
  }

  // ───────────── Response gating ─────────────

  // Wake word heard. If the speaker has already stopped, answer once the
  // remainder of the quiet window has passed.
  arm(itemId, via) {
    this.wakeArmed = true;
    this.armedItemId = itemId;
    this.timing = { wakeAt: Date.now(), via };
    if (!this.userSpeaking && !this.quietTimer) {
      this.startQuietTimer(Math.max(0, QUIET_MS - (Date.now() - this.lastStoppedAt)));
    }
  }

  disarm() {
    this.wakeArmed = false;
    this.armedItemId = null;
    this.clearQuietTimer();
  }

  startQuietTimer(ms = QUIET_MS) {
    this.clearQuietTimer();
    this.quietTimer = setTimeout(() => {
      this.quietTimer = null;
      this.maybeFire();
    }, ms);
  }

  clearQuietTimer() {
    if (this.quietTimer) {
      clearTimeout(this.quietTimer);
      this.quietTimer = null;
    }
  }

  maybeFire() {
    if (!this.wakeArmed || this.userSpeaking || this.responseInFlight) return;
    const itemId = this.armedItemId;
    this.handledItems.add(itemId);
    if (isStopCommand(this.partials.get(itemId) || '')) {
      this.disarm();
      this.silence();
      return;
    }
    this.disarm();
    this.responseInFlight = true;
    if (this.timing) {
      this.timing.firedAt = Date.now();
      this.timing.stoppedAt = this.lastStoppedAt;
    }
    this.send({ type: 'response.create', response: {} });
  }

  silence() {
    if (this.activeResponseId) this.send({ type: 'response.cancel', response_id: this.activeResponseId });
    this.send({ type: 'output_audio_buffer.clear' });
  }

  logLatency() {
    const t = this.timing;
    if (!t || !t.firedAt) return;
    const now = Date.now();
    log('latency', {
      via: t.via,
      speech_end_to_voice_ms: t.stoppedAt ? now - t.stoppedAt : null,
      wake_to_voice_ms: now - t.wakeAt,
      model_to_voice_ms: now - t.firedAt,
    });
    this.timing = null;
  }

  // ───────────── Tools ─────────────

  collectToolCalls(response) {
    for (const item of response?.output || []) {
      if (item.type === 'function_call') {
        this.enqueue({ kind: 'tool', name: item.name, callId: item.call_id, args: item.arguments });
      }
    }
  }

  async runTool({ name, callId, args }) {
    let output;
    if (name === 'send_chat_message') {
      let message = '';
      try {
        message = String(JSON.parse(args || '{}').message || '').trim();
      } catch {
        // fall through with empty message
      }
      if (message) {
        await this.runJob({ kind: 'chat', message });
        output = { ok: true };
      } else {
        output = { ok: false, error: 'empty message' };
      }
    } else if (name === 'web_search') {
      let params = {};
      try {
        params = JSON.parse(args || '{}');
      } catch {
        // fall through with no query
      }
      const query = String(params.query || '').trim();
      output = query ? await this.webSearch(query) : { ok: false, error: 'empty query' };
      if (output.ok && params.post_sources_to_chat && output.sources.length) {
        const links = output.sources.map((s) => `${s.title}: ${s.url}`).join('\n');
        await this.runJob({ kind: 'chat', message: `Sources:\n${links}` });
      }
      this.sendToolOutput(callId, output);
      this.speakToolResult();
      return;
    } else if (name === 'leave_meeting') {
      await this.runJob({ kind: 'chat', message: 'Hermes is leaving the call. Thanks, everyone!' });
      await this.recall('POST', `bot/${this.meeting.botId}/leave_call/`);
      output = { ok: true };
      this.sendToolOutput(callId, output);
      await this.finish('asked to leave');
      return;
    } else {
      output = { ok: false, error: `unknown tool ${name}` };
    }
    this.sendToolOutput(callId, output);
  }

  sendToolOutput(callId, output) {
    this.send({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(output) },
    });
  }

  // After a lookup, Hermes needs a new turn to speak the result.
  speakToolResult() {
    this.responseInFlight = true;
    this.send({ type: 'response.create', response: {} });
  }

  async webSearch(query) {
    const started = Date.now();
    try {
      const resp = await fetch(OPENAI_RESPONSES_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: SEARCH_MODEL,
          instructions: SEARCH_INSTRUCTIONS,
          input: query,
          reasoning: { effort: 'low' },
          tools: [
            {
              type: 'web_search',
              search_context_size: 'low',
              user_location: {
                type: 'approximate',
                country: 'US',
                city: 'Chicago',
                region: 'Illinois',
                timezone: 'America/Chicago',
              },
            },
          ],
          tool_choice: 'required',
          max_output_tokens: 800,
        }),
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}`);
      const data = await resp.json();
      const parts = (data.output || [])
        .filter((item) => item.type === 'message')
        .flatMap((item) => item.content || [])
        .filter((c) => c.type === 'output_text');
      const answer = parts.map((c) => c.text).join(' ').trim();
      const seen = new Set();
      const sources = [];
      for (const a of parts.flatMap((c) => c.annotations || [])) {
        if (a.type !== 'url_citation' || !a.url || seen.has(a.url)) continue;
        seen.add(a.url);
        sources.push({ title: a.title || a.url, url: a.url });
        if (sources.length >= SEARCH_MAX_SOURCES) break;
      }
      log('web_search', { ms: Date.now() - started, sources: sources.length });
      if (!answer) return { ok: false, error: 'no answer found' };
      return { ok: true, answer, sources };
    } catch (e) {
      log('web_search_error', { ms: Date.now() - started, message: e.message });
      return { ok: false, error: 'search failed' };
    }
  }

  // ───────────── HTTP helpers ─────────────

  async recall(method, path, body) {
    const resp = await fetch(`${RECALL_API_BASE}/${path}`, {
      method,
      headers: { Authorization: 'Token ' + this.env.RECALL_API_KEY, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    if (!resp.ok) throw new Error(`Recall ${method} ${path} ${resp.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  }

  async transcripts(action, body) {
    const id = encodeURIComponent(this.meeting.meetingId);
    const resp = await this.env.TRANSCRIPTS.fetch(`https://nooma-transcripts/meetings/${id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NOOMA-Token': this.env.NOOMA_TOKEN },
      body: JSON.stringify(body),
    });
    if (!resp.ok) throw new Error(`transcripts ${action} ${resp.status}`);
  }
}
