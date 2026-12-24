const IMAGE_REQUEST_WORDS = /\b(?:photo|photos|pic|pics|picture|pictures|image|images|selfie|selfies|nude|nudes|naked|topless|undress(?:ed)?|explicit)\b/i;
const EXPLICIT_IMAGE_WORDS = /\b(?:nude|nudes|naked|topless|undress(?:ed)?|without clothes|no clothes|explicit)\b/i;
const REQUEST_VERB = /\b(?:send|show|share|see|get|have|got|take|want|want to see|can i see|could i see|can you send|could you send)\b/i;
const STOP_WORDS = new Set([
  'a', 'about', 'an', 'and', 'are', 'at', 'can', 'could', 'do', 'for', 'get', 'got', 'have', 'hey', 'i', 'in', 'is', 'it',
  'me', 'my', 'of', 'on', 'or', 'please', 'send', 'see', 'show', 'some', 'something', 'that', 'the', 'there', 'to', 'want',
  'what', 'with', 'would', 'you', 'your', 'pic', 'pics', 'photo', 'photos', 'picture', 'pictures', 'image', 'images', 'selfie', 'selfies',
  'nude', 'nudes', 'naked', 'topless', 'explicit', 'undressed', 'undress', 'clothes',
]);

function words(value) {
  return String(value || '').toLowerCase().match(/[a-z0-9]+/g) || [];
}

function detectImageRequest(message) {
  const text = String(message || '').trim();
  if (!text) return null;
  const explicitMention = EXPLICIT_IMAGE_WORDS.test(text);
  const includesImageNoun = IMAGE_REQUEST_WORDS.test(text);
  const hasRequestVerb = REQUEST_VERB.test(text);
  const declined = /\b(?:don't|dont|do not|never)\b.{0,35}\b(?:send|show|share|want|need|see|get|nude|naked|topless|explicit)\b/i.test(text)
    || /\bno\s+(?:nudes?|naked|topless|explicit)\b/i.test(text);
  if (declined) return null;
  const explicit = explicitMention && (hasRequestVerb || /^\s*(?:nudes?|naked|topless)\s*[?!.]*$/i.test(text));
  if (!explicit && !(includesImageNoun && hasRequestVerb)) return null;
  const queryTokens = [...new Set(words(text).filter((word) => !STOP_WORDS.has(word)))];
  return { category: explicit ? 'explicit' : 'normal', queryTokens };
}

function parseTags(value) {
  if (Array.isArray(value)) return value.map((tag) => String(tag).trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(String(value || '[]'));
    if (Array.isArray(parsed)) return parsed.map((tag) => String(tag).trim()).filter(Boolean);
  } catch { /* accept comma-separated legacy/input values */ }
  return String(value || '').split(',').map((tag) => tag.trim()).filter(Boolean);
}

function chooseImageForRequest(message, images, { adultEligible = false, random = Math.random } = {}) {
  const request = detectImageRequest(message);
  if (!request || (request.category === 'explicit' && !adultEligible)) return null;
  const candidates = (Array.isArray(images) ? images : []).filter((image) => image.category === request.category);
  if (!candidates.length) return null;

  const scored = candidates.map((image) => {
    const descriptionTokens = new Set(words([image.description, ...parseTags(image.tags)].join(' ')));
    const score = request.queryTokens.reduce((total, token) => total + (descriptionTokens.has(token) ? 1 : 0), 0);
    return { image, score };
  });
  const hasSpecificQuery = request.queryTokens.length > 0;
  const bestScore = Math.max(...scored.map((entry) => entry.score));
  if (hasSpecificQuery && bestScore === 0) return null;
  const best = scored.filter((entry) => entry.score === bestScore).map((entry) => entry.image);
  const index = Math.min(best.length - 1, Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * best.length));
  return best[index] || null;
}

module.exports = { detectImageRequest, chooseImageForRequest, parseTags };
