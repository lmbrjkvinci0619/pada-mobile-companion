# Expo Observe

Production performance and error telemetry via [`expo-observe`](https://docs.expo.dev/eas/observe/introduction/).
The native module is **not available in Expo Go** — use a development or production build for real
telemetry. `lib/observability.ts` loads the package through a `require` guard, so Expo Go no longer
crashes at startup (`npm run go`); every Observe call there is a no-op. The other runtime native
modules are pinned to the versions Expo Go bundles.

The app is linked to Expo project `203ec5d8-6e91-42ec-b644-3c2dc7165d04`
(`extra.eas.projectId` in `app.json`).

## What is collected

| Signal | Source |
| --- | --- |
| Cold/warm launch, time to first render, time to interactive, bundle load | Automatic once the root layout is wrapped in `ObserveRoot` |
| Per-route navigation timings (`cold_ttr`, `warm_ttr`, `tti`) | `expo-router` integration |
| Unhandled JavaScript errors | Automatic global handler installed on import |
| Render-phase errors (with the React component stack) | `ObserveRoot` `errorBoundaryFallback` |
| Handled errors | `reportObserveError` at the catch site |
| Native crashes | Automatic (Android/iOS, `expo-observe` 58.0.5+) |
| Oversized `expo-image` decodes | `expo-image` integration (`'expo-image': true`) |
| Reanimated errors and warnings | `react-native-reanimated` integration (`reportWarnings: true`) |
| Custom events | `logObserveEvent` |

Expo Observe deletes data after 90 days. Data is grouped by environment
(`development` / `preview` / `production`). The value comes from
`OBSERVE_ENVIRONMENT` in `constants/config.ts`, which reads
`EXPO_PUBLIC_OBSERVE_ENVIRONMENT` (trimmed; an empty value is ignored) and
falls back to `__DEV__`, and is passed to `Observe.configure({ environment })`
in `lib/observability.ts`. The preview build profile sets it to `preview` in
`eas.json`, because release bundles always report `NODE_ENV=production` and
would otherwise pollute production data. Sampling is not configured, so every
installation dispatches.

`build.preview.env` only reaches `eas build`. A JS bundle published with
`eas update` on the preview channel is built from the local environment, so
export `EXPO_PUBLIC_OBSERVE_ENVIRONMENT=preview` (or pass
`eas update --environment preview` when the EAS environment defines it) for
those updates, otherwise the fallback labels them `production`.

`app.json` includes the `expo-observe` config plugin with its default
`consent: "granted"`. To collect only after the user opts in, set the plugin
option to `"not-granted"` and call `Observe.setConsent("granted")` from the
settings UI; that requires a new native build.

## Files

- `lib/observability.ts` — the guarded `expo-observe` import, the single
  `Observe.configure()` call, `AppRoot` (Observe's root when the native module
  is present, a pass-through otherwise), `logObserveEvent`,
  `reportObserveError`, and `useMarkInteractive`.
- `app/_layout.tsx` — mounts `<AppRoot errorBoundaryFallback={...}>` and
  forwards auth-initialization failures to Observe.
- `app/(tabs)/_layout.tsx` — logs `notification.opened`.
- `store/authStore.ts` — auth lifecycle events and handled error reports.
- `app/settings/feedback.tsx` — `feedback.submitted` events and submit errors.
- `eas.json` — the production and preview profiles upload JS source maps and
  native debug symbols; the preview profile tags its data with
  `environment: "preview"`.

There must be exactly one `Observe.configure()` call: every call replaces the
whole configuration, and the Expo Router integration cannot be toggled after
the first screen mounts.

## Time to Interactive

`useMarkInteractive(ready)` records TTI once `ready` becomes `true`. With the
Expo Router integration the metric is tagged with the current route, and only
the first call per navigation counts.

It is called in the entry screens: login, the four tabs, the deep-link targets
(`games/[id]`, `events/[id]`, `announcements/[id]`, `teams/[id]/index`,
`browse`, `p`, `p/[slug]`) and the list screens a custom link can open directly
(`announcements`, `events`). Add it to any new screen that can be the first
screen of a launch or a deep link:

```tsx
import { useMarkInteractive } from "@/lib/observability";

export default function Screen() {
  const { data, isLoading } = useSomething();
  useMarkInteractive(!isLoading);
  // ...
}
```

Call the hook unconditionally, before any early `return`. Gate it on the
screen's own readiness (data loaded, skeleton gone), not just mount, or TTI
under-reports.

## Events

Names are lowercase and dot-separated. Never put emails, names, free-text
content, or tokens in event names or attributes.

| Event | Attributes | Where |
| --- | --- | --- |
| `auth.signed_in` | `remember_me` | `authStore.login` |
| `auth.sign_in_failed` | `reason` (`credentials_rejected`, `session_rejected`, `profile_load_failed`, `unexpected`) | `authStore.login` |
| `auth.signed_out` | — | `authStore.logout` |
| `auth.session_expired` | — | `authStore.handleAuthExpired` |
| `notification.opened` | `target` (`announcement`, `game`, `event`, `none`) | `(tabs)/_layout` |
| `feedback.submitted` | `category` (`bug`, `feature`) | `settings/feedback` |
| `expo-image.oversized` | Library-generated | `expo-image` integration |
| `reanimated.error` / `reanimated.warning` | Library-generated | Reanimated integration |

Add an event with:

```ts
logObserveEvent("team.joined", { attributes: { source: "invite" } });
```

## Errors

- Unhandled JS errors are recorded automatically. Do **not** also send them
  through `reportObserveError` — it would double-count. Two app handlers chain
  on top of the one `expo-observe` installs when the package is imported:
  `index.ts` logs fatal/non-fatal errors to the console, and `app/_layout.tsx`
  adds them to the local crash journal. Each one calls the handler it replaced,
  so the error reaches Observe exactly once.
- Render errors are caught by the `ObserveRoot` boundary and recorded with the
  React component stack. Its fallback journals the error locally and offers a
  retry that re-mounts the app.
- Errors you catch and recover from should call
  `reportObserveError(error, { "error.origin": "..." })`. Everything reported
  is visible in the dashboard, so keep it free of PII.
- `reportObserveError` redacts emails, `Bearer …` credentials, and the values
  of `token=` / `password=` / `api_key=` / `sig=` style parameters from the
  message, the stack trace, and string attribute values before the report
  leaves the device. Do not rely on it as a security boundary — never pass
  names, free text, or whole request bodies as attributes.
- Errors that reach the automatic global handler are reported by the library
  verbatim, so an uncaught error whose message embeds a credential is out of
  reach. Throwing wrapped errors with a safe message is the only control there.

To silence the automatic handler, set `errorHandlingEnabled: false` in
`Observe.configure`. That does not affect `reportObserveError` or the boundary.

## Route parameter filtering

Sensitive route/query params are stripped from navigation metrics via
`filteredParams` in `lib/observability.ts` (`token`, `access_token`,
`refresh_token`, `id_token`, `code`, `email`, `password`, `url`, `sig`,
`signature`, `api_key`). When a filtered key is present the metric event omits
the resolved URL and sets `urlHidden: true`; `routeName` (a route pattern) is
unaffected. Add any new sensitive query key to that list.

`url` is filtered because `/browse?url=` accepts an arbitrary allow-listed URL
that may itself carry credentials or signing tokens.

## Build and symbolication

`eas.json` production and preview profiles:

```json
"uploadSourceMaps": true,
"ios": { "uploadDebugSymbols": true },
"android": { "uploadDebugSymbols": true }
```

- Source maps require EAS CLI 22+; debug symbols require EAS CLI 28.1 (iOS) /
  28.3 (Android). `cli.version` is pinned to `>= 28.3.0`.
- These only work for builds on Expo Build servers, not `eas build --local`.
- OTA updates need `eas update --upload-source-maps` to symbolicate errors from
  that update.

## Testing in a development build

Debug builds do not dispatch by default. To try the integration:

```bash
EXPO_PUBLIC_OBSERVE_DISPATCH_IN_DEBUG=1 npm run dev
```

PowerShell needs `$env:EXPO_PUBLIC_OBSERVE_DISPATCH_IN_DEBUG = "1"` on its own
line before `npm run dev`. Do not ship with that variable set — debug
performance distorts the dashboard. Release builds dispatch without any flag.

## Querying metrics

```bash
npx eas-cli@latest observe:versions
npx eas-cli@latest observe:metrics-summary
npx eas-cli@latest observe:metrics
npx eas-cli@latest observe:routes
npx eas-cli@latest observe:events
npx eas-cli@latest observe:errors
npx eas-cli@latest observe:session <session-id>
```

Dashboard: Expo project → **Observe** (Overview, Navigation, Events, Errors).

## Tests

`jest.setup.js` mocks `expo-observe` (`configure`, events, errors, and
`useObserve` are no-ops), so unit tests never need the native module.
`lib/observability.test.ts` asserts the `configure` payload, the
`logObserveEvent` / `reportObserveError` forwarding contract, and the PII
redaction applied to handled errors.
