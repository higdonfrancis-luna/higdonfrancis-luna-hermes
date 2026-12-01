/**
 * hermes-api v2 — removed automatic_audio_output (conflicts with output_media)
 */

const RECALL_API_BASE = 'https://us-west-2.recall.ai/api/v1';
const NOOMA_AGENT_URL = 'https://nooma-agent.pages.dev';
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
  const agentUrl =
    NOOMA_AGENT_URL + '/' +
    '?session=' + encodeURIComponent(env.NOOMA_TOKEN) +
    '&meeting=' + encodeURIComponent(meetingId) +
    '&debug';

  // NOTE: Do NOT include automatic_audio_output — it conflicts with output_media
  // per Recall.ai docs. The greeting will come from OpenAI Realtime once connected.
  const spawnPayload = {
    meeting_url: meetingUrl,
    bot_name: customerConfig.bot_name || BOT_DISPLAY_NAME,
    output_media: {
      camera: {
        kind: 'webpage',
        config: { url: agentUrl },
      },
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

  return json({ status: 'left', bot_id: botId });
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
