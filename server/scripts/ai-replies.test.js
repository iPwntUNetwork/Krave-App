const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const { generateReply, getConfig } = require('../ai-replies');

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
  }, [{ id: 8, sender_id: 8, text: 'Hi there' }]);

  assert.equal(reply, 'Nice to meet you!');
  assert.equal(captured.url, 'https://mock-ai.test/v1/chat/completions');
  assert.equal(captured.body.model, 'test-model');
  assert.equal(captured.options.headers.Authorization, 'Bearer test-only-secret');
  assert.ok(!JSON.stringify(captured.body).includes('private note must never be sent'));
  assert.equal(captured.body.messages.at(-1).role, 'user');
});
