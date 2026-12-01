// OpenAI Realtime session settings shared by the spawn request (Recall opens
// the call with these) and the meeting brain (which re-applies them over the
// server-side control connection and uses them for the 60-minute rollover).

export const REALTIME_MODEL = 'gpt-realtime-2.1';
export const DEFAULT_REASONING_EFFORT = 'low';
const VOICE = 'echo';

export const TOOLS = [
  {
    type: 'function',
    name: 'send_chat_message',
    description:
      'Post a message in the meeting chat. Use only when someone explicitly asks you to put something in the chat, such as a link, summary, or list.',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'The exact text to post. Keep it under 450 characters.' },
      },
      required: ['message'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'web_search',
    description:
      'Search the web for current or factual information you do not already know: news, companies, people, products, prices, recent events. Say a short preamble like "Let me look that up" before calling it.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A clear, specific search question.' },
        post_sources_to_chat: {
          type: 'boolean',
          description: 'True only if someone asked for links or sources in the chat.',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    type: 'function',
    name: 'leave_meeting',
    description: 'Leave the meeting. Use only when someone explicitly asks Hermes to leave or drop off the call.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
];

export function buildSession(instructions, reasoningEffort) {
  return {
    type: 'realtime',
    model: REALTIME_MODEL,
    instructions,
    output_modalities: ['audio'],
    audio: {
      input: {
        // Streaming transcription lets the brain spot "Hermes" while the
        // speaker is still talking.
        transcription: { model: 'gpt-4o-mini-transcribe', language: 'en' },
        turn_detection: {
          type: 'server_vad',
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: 500,
          create_response: false, // The brain decides when Hermes speaks.
          interrupt_response: false, // Cross-talk doesn't cut Hermes off; "Hermes, stop" does.
        },
      },
      output: { voice: VOICE },
    },
    tools: TOOLS,
    tool_choice: 'auto',
    reasoning: { effort: reasoningEffort || DEFAULT_REASONING_EFFORT },
  };
}
