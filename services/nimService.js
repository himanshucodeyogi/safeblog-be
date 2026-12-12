/**
 * NVIDIA NIM client (OpenAI-compatible chat completions).
 *
 * A single thin wrapper around the NIM REST API plus a handful of task helpers
 * (assistant chat, smart replies, summarize, translate, caption, command
 * parsing). Everything degrades gracefully: when no API key is configured the
 * helpers return null / [] so callers can fall back without throwing.
 *
 * Uses the global `fetch` available on Node 18+ and Cloudflare Workers.
 */
const DEFAULT_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';
const DEFAULT_TIMEOUT_MS = 30000;

function baseUrl() {
  return (process.env.NVIDIA_NIM_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function modelFor(override) {
  return override || process.env.NVIDIA_NIM_MODEL || DEFAULT_MODEL;
}

function apiKey() {
  return process.env.NVIDIA_API_KEY || '';
}

/** Whether a NIM API key is configured (AI features are otherwise disabled). */
function isConfigured() {
  return !!apiKey();
}

/** Extract the first balanced JSON object/array from a model response. */
function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  // Strip ```json fences if present.
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : raw;
  try {
    return JSON.parse(body);
  } catch (_) {
    // Fall back to the first {...} or [...] block.
    const firstObj = body.indexOf('{');
    const firstArr = body.indexOf('[');
    let start = -1;
    let open = '{';
    let close = '}';
    if (firstArr !== -1 && (firstObj === -1 || firstArr < firstObj)) {
      start = firstArr;
      open = '[';
      close = ']';
    } else if (firstObj !== -1) {
      start = firstObj;
    }
    if (start === -1) return null;
    const end = body.lastIndexOf(close);
    if (end <= start) return null;
    try {
      return JSON.parse(body.slice(start, end + 1));
    } catch (_) {
      return null;
    }
  }
}

/**
 * Low-level chat completion. Returns the assistant text, or null on any
 * failure (no key, network error, timeout, malformed response).
 *
 * @param {object} args
 * @param {string} [args.system]      system prompt
 * @param {Array<{role:string,content:string}>} args.messages
 * @param {number} [args.maxTokens]
 * @param {number} [args.temperature]
 * @param {string} [args.model]
 * @param {boolean} [args.json]       ask the model for a JSON object
 */
async function chatCompletion({
  system,
  messages = [],
  maxTokens = 512,
  temperature = 0.6,
  model,
  json = false,
} = {}) {
  if (!isConfigured()) return null;

  const payloadMessages = [];
  if (system) payloadMessages.push({ role: 'system', content: system });
  for (const m of messages) {
    if (!m || !m.content) continue;
    payloadMessages.push({
      role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user',
      content: String(m.content),
    });
  }
  if (!payloadMessages.length) return null;

  const body = {
    model: modelFor(model),
    messages: payloadMessages,
    max_tokens: Math.max(16, Math.min(Number(maxTokens) || 512, 4096)),
    temperature: Math.max(0, Math.min(Number(temperature) || 0.6, 2)),
    stream: false,
  };
  if (json) body.response_format = { type: 'json_object' };

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
    : null;

  try {
    const res = await fetch(`${baseUrl()}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey()}`,
      },
      body: JSON.stringify(body),
      signal: controller ? controller.signal : undefined,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error(
        `[NIM] ${res.status} ${res.statusText}: ${String(detail).slice(0, 300)}`
      );
      return null;
    }
    const data = await res.json();
    const text =
      data?.choices?.[0]?.message?.content ??
      data?.choices?.[0]?.text ??
      '';
    return String(text || '').trim() || null;
  } catch (err) {
    console.error('[NIM] request failed:', err.message);
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Render a short transcript for prompts. */
function transcript(history = [], { limit = 20, ownerName = 'You' } = {}) {
  return history
    .slice(-limit)
    .map((m) => {
      const who =
        m.role === 'assistant'
          ? 'Assistant'
          : m.role === 'user'
            ? ownerName
            : 'System';
      return `${who}: ${String(m.content || '').trim()}`;
    })
    .filter((line) => !line.endsWith(':'))
    .join('\n');
}

function assistantSystemPrompt({ botName = 'Thor Bot', ownerName = 'there' } = {}) {
  return (
    `You are "${botName}", a concise, friendly private assistant inside a ` +
    `secure chat app (Safe Blog). The user is ${ownerName}. ` +
    'You help with: drafting replies, summarising conversations, translating, ' +
    'writing captions/hashtags, planning, reminders and general questions. ' +
    'Keep answers short (1-4 sentences) unless asked for detail. ' +
    'Never claim to have performed an action (like sending a message) that you ' +
    'cannot actually do — instead offer to help set it up.'
  );
}

/** Generate the assistant's reply to a conversation. */
async function assistantReply({ history = [], ownerName = 'there', botName = 'Thor Bot' } = {}) {
  const text = await chatCompletion({
    system: assistantSystemPrompt({ botName, ownerName }),
    messages: history.slice(-16).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    })),
    maxTokens: 400,
    temperature: 0.7,
  });
  return text;
}

