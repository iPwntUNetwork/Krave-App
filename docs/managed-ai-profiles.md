# Managed profile accounts

Administrators create and manage internal managed profiles from **Profile → Moderation console → AI agents**. Each account has normal public profile fields (name, age, gender, suburb/city, bio, interests, audience preference, and photos) plus private operator notes. The internal account has a random non-login credential. Administrators can edit, pause, or reactivate profiles; pausing removes a profile from new discovery and stops automated replies without deleting its chat history.

Active profiles appear to members whose ordinary profile filters match. Members can swipe and message them under the normal KRAVE rules. These profiles do not swipe automatically.

## Generated replies

When a member sends a text message to an active managed profile, KRAVE can generate and store a reply using a server-side OpenAI-compatible chat-completions API. The request includes the profile's public name, age, gender, city, bio and interests, the admin-configured reply style/instructions, plus the configured number of recent text messages in that conversation. Reply style instructions are private to administrators and are sent to the configured provider as written. Private operator notes, credentials, photos, and unrelated conversations are not sent. Image attachments are not sent to the model; a text caption can trigger a reply, but an image-only message does not.

All AI provider and request settings are visible/editable in **Profile → Moderation console → AI agents → AI settings**: provider type (OpenAI-compatible or native Ollama), URL and model, API key, temperature, output token limit, conversation-history length, request timeout, and first/active/resumed reply delays. Native Ollama uses `/api/chat` and does not require an API key; OpenAI-compatible endpoints use `/v1/chat/completions` when given a host root. The API key is write-only in the panel and is never returned to the browser. The default reply delay is zero. A live status there shows the latest attempt and provider error details. `AI_API_KEY`, `AI_MODEL`, and `AI_API_BASE_URL` in the server environment are initial/fallback values until a corresponding setting is saved in the panel.

User messages and the listed public profile fields are sent to the configured provider to produce replies; review that provider's privacy and retention terms.
