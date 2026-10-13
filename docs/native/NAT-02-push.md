# NAT-02: push notifications (foundation + native channels)

What shipped with PUSH-01′..05 and NAT-02 (native-apps-brief §6, pwa-brief §6), how to run it locally, and what's still open. Screens from the emulator run are in `nat-02-screens/`.

## Pieces

| Piece | Where |
|---|---|
| Event catalogue (E1–E9), channels, Android channel ids, limits | `packages/domain/src/push.ts` |
| Tables `push_subscriptions`, `push_subscription_businesses`, `orders.accepted_by_id` | `apps/api/prisma/migrations/20261113100000_push_subscriptions` |
| Module: config, controllers, fan-out and send queues, senders | `apps/api/src/modules/push` |
| Pure rules: recipients (roles, shifts, quiet hours, caps), payload copy, channel renderers | `push-recipients.ts`, `push-payload.ts`, `push-render.ts` |
| Endpoint functions, native registration state machine | `packages/client-core/src/push` |
| Android wiring (channels, tap, foreground toast, sign-out) | `apps/web/src/lib/native/push.ts`, `push-routing.ts` |
| google-services.json check and copy, app id suffix | `apps/mobile/scripts/google-services.cjs`, `scripts/mobile.mjs`, `android/app/build.gradle` |

## Events and producers

| Event | Producer |
|---|---|
| E1 new QR order / E2 waiting for a manager | `order.awaiting_approval` from the QR and online order services; E2 also 3 min after an E1 that's still waiting (cancelled on accept/reject, re-checked at send) |
| E3 order ready | `order.status_changed` → `ready`, to the waiter (the acceptor for QR/online orders, `orders.accepted_by_id`) |
| E4 stock count variance | `inventory.count_variance_alert` (ported from the notification module; the old listener sent the variance amount in the title, which broke the money rule) |
| E5 low stock | `catalog.stock_state` low/out, batched 10 min, once per item per business day |
| E6 table call | `service_request.created` (call staff from the QR page) |
| E7 daily summary ready | the existing daily-summary scheduler, when it renders a closed day. No figures. Never STAFF or ACCOUNTANT |
| E8 approval request | none yet (BE-NAT-01) |
| E9 device needs attention | skeleton: `emitDeviceAttention()` is wired end to end; NAT-12/NAT-05 produce it |

## Local run

API (FCM by path, never copied into the repo):

```sh
FCM_SERVICE_ACCOUNT_FILE=/path/outside/repo/service-account.json pnpm --filter api start:dev
```

Android app with push:

```sh
GOOGLE_SERVICES_JSON=/path/outside/repo/google-services.json pnpm --filter mobile mobile:build
```

`mobile.mjs sync` refuses a google-services.json without a client for the package being built, and says how to fix it. The Firebase project `hyper-8bbbb` only has the NAT-00 spike's package (`<appId>.spike`) today, so until the real id is added there, local push tests build with `--app-id-suffix=.spike` (installs over the spike app). Never ship a suffixed build.

## APNs

There is no Apple key yet. `ApnsSender` (ES256 provider token, HTTP/2 via `node:http2`, one connection, token refreshed every 50 min) is tested against a local HTTP/2 server in `senders.spec.ts`: headers, body, JWT signature, status → prune/retry/failure. For the first real send: create the key (NAT-01 §3.2), set `APNS_KEY_FILE`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`, `APNS_ENV=development` for an Xcode build, register a device token through `PUT /push/subscriptions` with `channel: apns`, and use `POST /push/subscriptions/:id/test`.

## Open

- ~~Web Push UI and service worker (PUSH-06..08).~~ Shipped: the worker's `push`/`notificationclick`/`pushsubscriptionchange` handlers (`apps/web/src/lib/pwa/push-handler.ts`), the page bridge (`push-bridge.ts`), the browser store (`push.svelte.ts`, `web-push.ts`) and Account › Notifications › This device (`DeviceAppSection.svelte`, `DevicePushBusiness.svelte`), which also shows the Android app's FCM subscription. `PUT /push/subscriptions` takes `previousEndpoint` so a rotated endpoint or VAPID key moves the same row and keeps its business prefs. Real-Chrome e2e: `apps/web/tests/pwa/push.spec.ts` (needs Google Chrome; Chrome refuses push in Playwright's off-the-record contexts, so it uses persistent profiles).
- PUSH-10: remove `FirebasePushProvider`, `firebase-admin`, `DeviceToken` and the MCP `send-push` tool's path (a TODO in `notification.module.ts`).
- The permission prompt's "useful moment" is the orders, POS, tables and dashboard screens until NAT-04's captain flow and Owner home exist.
- Counters (`push_sent`/`push_pruned`/`push_failed` per channel) are in-process only; exporting them is the admin monitoring pass.
