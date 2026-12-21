const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4.1-mini';
const MAX_CONTEXT_MESSAGES = 24;

function getConfig() {
  const apiKey = String(process.env.AI_API_KEY || '').trim();
  const model = String(process.env.AI_MODEL || DEFAULT_MODEL).trim();
  const baseUrl = String(process.env.AI_API_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  if (!apiKey || !model) return null;
  try {
    const url = new URL(baseUrl);
    if (!['https:', ...(process.env.NODE_ENV === 'production' ? [] : ['http:'])].includes(url.protocol)) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return { apiKey, model, baseUrl };
  } catch {
    return null;
  }
}

function profileSummary(profile) {
  let interests = [];
  try {
    const parsed = JSON.parse(profile.interests || '[]');
    if (Array.isArray(parsed)) interests = parsed.map((item) => String(item).slice(0, 80)).slice(0, 20);
  } catch { /* malformed profile interests are ignored */ }
  return {
    name: String(profile.name || '').slice(0, 80),
    age: Number.isInteger(Number(profile.age)) ? Number(profile.age) : null,
    gender: String(profile.gender || '').slice(0, 40),
    city: String(profile.city || '').slice(0, 100),
    bio: String(profile.bio || '').slice(0, 1000),
    interests,
  };
}

async function generateReply(profile, history) {
  const config = getConfig();
  if (!config) return null;

  const recent = Array.isArray(history) ? history.slice(-MAX_CONTEXT_MESSAGES) : [];
  const replyInstructions = String(profile.ai_reply_instructions || '').trim().slice(0, 2000);
  const recentMessages = recent.map((message) => ({
    role: Number(message.sender_id) === Number(profile.id) ? 'assistant' : 'user',
    content: String(message.text || '').slice(0, 2000),
  })).filter((message) => message.content);
  if (!recentMessages.length) return null;

  // Keep a single system message for compatibility with OpenAI-compatible
  // providers that reject or mishandle consecutive system messages. The only
  // behavior instructions are the exact text configured in moderation; profile
  // fields are appended as context, not as additional directions.
  const profileContext = JSON.stringify(profileSummary(profile));
  const systemContent = replyInstructions
    ? `${replyInstructions}\n\nProfile context: ${profileContext}`
    : profileContext;
  const messages = [
    { role: 'system', content: systemContent },
    ...recentMessages,
  ];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  try {
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: 0.8,
        max_tokens: 160,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`AI provider returned HTTP ${response.status}`);
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content;
    const reply = (typeof text === 'string' ? text : Array.isArray(text) ? text.map((part) => part?.text || '').join('') : '').trim();
    return reply ? reply.slice(0, 2000) : null;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { generateReply, getConfig };
