const test = require('node:test');
const assert = require('node:assert/strict');
const { detectImageRequest, chooseImageForRequest } = require('../ai-image-library');

const library = [
  { id: 1, category: 'normal', description: 'Smiling at the beach', tags: '["beach","selfie","sunset"]' },
  { id: 2, category: 'normal', description: 'Coffee on a patio', tags: '["cafe","coffee","outdoors"]' },
  { id: 3, category: 'explicit', description: 'Nude bedroom portrait', tags: '["nude","bedroom"]' },
];

test('detects a regular image request and keeps the subject keywords', () => {
  assert.deepEqual(detectImageRequest('Could you send me a beach selfie?'), {
    category: 'normal',
    queryTokens: ['beach'],
  });
});

test('selects a normal image whose description or tags match the request', () => {
  const chosen = chooseImageForRequest('Can I see a beach photo?', library, { adultEligible: true, random: () => 0 });
  assert.equal(chosen.id, 1);
});

test('explicit images require an explicit request and adult eligibility', () => {
  assert.equal(chooseImageForRequest('Send me a nude', library, { adultEligible: false }), null);
  assert.equal(chooseImageForRequest('Send me a nude', library, { adultEligible: true, random: () => 0 }).id, 3);
  assert.equal(chooseImageForRequest('Send me a photo', library, { adultEligible: true, random: () => 0 }).category, 'normal');
});

test('does not attach an image when a requested scene has no matching upload', () => {
  assert.equal(chooseImageForRequest('Send me a gym photo', library, { adultEligible: true }), null);
  assert.equal(chooseImageForRequest('Send me a nude in a mirror', library, { adultEligible: true }), null);
});

test('does not treat a refusal or a non-requested mention as an image request', () => {
  assert.equal(detectImageRequest('I do not want nudes'), null);
  assert.equal(detectImageRequest('I took a photo earlier'), null);
});
