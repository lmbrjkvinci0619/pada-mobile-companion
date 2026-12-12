# Expo Observe

Production performance and error telemetry via [`expo-observe`](https://docs.expo.dev/eas/observe/introduction/).
The native module is **not available in Expo Go** — use a development or production build.

The app is linked to Expo project `203ec5d8-6e91-42ec-b644-3c2dc7165d04`
(`extra.eas.projectId` in `app.json`).

## What is collected

| Signal | Source |
| --- | --- |
| Cold/warm launch, time to first render, time to interactive, bundle load | Automatic once the root layout is wrapped in `ObserveRoot` |
| Per-route navigation timings (`cold_ttr`, `warm_ttr`, `tti`) | `expo-router` integration |
| Unhandled JavaScript errors | Automatic global handler installed on import |
| Render-phase errors (with the React component stack) | `ErrorBoundary` → `reportObserveError` |
| Handled errors | `reportObserveError` at the catch site |
| Native crashes | Automatic (Android/iOS, `expo-observe` 58.0.5+) |
| Oversized `expo-image` decodes | Automatic `expo-image.oversized` events |
| Reanimated errors (and optional warnings) | `react-native-reanimated` integration |
| Custom events | `logObserveEvent` |

Expo Observe deletes data after 90 days. Data is grouped by environment
(`development` / `production`, derived from `process.env.NODE_ENV`). Sampling is
not configured, so every installation dispatches unless changed in
`lib/observability.ts`.

## Files

- `lib/observability.ts` — the single `Observe.configure()` call plus
  `logObserveEvent`, `reportObserveError`, and `useMarkInteractive`.
- `app/_layout.tsx` — exports `ObserveRoot.wrap(RootLayout)` and forwards
  render/auth-initialization failures to Observe.
- `app/(tabs)/_layout.tsx` — logs `notification.opened`.
- `store/authStore.ts` — auth lifecycle events and handled error reports.
- `app/settings/feedback.tsx` — `feedback.submitted` events and submit errors.
- `eas.json` — production profile uploads JS source maps and native debug
  symbols.

## Time to Interactive

`useMarkInteractive(ready)` records TTI once `ready` becomes `true`. With the
Expo Router integration the metric is tagged with the current route, and only
the first call per navigation counts.

It is called in the entry screens: login, the four tabs, and the deep-link
targets (`games/[id]`, `events/[id]`, `announcements/[id]`, `teams/[id]/index`).
Add it to any new screen that can be the first screen of a launch or a deep
link:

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
| `expo-image.oversized` | Library-generated | `expo-image` |
| `reanimated.error` / `reanimated.warning` | Library-generated | Reanimated integration |

Add an event with:

```ts
logObserveEvent("team.joined", { attributes: { source: "invite" } });
```

## Errors

- Unhandled JS errors are recorded automatically. Do **not** also send them
  through `reportObserveError` — it would double-count.
- Render errors are caught by `ErrorBoundary` in `app/_layout.tsx`, journalled
  locally by `lib/crashReporting.ts`, and reported to Observe with the
  component stack in `error.context`.
- Errors you catch and recover from should call
  `reportObserveError(error, { "error.origin": "..." })`. Keep messages free of
  PII; everything is visible in the dashboard.

To silence the automatic handler, set `errorHandlingEnabled: false` in
`Observe.configure`. That does not affect `reportObserveError`, the boundary,
or native crashes.

## Route parameter filtering

Sensitive route/query params are stripped from navigation metrics via
`filteredParams` in `lib/observability.ts` (`token`, `access_token`,
`refresh_token`, `code`, `email`). When a filtered key is present the metric
event omits the resolved URL and sets `urlHidden: true`; `routeName` (a route
pattern) is unaffected. Add any new sensitive query key to that list.

## Build and symbolication

`eas.json` production profile:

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

Do not ship with that variable set — debug performance distorts the dashboard.
Release builds dispatch without any flag.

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
