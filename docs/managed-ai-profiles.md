# Managed AI profile accounts

Admins can create and manage clearly disclosed AI profiles from **Profile → Moderation console → AI agents**. Each account has public profile fields (name, age, gender, suburb/city, bio, interests, audience preference, and photos) plus private operator notes. The internal account has a random non-login credential. Admins can edit, pause, or reactivate profiles; pausing removes a profile from new discovery and stops automated replies without deleting its chat history.

Active AI profiles are marked **AI PROFILE** throughout discovery, profile details, and chat. They appear to members whose ordinary profile filters match; there is no separate viewer opt-in. Members can swipe and message them under the normal KRAVE rules. AI profiles do not automatically swipe.

## Generated replies

When a member sends a text message to an active AI profile, KRAVE can generate and store a reply using a server-side OpenAI-compatible chat-completions API. It includes the AI profile's public name, age, gender, city, bio and interests, plus up to 24 recent text messages in that conversation. Private operator notes, credentials, photos, and unrelated conversations are not sent. Image attachments are not sent to the model; a text caption can trigger a reply, but an image-only message does not. The AI badge and profile/chat disclosure tell members replies are generated; the AI must not claim to be human.

Configure the server environment:

- `AI_API_KEY` — API key for your chosen OpenAI-compatible provider (keep this secret on the server/VPS).
- `AI_MODEL` — model ID enabled for that key. Defaults to `gpt-4.1-mini`.
- `AI_API_BASE_URL` — API base URL; defaults to `https://api.openai.com/v1`. For compatible providers, set their HTTPS base URL.

Without a valid `AI_API_KEY`, replies stay disabled. Do not put the key in the client, admin profile fields, repository, or chat. User messages and the listed public profile fields are sent to the configured provider to produce replies; review that provider's privacy and retention terms. Do not put sensitive information in chats with AI profiles.

Replies are generated only in response to a member's text message. There is no automated swiping, and private operator notes are never included in model prompts.
