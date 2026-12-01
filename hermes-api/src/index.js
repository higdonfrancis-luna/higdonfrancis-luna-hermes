/**
 * hermes-api v3: Recall.ai streams meeting audio straight to OpenAI Realtime
 * (no webpage in between). A MeetingBrain Durable Object per bot attaches to
 * that OpenAI call to handle the wake word, tools, and transcripts.
 */

import { buildSession, DEFAULT_REASONING_EFFORT } from './session.js';
import { personaInstructions } from './personas.js';
import { HERMES_TILE_JPEG_B64 } from './hermesTile.js';

export { MeetingBrain } from './brain.js';

const RECALL_API_BASE = 'https://us-west-2.recall.ai/api/v1';
const BOT_DISPLAY_NAME = 'Hermes';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    try {
      if (url.pathname === '/health') {
        return json({ status: 'ok', timestamp: Date.now() });
      }

      if (url.pathname === '/spawn' && request.method === 'POST') {
        return await handleSpawn(request, env);
      }

      if (url.pathname === '/leave' && request.method === 'POST') {
        return await handleLeave(request, env);
      }

      return json({ error: 'Not found' }, 404);
    } catch (e) {
      return json({ error: 'Internal error: ' + e.message }, 500);
    }
  },
};

async function handleSpawn(request, env) {
  const apiKey = extractBearerToken(request);
  if (!apiKey) return json({ error: 'Missing API key' }, 401);

  const configStr = await env.HERMES_API_KEYS.get(apiKey);
  if (!configStr) return json({ error: 'Invalid API key' }, 403);

  let customerConfig;
  try {
    customerConfig = JSON.parse(configStr);
  } catch {
    return json({ error: 'Corrupt customer config' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const meetingUrl = body.meeting_url;
  if (!meetingUrl) return json({ error: 'Missing meeting_url' }, 400);

  const meetingId = meetingUrl.replace(/\?.*$/, '').split('/').pop() || 'unknown';
  const persona = customerConfig.persona || 'adam';
  const reasoningEffort = customerConfig.reasoning_effort || DEFAULT_REASONING_EFFORT;
  const tile = { kind: 'jpeg', b64_data: HERMES_TILE_JPEG_B64 };

  // NOTE: Do NOT include automatic_audio_output. It conflicts with output_media
  // per Recall.ai docs. The spoken greeting comes from the MeetingBrain.
  const spawnPayload = {
    meeting_url: meetingUrl,
    bot_name: customerConfig.bot_name || BOT_DISPLAY_NAME,
    output_media: {
      audio: {
        kind: 'openai',
        config: { session: buildSession(personaInstructions(persona), reasoningEffort) },
      },
    },
    automatic_video_output: {
      in_call_recording: tile,
      in_call_not_recording: tile,
    },
    variant: {
      google_meet: 'web_4_core',
      zoom: 'web_4_core',
      microsoft_teams: 'web_4_core',
    },
    automatic_leave: {
      silence_detection: { timeout: 7200, activate_after: 3600 },
      everyone_left_timeout: 600,
      noone_joined_timeout: 600,
    },
  };

  const spawnedAtMs = Date.now();
  const recallResp = await fetch(RECALL_API_BASE + '/bot', {
    method: 'POST',
    headers: {
      'Authorization': 'Token ' + env.RECALL_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(spawnPayload),
  });

  const recallBody = await recallResp.text();

  if (!recallResp.ok) {
    return json({ error: 'Recall.ai: ' + recallBody }, recallResp.status > 499 ? 502 : recallResp.status);
  }

  let recallData;
  try {
    recallData = JSON.parse(recallBody);
  } catch {
    return json({ error: 'Recall.ai returned non-JSON' }, 502);
  }

  try {
    await brainFor(env, recallData.id).start({
      botId: recallData.id,
      meetingId,
      meetingUrl,
      persona,
      reasoningEffort,
      spawnedAtMs,
    });
  } catch (e) {
    // A bot without a brain would sit silent in the meeting, so pull it out.
    await recallLeave(env, recallData.id);
    return json({ error: 'Hermes could not start: ' + e.message }, 502);
  }

  return json({
    bot_id: recallData.id,
    bot_name: customerConfig.bot_name || BOT_DISPLAY_NAME,
    meeting_url: meetingUrl,
    status: 'spawned',
  });
}

async function handleLeave(request, env) {
  const apiKey = extractBearerToken(request);
  if (!apiKey) return json({ error: 'Missing API key' }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const botId = body.bot_id;
  if (!botId) return json({ error: 'Missing bot_id' }, 400);

  await recallLeave(env, botId);

  try {
    await brainFor(env, botId).stop();
  } catch (e) {
    // Best effort: the brain also notices the bot leaving on its own.
  }

  return json({ status: 'left', bot_id: botId });
}

function brainFor(env, botId) {
  return env.MEETING_BRAIN.get(env.MEETING_BRAIN.idFromName(botId));
}

async function recallLeave(env, botId) {
  try {
    await fetch(RECALL_API_BASE + '/bot/' + botId + '/leave_call', {
      method: 'POST',
      headers: {
        'Authorization': 'Token ' + env.RECALL_API_KEY,
        'Content-Type': 'application/json',
      },
    });
  } catch (e) {
    // Best effort
  }
}

function extractBearerToken(request) {
  const auth = request.headers.get('Authorization') || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return null;
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}
