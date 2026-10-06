# MCP Tool Surface

The MCP server (`apps/api/src/modules/mcp/`) exposes the platform to AI assistants
over Streamable HTTP, authenticated by a `pos_k_…` API key. This document covers
the security model and — importantly — what is deliberately **not** exposed.

## Shape

| | |
|---|---|
| Tool groups | 29 (`tools/*.tools.ts`), one per backend domain |
| Tools | 204 |
| Scopes | 30 + `destructive` |
| Registration | `tools/index.ts` → `registerAllTools()` |
| Context | `interfaces/mcp-context.interface.ts` |

Each `register*Tools()` returns early unless the key holds its scope, so a tool
the key cannot use is **never registered** — it does not appear in `tools/list`
and the model cannot see or attempt it.

## Three layers of gating

1. **Scope** — coarse domain access (`orders`, `loyalty`, `franchise`, …).
   Chosen freely when minting a key.
2. **Permission** — the generic business-adapter vocabulary
   (`operations:*`, `catalog:*`, `billing:*`, …). `ApiKeyService.generate`
   enforces a **ceiling**: a key can never hold a permission its creator's role
   lacks (`ROLE_PERMISSIONS` in `src/lib/auth/roles.constants.ts`).
3. **`destructive`** — a meta-scope that grants nothing on its own. It unlocks
   the delete / cancel / refund / irreversible-send tools *within the scopes the
   key already holds*. Never implied; must be requested explicitly.

> Adding a permission string that is not in `ROLE_PERMISSIONS` makes the tool
> permanently dead code — the ceiling check rejects every key that would carry
> it. Always add to `roles.constants.ts` first.

`destructive-gating.spec.ts` pins all of this (56 cases).

## Deliberately excluded — do not "complete" these

Each of these wraps a service method that is unsafe to expose to a
business-scoped key. They were omitted on purpose:

| Method | Why |
|---|---|
| `AnnouncementService.getAll` / `create` / `update` / `remove` / `togglePublish` | **Platform-global.** No `restaurantId` on any of them — they mutate super-admin broadcasts across every tenant. Only `getActiveForUser` / `dismiss` are exposed, hard-wired to the key's own `userId`. |
| `LoyaltyService.expirePoints` / `evaluateAllTiers` | Cron jobs that mutate **every business on the platform**. |
| `PurchaseOrderService.checkAutoReorder` | Cron; scans all businesses and creates POs. |
| `SubscriptionService.handleExpiredGracePeriods` / `handleExpiredSubscriptions` | Cron; platform-wide downgrades. |
| `SubscriptionService.activateSubscription` / `handleCancellation` / `handlePaymentFailure` / `updateBillingPeriod` | Webhook-only. Must stay driven by verified Dodo signatures, not by a model. |
| `SubscriptionService.cancelSubscription` / `changePlan` / `createCheckoutSession` | Move real money; the latter two need a full Prisma `User`, not an id. |
| `FranchiseService.pushMenuToLocations` | The source comment documents it as a known-broken data-loss path that overwrites `MenuItem.categories` at every location. Fix it before exposing it. |
| `EinvoiceService.generateIrn` / `generateEwayBill` | Throw in production and emit legally invalid documents. Only `getEinvoiceStatus` is exposed. |
| `CustomerService.exportCsv` | Bulk decrypted-PII dump (up to 10 000 rows). |
| `NotificationService.registerDevice` / `removeDevice` | Keyed on `userId` with no tenant scoping — `removeDevice(userId, token)` takes no business id at all. |
| `OnboardingService.listIncompleteForOwner` | Keyed on `ownerId`; returns businesses across the owner's whole portfolio. |
| `CouponService.recordRedemption` | First param is a Prisma transaction client; not wrappable standalone. |
| `ReviewService.submitReview` / `myReviews` | End-customer identity actions requiring an `endCustomerId`, not staff actions. |
| `WaitlistService.trackPosition`, `DeliveryService.trackDelivery` | Public token lookups with no tenant scoping. |

## Adding a tool group

1. Confirm the module's barrel exports the service **and** the module exports it
   as a Nest provider — both are required, and they differ. (`CampaignService`
   needed adding to `CustomerModule.exports` for exactly this reason.)
2. Add the service to `McpContext`, the `McpService` constructor, and
   `buildContext()`.
3. Add the module to `McpModule.imports`.
4. Add the scope to `VALID_SCOPES` and to `frontend/src/lib/api/api-keys.ts`
   (`AVAILABLE_SCOPES` / `AVAILABLE_PERMISSIONS`) — the settings UI renders from
   those constants, so a scope missing there cannot be granted.
5. Register in `tools/index.ts`.

Watch for: `zod` is **v4**, so `z.record()` takes two args. Service param order
is not uniform — `userId` comes *before* the DTO in `KitchenStationService` and
*after* it in most others, and `approveLeaveRequest(id, restaurantId, …)` is
inverted. Both orders typecheck, so mistakes here are silent.
