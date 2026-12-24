const API = '/api';
// Arena's embedded preview proxy can strip Authorization/cookies. Ask the
// server whether its dev-only query-token fallback is enabled so tokens are
// never put in URLs in production, regardless of the public hostname.
let runtimeConfigPromise;
export function getRuntimeConfig() {
  if (!runtimeConfigPromise) {
    runtimeConfigPromise = fetch(`${API}/runtime-config`, { cache: 'no-store' })
      .then((res) => res.ok ? res.json() : {})
      .catch(() => ({}));
  }
  return runtimeConfigPromise;
}
export function getPreviewAuthFallback() {
  return getRuntimeConfig().then((config) => config.previewAuthFallback === true);
}

export async function getProtectedMediaUrl(path) {
  const token = getToken();
  if (!token || !(await getPreviewAuthFallback())) return path;
  return `${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}

// The session lives in an HttpOnly cookie set by the server. Keep a copy in
// memory only for the current tab; never persist the token in JS-readable
// storage where an XSS or extension could exfiltrate it.
let memToken = null;

export function getToken() {
  return memToken;
}
export function setToken(t) {
  memToken = t || null;
  // Clear tokens written by older versions of the app.
  try {
    localStorage.removeItem('krave_token');
  } catch {
    /* storage blocked */
  }
}

async function req(path, options = {}) {
  const token = getToken();
  const baseUrl = API + path;
  const useQueryToken = token ? await getPreviewAuthFallback() : false;
  const url = token && useQueryToken
    ? `${baseUrl}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
    : baseUrl;

  let res;
  try {
    res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new Error("Can't reach the KRAVE server. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Server error (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    err.data = data;
    throw err;
  }
  return data;
}

export async function health() {
  try {
    const res = await fetch(API + '/health', { cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}

export const api = {
  register: (body) => req('/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  demoLogin: () => req('/auth/demo', { method: 'POST' }),
  googleAuth: (body) => req('/auth/google', { method: 'POST', body: JSON.stringify(body) }),
  login: (body) => req('/auth/login', { method: 'POST', body: JSON.stringify(body) }),
  passkeyLoginOptions: () => req('/auth/passkey/options', { method: 'POST' }),
  passkeyLoginVerify: (flowId, response) => req('/auth/passkey/verify', { method: 'POST', body: JSON.stringify({ flowId, response }) }),
  passkeys: () => req('/passkeys'),
  passkeyRegistrationOptions: () => req('/passkeys/registration/options', { method: 'POST' }),
  passkeyRegistrationVerify: (flowId, response, label) => req('/passkeys/registration/verify', { method: 'POST', body: JSON.stringify({ flowId, response, label }) }),
  deletePasskey: (credentialId) => req('/passkeys', { method: 'DELETE', body: JSON.stringify({ credentialId }) }),
  verifyEmail: (token) => req('/auth/verify', { method: 'POST', body: JSON.stringify({ token }) }),
  resendVerification: (email) => req('/auth/verify/resend', { method: 'POST', body: JSON.stringify({ email }) }),
  logout: () => req('/logout', { method: 'POST' }),
  forgotPassword: (email) => req('/auth/forgot', { method: 'POST', body: JSON.stringify({ email }) }),
  resetPassword: (token, password) => req('/auth/reset', { method: 'POST', body: JSON.stringify({ token, password }) }),
  me: () => req('/me'),
  updateMe: (body) => req('/me', { method: 'PUT', body: JSON.stringify(body) }),
  deleteAccount: () => req('/me', { method: 'DELETE' }),
  discover: (params) => req('/discover?' + new URLSearchParams(params)),
  nearby: (params) => req('/nearby?' + new URLSearchParams(params)),
  swipe: (userId, type) => req('/swipe', { method: 'POST', body: JSON.stringify({ userId, type }) }),
  matches: () => req('/matches'),
  chatRooms: () => req('/chat-rooms'),
  createChatRoom: (name) => req('/chat-rooms', { method: 'POST', body: JSON.stringify({ name }) }),
  conversation: (userId) => req(`/messages/${userId}`),
  clearConversation: (userId) => req(`/conversations/${userId}`, { method: 'DELETE' }),
  deleteMessage: (userId, messageId) => req(`/messages/${userId}/${messageId}`, { method: 'DELETE' }),
  sendMessage: (userId, text) => req(`/messages/${userId}`, { method: 'POST', body: JSON.stringify({ text }) }),
  sendImageMessage: (userId, dataUrl, text = '') => req(`/messages/${userId}/image`, { method: 'POST', body: JSON.stringify({ dataUrl, text }) }),
  user: (id) => req(`/users/${id}`),
  geocode: (q) => req('/geocode?q=' + encodeURIComponent(q)),
  reverseGeocode: (lat, lng) => req(`/geocode/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`),
  uploadPhoto: (dataUrl) => req('/me/photos', { method: 'POST', body: JSON.stringify({ dataUrl }) }),
  privatePhotos: () => req('/me/private-photos'),
  uploadPrivatePhoto: (dataUrl) => req('/me/private-photos', { method: 'POST', body: JSON.stringify({ dataUrl }) }),
  deletePrivatePhoto: (id) => req(`/me/private-photos/${id}`, { method: 'DELETE' }),
  deletePhoto: (url) => req('/me/photos', { method: 'DELETE', body: JSON.stringify({ url }) }),
  reorderPhotos: (order) => req('/me/photos', { method: 'PUT', body: JSON.stringify({ order }) }),
  likes: () => req('/likes'),
  notificationPreferences: () => req('/notification-preferences'),
  updateNotificationPreferences: (body) => req('/notification-preferences', { method: 'PUT', body: JSON.stringify(body) }),
  pushConfig: () => req('/push/config'),
  pushStatus: () => req('/push/status'),
  subscribePush: (subscription) => req('/push/subscribe', { method: 'POST', body: JSON.stringify(subscription) }),
  unsubscribePush: (endpoint) => req('/push/subscribe', { method: 'DELETE', body: JSON.stringify({ endpoint }) }),
  search: (params) => req('/search?' + new URLSearchParams(params)),
  interests: () => req('/interests'),
  unlike: (userId) => req('/unlike', { method: 'POST', body: JSON.stringify({ userId }) }),
  block: (userId) => req('/block', { method: 'POST', body: JSON.stringify({ userId }) }),
  report: (userId, reason, details) =>
    req('/report', { method: 'POST', body: JSON.stringify({ userId, reason, details }) }),
  submitSupportRequest: (body) => req('/support', { method: 'POST', body: JSON.stringify(body) }),
  adminSupportRequests: () => req('/admin/support-requests'),
  adminResolveSupportRequest: (id) => req(`/admin/support-requests/${id}/resolve`, { method: 'POST' }),
  adminDeleteSupportRequest: (id) => req(`/admin/support-requests/${id}`, { method: 'DELETE' }),
  adminReports: () => req('/admin/reports'),
  adminResolveReport: (id) => req(`/admin/reports/${id}/resolve`, { method: 'POST' }),
  adminUsers: (query) => req(`/admin/users?q=${encodeURIComponent(query)}`),
  adminAllUsers: (page = 1, limit = 50) => req(`/admin/users/all?page=${page}&limit=${limit}`),
  adminAiSettings: () => req('/admin/ai-settings'),
  updateAdminAiSettings: (body) => req('/admin/ai-settings', { method: 'PUT', body: JSON.stringify(body) }),
  adminAiAgents: () => req('/admin/ai-agents'),
  adminCreateAiAgent: (body) => req('/admin/ai-agents', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateAiAgent: (id, body) => req(`/admin/ai-agents/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  adminUploadAiAgentPhoto: (id, dataUrl) => req(`/admin/ai-agents/${id}/photos`, { method: 'POST', body: JSON.stringify({ dataUrl }) }),
  adminAiAgentImages: (id) => req(`/admin/ai-agents/${id}/images`),
  adminUploadAiAgentImage: (id, body) => req(`/admin/ai-agents/${id}/images`, { method: 'POST', body: JSON.stringify(body) }),
  adminDeleteAiAgentImage: (id, imageId) => req(`/admin/ai-agents/${id}/images/${imageId}`, { method: 'DELETE' }),
  adminRemoveUserContent: (id, field) => req(`/admin/users/${id}/remove-content`, { method: 'POST', body: JSON.stringify({ field }) }),
  adminUserPhotos: (id) => req(`/admin/users/${id}/photos`),
  adminDeleteUserPhoto: (userId, photoId) => req(`/admin/users/${userId}/photos/${photoId}`, { method: 'DELETE' }),
  adminBan: (id, durationHours, reason) => req(`/admin/users/${id}/ban`, { method: 'POST', body: JSON.stringify({ durationHours, reason }) }),
  adminUnban: (id) => req(`/admin/users/${id}/unban`, { method: 'POST' }),
  liveSessions: () => req('/live/sessions'),
  startLive: (title, consent) => req('/live/start', { method: 'POST', body: JSON.stringify({ title, consent }) }),
  joinLive: (id) => req(`/live/${encodeURIComponent(id)}/join`, { method: 'POST' }),
  endLive: (id) => req(`/live/${encodeURIComponent(id)}/end`, { method: 'POST' }),
  reportLive: (id, reason, details) => req(`/live/${encodeURIComponent(id)}/report`, { method: 'POST', body: JSON.stringify({ reason, details }) }),
  adminLiveSessions: () => req('/admin/live'),
  adminEndLive: (id) => req(`/admin/live/${encodeURIComponent(id)}/end`, { method: 'POST' }),
};