/** Up to 3 short reply suggestions for the given conversation. */
async function smartReplies({ history = [], ownerName = 'there' } = {}) {
  const convo = transcript(history, { limit: 12, ownerName });
  if (!convo) return [];
  const text = await chatCompletion({
    system:
      'You suggest quick chat replies. Return ONLY JSON of the form ' +
      '{"replies":["...","...","..."]} with at most 3 short, natural replies ' +
      '(each under 8 words, no quotes inside). Match the language of the chat.',
    messages: [{ role: 'user', content: `Conversation:\n${convo}\n\nSuggest replies.` }],
    maxTokens: 200,
    temperature: 0.8,
    json: true,
  });
  const parsed = extractJson(text);
  const list = Array.isArray(parsed?.replies)
    ? parsed.replies
    : Array.isArray(parsed)
      ? parsed
      : [];
  return list
    .map((r) => String(r || '').trim())
    .filter(Boolean)
    .slice(0, 3);
}

/** Summarise a conversation in a few bullets. */
async function summarize({ history = [], ownerName = 'there' } = {}) {
  const convo = transcript(history, { limit: 60, ownerName });
  if (!convo) return null;
  return chatCompletion({
    system:
      'You summarise chats. Reply in the same language as the conversation. ' +
      'Give a 2-4 sentence overview followed by up to 4 short bullet points ' +
      '(prefixed "- ") for action items or key facts. Be concise.',
    messages: [{ role: 'user', content: `Summarise:\n${convo}` }],
    maxTokens: 500,
    temperature: 0.4,
  });
}

/** Translate text into a target language. */
async function translate({ text = '', targetLang = 'English' } = {}) {
  const body = String(text || '').trim();
  if (!body) return null;
  const out = await chatCompletion({
    system:
      `Translate the user's text into ${targetLang}. Return ONLY the ` +
      'translation with no quotes, notes or explanations. Preserve emojis and ' +
      'line breaks.',
    messages: [{ role: 'user', content: body }],
    maxTokens: Math.min(1500, body.length * 3 + 100),
    temperature: 0.2,
  });
  return out;
}

/** Generate a caption + hashtags for a post. */
async function caption({ text = '', context = 'social media post' } = {}) {
  const out = await chatCompletion({
    system:
      'You write short, engaging captions. Return ONLY JSON of the form ' +
      '{"caption":"...","hashtags":["#tag1","#tag2"]}. Keep the caption under ' +
      '200 characters and give 3-6 relevant hashtags.',
    messages: [
      {
        role: 'user',
        content: `Context: ${context}\nDraft/topic: ${String(text || '').trim() || '(none)'}\nWrite a caption.`,
      },
    ],
    maxTokens: 300,
    temperature: 0.8,
    json: true,
  });
  const parsed = extractJson(out);
  if (!parsed) return null;
  return {
    caption: String(parsed.caption || '').trim(),
    hashtags: Array.isArray(parsed.hashtags)
      ? parsed.hashtags.map((h) => String(h).trim()).filter(Boolean).slice(0, 8)
      : [],
  };
}

/**
 * Parse a natural-language command into a structured draft the composer can
 * prefill (best effort — the user always confirms before anything is sent).
 */
/** The current time written in the user's own offset, e.g. ...T18:00:00+05:30. */
function localNowIso(tzOffsetMinutes = 0) {
  const offset = Math.max(-840, Math.min(840, Number(tzOffsetMinutes) || 0));
  const local = new Date(Date.now() + offset * 60000).toISOString().slice(0, 19);
  const abs = Math.abs(offset);
  const pad = (n) => String(n).padStart(2, '0');
  return `${local}${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

async function parseCommand({ text = '', contacts = [], tzOffsetMinutes = 0 } = {}) {
  const body = String(text || '').trim();
  if (!body) return null;
  const now = localNowIso(tzOffsetMinutes);
  const out = await chatCompletion({
    system:
      'You convert a natural-language message request into JSON. Return ONLY ' +
      'a JSON object with keys: ' +
      '{"targetName":string|null, "messageType":"text|image|video|voice|file", ' +
      '"text":string, "sendAt":string|null (ISO-8601, or null for now), ' +
      '"repeat":"none|daily|weekly|monthly"}. ' +
      `The user's current local time is ${now}. Resolve relative dates like ` +
      '"tomorrow 6pm" in that time zone and give sendAt with the same offset. ' +
      'If no recipient is named, use null.',
    messages: [
      {
        role: 'user',
        content:
          `Known contacts: ${contacts.slice(0, 40).join(', ') || '(none)'}\n` +
          `Request: ${body}`,
      },
    ],
    maxTokens: 300,
    temperature: 0.2,
    json: true,
  });
  const parsed = extractJson(out);
  if (!parsed || typeof parsed !== 'object') return null;
  const allowedTypes = ['text', 'image', 'video', 'voice', 'file'];
  const allowedRepeats = ['none', 'daily', 'weekly', 'monthly'];
  return {
    targetName: parsed.targetName ? String(parsed.targetName).trim() : null,
    messageType: allowedTypes.includes(parsed.messageType)
      ? parsed.messageType
      : 'text',
    text: String(parsed.text || '').trim(),
    sendAt: parsed.sendAt ? String(parsed.sendAt) : null,
    repeat: allowedRepeats.includes(parsed.repeat) ? parsed.repeat : 'none',
  };
}

module.exports = {
  isConfigured,
  chatCompletion,
  extractJson,
  assistantReply,
  smartReplies,
  summarize,
  translate,
  caption,
  parseCommand,
  getModel: () => modelFor(),
};
