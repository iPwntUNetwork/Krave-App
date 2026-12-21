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

test('replies are disabled when the server API key is absent', async () => {
  delete process.env.AI_API_KEY;
  assert.equal(getConfig(), null);
  assert.equal(await generateReply({ id: 1 }, []), null);
});

test('uses the configured compatible endpoint and public profile/history only', async () => {
  process.env.NODE_ENV = 'test';
  process.env.AI_API_KEY = 'test-only-secret';
  process.env.AI_MODEL = 'test-model';
  process.env.AI_API_BASE_URL = 'https://mock-ai.test/v1';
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
  }, [{ id: 8, sender_id: 8, text: 'Hi there' }]);

  assert.equal(reply, 'Nice to meet you!');
  assert.equal(captured.url, 'https://mock-ai.test/v1/chat/completions');
  assert.equal(captured.body.model, 'test-model');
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

test('first AI reply uses a randomized one-to-two minute pause', () => {
  const history = [{ sender_id: 23, created_at: new Date().toISOString() }];
  assert.equal(getAiReplyDelayMs(history, 99, () => 0), 60_000);
  assert.equal(getAiReplyDelayMs(history, 99, () => 0.999999999), 120_000);
});

test('flowing conversations use a shorter randomized pause', () => {
  const now = Date.now();
  const history = [
    { sender_id: 23, created_at: new Date(now - 2 * 60_000).toISOString() },
    { sender_id: 99, created_at: new Date(now - 60_000).toISOString() },
    { sender_id: 23, created_at: new Date(now).toISOString() },
  ];
  assert.equal(getAiReplyDelayMs(history, 99, () => 0), 5_000);
  assert.equal(getAiReplyDelayMs(history, 99, () => 0.999999999), 30_000);
});

test('resumed conversations use a randomized pause of up to five minutes', () => {
  const now = Date.now();
  const history = [
    { sender_id: 23, created_at: new Date(now - 40 * 60_000).toISOString() },
    { sender_id: 99, created_at: new Date(now - 39 * 60_000).toISOString() },
    { sender_id: 23, created_at: new Date(now).toISOString() },
  ];
  assert.equal(getAiReplyDelayMs(history, 99, () => 0), 60_000);
  assert.equal(getAiReplyDelayMs(history, 99, () => 0.999999999), 300_000);
});
