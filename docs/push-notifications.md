# KRAVE notification preferences and delivery

KRAVE lets each member choose in-app alerts, browser/device push, and email alerts in Profile. The email option uses the existing Resend setup and is off by default. Messages, matches, and (for admins) new safety reports can be delivered through selected channels. Message email/push content is generic and never includes chat text. Push is opt-in per browser/device; members can turn it off from Profile. Email alerts are throttled to at most one per event type per 15 minutes.

## Email preferences

Email notifications use the already configured `RESEND_API_KEY` and verified `EMAIL_FROM` sender. There is no extra provider or environment variable. Members opt in from **Profile → Notifications → Email notifications**; it is off by default and is available only for verified accounts when Resend is configured. Emails contain generic alert text and a link to KRAVE, not message content. Each account receives at most one email per event category (message, match, or admin report) in a 15-minute window. Turning email off takes effect immediately.

## Enable push on the VPS

1. Deploy the app update first. The app works without VAPID keys, but push remains disabled until configured; in-app alerts still work while the app is open.
2. Generate one VAPID key pair on the VPS from inside the running app container:

   ```bash
   cd ~/krave
   docker compose exec -T -w /app/server app node -e "console.log(JSON.stringify(require('web-push').generateVAPIDKeys(), null, 2))"
   ```

3. Copy the displayed `publicKey` and `privateKey` directly into the VPS `.env` as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`. Set `VAPID_SUBJECT=https://kraveapp.date/support` (the app’s public support page). Never share or commit the private key. Keep this pair stable; changing it means each browser/device must subscribe again.
4. Restart the app so it loads the keys:

   ```bash
   docker compose up -d --force-recreate app
   docker compose logs --tail=40 app
   ```

   The startup log should no longer say VAPID keys are unconfigured.
5. Sign in on each device, open **Profile → Notifications → Enable push notifications**, and accept the browser permission prompt. Confirm a message, match, and (on an admin device) a new report alert. Push delivery requires a supported browser and an internet connection.

On iPhone/iPad, web push requires a supported iOS/iPadOS version and KRAVE added to the Home Screen before subscribing. Browser support and permission settings vary by device. Users can disable push per device from the same Profile section; revoking browser permission in system settings may also be necessary.

The server stores push endpoint/key material per account and device. Subscriptions are deleted automatically when a push provider reports them expired. Removing a KRAVE account cascades its subscriptions. Push delivery is best-effort; users should not rely on it for emergency or time-critical safety alerts. Admins should continue checking the moderation console.
