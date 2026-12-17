# KRAVE Live — host-only broadcasts

KRAVE Live uses LiveKit for real-time media. The KRAVE API remains the control plane: it checks the signed-in member, creates the room, issues short-lived room-scoped tokens, and stores session metadata in PostgreSQL. Browser clients connect directly to the configured LiveKit service for audio/video; media is not proxied through the KRAVE VPS, Caddy, Socket.IO, or R2.

The first version is host-only: one host publishes camera and microphone, viewers receive video/audio but cannot publish tracks. There are no co-hosts, in-room chat, screen sharing, gifts, or recordings in this version. KRAVE does not record or store broadcasts by default. Viewers may still capture what they can see or hear.

## Configure the media service

1. Create a LiveKit Cloud project and obtain its WebSocket URL, API key, and API secret from the project credentials. These are separate from KRAVE credentials.
2. Add the values to the VPS `~/krave/.env`:

   ```dotenv
   LIVEKIT_URL=wss://your-project.livekit.cloud
   LIVEKIT_API_KEY=your-livekit-api-key
   LIVEKIT_API_SECRET=your-livekit-api-secret
   ```

   Use the exact WebSocket URL provided by LiveKit. Keep `LIVEKIT_API_SECRET` server-side; never put it in frontend code, commit it, or paste it into chat.
3. From `~/krave`, rebuild/recreate the app so Compose forwards the settings:

   ```bash
   docker compose up -d --build app
   docker compose logs --tail=60 app
   ```

   If all three values are validly present, `/api/runtime-config` reports `liveEnabled: true`; otherwise the Live tab stays disabled. No database volume reset is needed.

## Use and safety controls

- Signed-in, verified 18+ members can open **Live**, grant camera/microphone access for a private preview, then explicitly choose **Go live**. The stream title is optional.
- Viewers can watch, report a stream, or leave. The app suppresses live listings for hidden or blocked accounts; a block in either direction prevents joining.
- Hosts can mute their microphone, turn off their camera, or end the stream. The existing moderation console’s **Live** section lets an admin terminate an active room. Suspending a member also attempts to disconnect their live session and viewer connection.
- Browser camera and microphone permissions are required. Test on real supported mobile browsers before announcing availability.
- Review the updated Terms and Privacy Policy and LiveKit’s data-processing/retention settings before enabling the service for members. The policy discloses LiveKit as the real-time media provider and that KRAVE does not record broadcasts by default.

Live video service availability, capacity, and pricing are governed by the configured provider account. Monitor that account separately from KRAVE’s VPS and R2 usage.
