# Managed profile accounts

Administrators create and manage internal managed profiles from **Profile → Moderation console → AI agents**. Each account has normal public profile fields (name, age, gender, suburb/city, bio, interests, audience preference, and photos) plus private operator notes. The internal account has a random non-login credential. Administrators can edit, pause, or reactivate profiles; pausing removes a profile from new discovery and stops automated replies without deleting its chat history.

Active profiles appear to members whose ordinary profile filters match. Members can swipe and message them under the normal KRAVE rules. These profiles do not swipe automatically.

## Generated replies

When a member sends a text message to an active managed profile, KRAVE can generate and store a reply using a server-side OpenAI-compatible chat-completions API. The request includes the profile's public name, age, gender, city, bio and interests, the admin-configured reply style/instructions, plus up to 24 recent text messages in that conversation. Reply style instructions are private to administrators and are sent to the configured provider as tone/interaction guidance; they cannot override the system safety rules. Private operator notes, credentials, photos, and unrelated conversations are not sent. Image attachments are not sent to the model; a text caption can trigger a reply, but an image-only message does not.

Configure the server environment:

- `AI_API_KEY` — API key for your chosen OpenAI-compatible provider (keep this secret on the server/VPS).
- `AI_MODEL` — model ID enabled for that key. Defaults to `gpt-4.1-mini`.
- `AI_API_BASE_URL` — API base URL; defaults to `https://api.openai.com/v1`. For compatible providers, set their HTTPS base URL.

Without a valid `AI_API_KEY`, replies stay disabled. Do not put the key in the client, admin profile fields, repository, or chat. User messages and the listed public profile fields are sent to the configured provider to produce replies; review that provider's privacy and retention terms.
