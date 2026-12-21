const SECOND = 1000;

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
  const low = Math.max(0, Number(min) || 0);
  const high = Math.max(low, Number(max) || 0);
  const value = Number(random());
  const bounded = Number.isFinite(value) ? Math.max(0, Math.min(0.999999999, value)) : 0.5;
  return Math.round((low + Math.floor(bounded * (high - low + 1))) * SECOND);
}

function delayRange(settings, prefix) {
  const min = Number(settings?.[`${prefix}DelayMinSeconds`] ?? 0);
  const max = Number(settings?.[`${prefix}DelayMaxSeconds`] ?? min);
  return [Number.isFinite(min) ? min : 0, Number.isFinite(max) ? max : min];
}

function getAiReplyDelayMs(history, aiUserId, random = Math.random, settings = {}) {
  const messages = Array.isArray(history) ? history : [];
  const latest = messages[messages.length - 1];
  const hasAiReply = messages.some((message) => Number(message.sender_id) === Number(aiUserId));

  if (!hasAiReply) {
    const [min, max] = delayRange(settings, 'first');
    return randomBetween(min, max, random);
  }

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
    && latestAt - previousAt <= 3 * 60 * SECOND
    && previousAt >= beforePreviousAt
    && previousAt - beforePreviousAt <= 10 * 60 * SECOND;

  const [min, max] = delayRange(settings, isFlowing ? 'active' : 'resumed');
  return randomBetween(min, max, random);
}

function wait(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

module.exports = { getAiReplyDelayMs, wait };
