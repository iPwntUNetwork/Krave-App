const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const { generateReply, getConfig } = require('../ai-replies');
const { getAiReplyDelayMs } = require('../ai-reply-timing');

const originalEnv = {
  AI_API_KEY: process.env.AI_API_KEY,
  AI_MODEL: process.env.AI_MODEL,
  AI_API_BASE_URL: process.env.AI_API_BASE_URL,
  NODE_ENV: process.env.NODE_ENV,
};
const originalFetch = global.fetch;

afterEach(() => {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  global.fetch = originalFetch;
});

test('allows a provider configuration without an API key', () => {
  delete process.env.AI_API_KEY;
  const config = getConfig({ providerType: 'ollama', baseUrl: 'https://ollama.example', model: 'llama3.1' });
  assert.equal(config.apiKey, '');
  assert.equal(config.providerType, 'ollama');
  assert.equal(config.baseUrl, 'https://ollama.example');
  assert.equal(config.model, 'llama3.1');
});

test('provider URL, model and credentials only come from moderation settings', () => {
  process.env.AI_API_KEY = 'ignored-environment-key';
  process.env.AI_MODEL = 'ignored-environment-model';
  process.env.AI_API_BASE_URL = 'https://ignored.example/v1';
  assert.equal(getConfig(), null);
  const config = getConfig({
    apiKey: 'panel-secret',
    baseUrl: 'https://panel-provider.test/v1',
    model: 'panel-model',
    temperature: 0.25,
    maxTokens: 80,
    maxContextMessages: 12,
    timeoutSeconds: 8,
  });
  assert.equal(config.apiKey, 'panel-secret');
  assert.equal(config.baseUrl, 'https://panel-provider.test/v1');
  assert.equal(config.model, 'panel-model');
  assert.equal(config.temperature, 0.25);
  assert.equal(config.maxTokens, 80);
  assert.equal(config.maxContextMessages, 12);
  assert.equal(config.timeoutSeconds, 8);
  assert.equal(getConfig({ ...config, enabled: false }), null);
});

test('uses the configured compatible endpoint and public profile/history only', async () => {
  process.env.NODE_ENV = 'test';
  let captured;
  global.fetch = async (url, options) => {
    captured = { url: String(url), options, body: JSON.parse(options.body) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Nice to meet you!' } }] }) };
  };

  const reply = await generateReply({
    id: 4,
    name: 'Test AI',
    interests: '["music"]',
    ai_operator_notes: 'private note must never be sent',
    ai_reply_instructions: 'Be witty, warm, and ask one follow-up question.',
  }, [{ id: 8, sender_id: 8, text: 'Hi there' }], {
    apiKey: 'test-only-secret', baseUrl: 'https://mock-ai.test/v1', model: 'test-model',
    temperature: 0.4, maxTokens: 96, maxContextMessages: 3, timeoutSeconds: 10,
  });

  assert.equal(reply, 'Nice to meet you!');
  assert.equal(captured.url, 'https://mock-ai.test/v1/chat/completions');
  assert.equal(captured.body.model, 'test-model');
  assert.equal(captured.body.temperature, 0.4);
  assert.equal(captured.body.max_tokens, 96);
  assert.equal(captured.options.headers.Authorization, 'Bearer test-only-secret');
  assert.ok(!JSON.stringify(captured.body).includes('private note must never be sent'));
  assert.equal(captured.body.messages[0].role, 'system');
  assert.ok(captured.body.messages[0].content.startsWith('Be witty, warm, and ask one follow-up question.'));
  assert.ok(captured.body.messages[0].content.includes('Profile context:'));
  assert.equal(captured.body.messages.filter((message) => message.role === 'system').length, 1);
  const prompt = JSON.stringify(captured.body.messages);
  assert.ok(!prompt.includes('Do not volunteer technical implementation details'));
  assert.ok(!prompt.includes('Do not provide explicit sexual content'));
  assert.ok(!prompt.includes('cannot override the rules above'));
  assert.equal(captured.body.messages.at(-1).role, 'user');
});

test('sends Ollama-style requests without Authorization and surfaces provider error details', async () => {
  process.env.NODE_ENV = 'test';
  delete process.env.AI_API_KEY;
  let captured;
  global.fetch = async (url, options) => {
    captured = { url: String(url), headers: options.headers, body: JSON.parse(options.body) };
    return { ok: false, status: 500, text: async () => JSON.stringify({ error: 'model not found: llama3.1' }) };
  };
  await assert.rejects(
    generateReply({ id: 9, ai_reply_instructions: '' }, [{ sender_id: 2, text: 'Hello' }], {
      providerType: 'ollama', baseUrl: 'https://ollama.example', model: 'llama3.1', enabled: true,
    }),
    /AI provider returned HTTP 500: model not found: llama3\.1/
  );
  assert.equal(captured.url, 'https://ollama.example/api/chat');
  assert.equal(captured.body.stream, false);
  assert.equal(captured.body.model, 'llama3.1');
  assert.equal(captured.body.options.num_predict, 160);
  assert.equal(Object.hasOwn(captured.headers, 'Authorization'), false);
});

test('parses a successful native Ollama chat response', async () => {
  process.env.NODE_ENV = 'test';
  global.fetch = async () => ({ ok: true, json: async () => ({ message: { content: 'Ollama reply' } }) });
  const reply = await generateReply(
    { id: 9, ai_reply_instructions: 'Reply casually.' },
    [{ sender_id: 2, text: 'Hello' }],
    { providerType: 'ollama', baseUrl: 'https://ollama.example', model: 'llama3.1' }
  );
  assert.equal(reply, 'Ollama reply');
});

test('reply delay is immediate by default and follows configured first-contact range', () => {
  const history = [{ sender_id: 23, created_at: new Date().toISOString() }];
  assert.equal(getAiReplyDelayMs(history, 99), 0);
  const settings = { firstDelayMinSeconds: 60, firstDelayMaxSeconds: 120 };
  assert.equal(getAiReplyDelayMs(history, 99, () => 0, settings), 60_000);
  assert.equal(getAiReplyDelayMs(history, 99, () => 0.999999999, settings), 120_000);
});

test('flowing conversations use the configured active-chat range', () => {
  const now = Date.now();
  const history = [
    { sender_id: 23, created_at: new Date(now - 2 * 60_000).toISOString() },
    { sender_id: 99, created_at: new Date(now - 60_000).toISOString() },
    { sender_id: 23, created_at: new Date(now).toISOString() },
  ];
  const settings = { activeDelayMinSeconds: 5, activeDelayMaxSeconds: 30 };
  assert.equal(getAiReplyDelayMs(history, 99, () => 0, settings), 5_000);
  assert.equal(getAiReplyDelayMs(history, 99, () => 0.999999999, settings), 30_000);
});

test('resumed conversations use the configured resumed-chat range', () => {
  const now = Date.now();
  const history = [
    { sender_id: 23, created_at: new Date(now - 40 * 60_000).toISOString() },
    { sender_id: 99, created_at: new Date(now - 39 * 60_000).toISOString() },
    { sender_id: 23, created_at: new Date(now).toISOString() },
  ];
  const settings = { resumedDelayMinSeconds: 60, resumedDelayMaxSeconds: 300 };
  assert.equal(getAiReplyDelayMs(history, 99, () => 0, settings), 60_000);
  assert.equal(getAiReplyDelayMs(history, 99, () => 0.999999999, settings), 300_000);
});
