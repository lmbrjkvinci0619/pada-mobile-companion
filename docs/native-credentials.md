# Native credentials — push notifications and maps

Two shipped features need credentials that cannot live in the repository:

| Feature | Platform | Credential | Where it is configured |
| --- | --- | --- | --- |
| Push notifications | Android | FCM v1 service account | EAS credentials |
| Push notifications | iOS | APNs auth key (`.p8`) | EAS credentials |
| Push delivery (server) | — | `EXPO_ACCESS_TOKEN` | Cloudflare Worker secret |
| Event map | Android | Google Maps API key | EAS env var `GOOGLE_MAPS_API_KEY` |

iOS maps render with Apple Maps and need no key. The client-side push flow is
already wired: `services/notifications.ts` registers the Expo push token and
`register-push-token` stores it; `notify-urgent-announcement` sends through the
Expo Push API.

## Push notifications

1. **Android (FCM v1).** In the Firebase console, open (or create) the project,
   then Project settings → Service accounts → *Generate new private key*
   (JSON). Upload it to Expo:
   ```bash
   eas credentials --platform android
   ```
   Choose **Push notifications → Upload FCM v1 service account key**. Android
   push silently does nothing until this is done: token registration fails and
   `notify-urgent-announcement` has no device tokens to send to.
2. **iOS (APNs).** In the Apple Developer portal create an APNs auth key
   (`.p8`); note the key id and team id. Upload it:
   ```bash
   eas credentials --platform ios
   ```
   Choose **Push notifications → Upload APNs key**.
3. **Server delivery.** Create an access token in the Expo dashboard
   (Access Tokens) and store it as a Cloudflare Worker secret:
   ```bash
   cd workers && npx wrangler secret put EXPO_ACCESS_TOKEN
   ```
   (The legacy Supabase rollback stack also needs it as a Supabase secret.)
4. **Verify.** Open the app on a device, accept the push permission prompt,
   then send a test notification from <https://expo.dev/notifications> to the
   `ExponentPushToken[...]` the device registered.

## Google Maps API key (Android)

`components/ui/EventMap.tsx` renders `react-native-maps`. Without an Android
key the map renders blank in release builds. `app.config.js` injects the key
from the `GOOGLE_MAPS_API_KEY` environment variable at prebuild time, so it is
never committed.

1. In Google Cloud Console, enable **Maps SDK for Android** and create an API
   key.
2. Restrict it: Application restrictions → Android apps → add package name
   `org.pada.padabuddy` plus the signing SHA-1 fingerprint (`eas credentials
   --platform android` shows it under the EAS keystore).
3. Make it available to cloud builds:
   ```bash
   eas env:create --name GOOGLE_MAPS_API_KEY --value <key> --environment production
   eas env:create --name GOOGLE_MAPS_API_KEY --value <key> --environment preview
   ```
   For local builds add it to `.env` (gitignored).
4. Rebuild — the value is baked into the Android manifest at build time, so a
   rebuild is required after adding or changing it.
