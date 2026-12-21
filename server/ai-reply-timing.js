const SECOND = 1000;
const MINUTE = 60 * SECOND;

function timestampMs(value) {
  if (value instanceof Date) return value.getTime();
  if (value == null) return NaN;
  let text = String(value).trim();
  // SQLite stores datetime('now') in UTC without a suffix; don't let the
  // server's Melbourne process timezone reinterpret those timestamps.
  if (!/[zZ]$/.test(text) && !/[+-]\d{2}:?\d{2}$/.test(text)) {
    text = `${text.replace(' ', 'T')}Z`;
  }
  return Date.parse(text);
}

function randomBetween(min, max, random) {
  const value = Number(random());
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(0.999999999, value)) : 0.5;
  return min + Math.floor(bounded * (max - min + 1));
}

function getAiReplyDelayMs(history, aiUserId, random = Math.random) {
  const messages = Array.isArray(history) ? history : [];
  const latest = messages[messages.length - 1];
  const hasAiReply = messages.some((message) => Number(message.sender_id) === Number(aiUserId));

  // First contact: a natural one-to-two-minute pause before the AI profile's
  // first reply. Returning conversations get a wider one-to-five-minute range.
  if (!hasAiReply) return randomBetween(60 * SECOND, 120 * SECOND, random);

  const previous = messages[messages.length - 2];
  const beforePrevious = messages[messages.length - 3];
  const latestAt = timestampMs(latest?.created_at);
  const previousAt = timestampMs(previous?.created_at);
  const beforePreviousAt = timestampMs(beforePrevious?.created_at);
  const isFlowing = Number(previous?.sender_id) === Number(aiUserId)
    && Number(beforePrevious?.sender_id) !== Number(aiUserId)
    && Number.isFinite(latestAt)
    && Number.isFinite(previousAt)
    && Number.isFinite(beforePreviousAt)
    && latestAt >= previousAt
    && latestAt - previousAt <= 3 * MINUTE
    && previousAt >= beforePreviousAt
    && previousAt - beforePreviousAt <= 10 * MINUTE;

  // When people are actively going back and forth, use a short but still
  // variable pause. After a longer break, use a less immediate one-to-five min.
  return isFlowing
    ? randomBetween(5 * SECOND, 30 * SECOND, random)
    : randomBetween(60 * SECOND, 5 * MINUTE, random);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { getAiReplyDelayMs, wait };
