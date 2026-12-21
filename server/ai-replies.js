const DEFAULT_BASE_URL = 'https://ollama.gsi.srv.br/v1';
const DEFAULT_MODEL = 'huihui_ai/gemma-4-abliterated:12b';
const DEFAULTS = {
  enabled: true,
  temperature: 0.8,
  maxTokens: 160,
  maxContextMessages: 24,
  timeoutSeconds: 25,
  firstDelayMinSeconds: 0,
  firstDelayMaxSeconds: 0,
  activeDelayMinSeconds: 0,
  activeDelayMaxSeconds: 0,
  resumedDelayMinSeconds: 0,
  resumedDelayMaxSeconds: 0,
};

function setting(settings, key, fallback) {
  return settings && Object.prototype.hasOwnProperty.call(settings, key) ? settings[key] : fallback;
}

function isValidProviderBaseUrl(value, providerType = 'openai-compatible') {
  try {
    const url = new URL(String(value || ''));
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    if (process.env.NODE_ENV !== 'production') return true;
    if (providerType !== 'ollama') return false;
    const host = url.hostname.toLowerCase().replaceAll('[', '').replaceAll(']', '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || !host.includes('.')) return true;
    const octets = host.split('.').map(Number);
    if (octets.length === 4 && octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) {
      return octets[0] === 10 || octets[0] === 127 || (octets[0] === 192 && octets[1] === 168)
        || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31);
    }
    return host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:');
  } catch {
    return false;
  }
}

function getConfig(settings = {}) {
  const apiKey = String(setting(settings, 'apiKey', process.env.AI_API_KEY || '') || '').trim();
  const model = String(setting(settings, 'model', process.env.AI_MODEL || DEFAULT_MODEL) || '').trim();
  const baseUrl = String(setting(settings, 'baseUrl', process.env.AI_API_BASE_URL || DEFAULT_BASE_URL) || '').trim().replace(/\/+$/, '');
  const enabled = setting(settings, 'enabled', DEFAULTS.enabled);
  const providerType = String(setting(settings, 'providerType', 'openai-compatible'));
  if (enabled === false || enabled === 'false' || enabled === 0 || !model || !['openai-compatible', 'ollama'].includes(providerType)) return null;
  try {
    if (!isValidProviderBaseUrl(baseUrl, providerType)) return null;
    const numberSetting = (key) => {
      const value = Number(setting(settings, key, DEFAULTS[key]));
      return Number.isFinite(value) ? value : DEFAULTS[key];
    };
    return {
      apiKey,
      model,
      baseUrl,
      providerType,
      temperature: numberSetting('temperature'),
      maxTokens: Math.round(numberSetting('maxTokens')),
      maxContextMessages: Math.round(numberSetting('maxContextMessages')),
      timeoutSeconds: numberSetting('timeoutSeconds'),
    };
  } catch {
    return null;
  }
}

function chatCompletionsUrl(baseUrl) {
  const url = new URL(baseUrl);
  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/chat/completions')) return `${url.origin}${pathname}`;
  const basePath = pathname || '/v1';
  return `${url.origin}${basePath}/chat/completions`;
}

function ollamaChatUrl(baseUrl) {
  const url = new URL(baseUrl);
  const pathname = url.pathname.replace(/\/+$/, '');
  if (pathname.endsWith('/api/chat')) return `${url.origin}${pathname}`;
  return `${url.origin}${pathname}/api/chat`;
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

async function generateReply(profile, history, settings = {}) {
  const config = getConfig(settings);
  if (!config) return null;

  const recent = Array.isArray(history) ? history.slice(-config.maxContextMessages) : [];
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
    ? [replyInstructions, '', `Profile context: ${profileContext}`].join(String.fromCharCode(10))
    : profileContext;
  const messages = [
    { role: 'system', content: systemContent },
    ...recentMessages,
  ];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.timeoutSeconds * 1000);
  try {
    const useOllamaApi = config.providerType === 'ollama';
    const response = await fetch(useOllamaApi ? ollamaChatUrl(config.baseUrl) : chatCompletionsUrl(config.baseUrl), {
      method: 'POST',
      headers: {
        ...(config.apiKey && !useOllamaApi ? { Authorization: `Bearer ${config.apiKey}` } : {}),
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(useOllamaApi
        ? { model: config.model, messages, stream: false, options: { temperature: config.temperature, num_predict: config.maxTokens } }
        : { model: config.model, messages, temperature: config.temperature, max_tokens: config.maxTokens }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const rawError = await response.text().catch(() => '');
      let providerError = rawError;
      try {
        const parsed = JSON.parse(rawError);
        providerError = parsed?.error?.message || parsed?.error || parsed?.message || rawError;
      } catch { /* plain-text provider errors are shown as received */ }
      providerError = String(providerError || '');
      if (config.apiKey) providerError = providerError.split(config.apiKey).join('[redacted]');
      providerError = providerError.trim().slice(0, 400);
      throw new Error(`AI provider returned HTTP ${response.status}${providerError ? `: ${providerError}` : ''}`);
    }
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content ?? data?.message?.content;
    const reply = (typeof text === 'string' ? text : Array.isArray(text) ? text.map((part) => part?.text || '').join('') : '').trim();
    return reply ? reply.slice(0, 2000) : null;
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { DEFAULTS, DEFAULT_BASE_URL, DEFAULT_MODEL, generateReply, getConfig, isValidProviderBaseUrl };
