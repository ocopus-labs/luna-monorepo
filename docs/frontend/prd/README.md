# Frontend rebuild PRDs

These are the requirements for the new SvelteKit 2 + Svelte 5 app in the pnpm/Turborepo monorepo, with shared packages and our own components on Bits UI. Launch waits for this rebuild.

**Scope:** parity with the current app plus every audit fix and launch decision. The launch is **India-only** and **restaurant-only** (business types `restaurant`, `cafe`, `bar`, `food_truck`; decision 2026-10-06): the backend keeps every type and feature, and the rebuild hides the rest. The sources are:

| Source | Contents |
|---|---|
| `../current/` | Behaviour today, with page Must-fix / Should-add rows |
| `../GAPS.md` | Cross-cutting gaps and backend dependencies |
| `docs/api-audit/FIX-LOG.md` | The Decisions table and the backend queue |

Every functional requirement (`<AREA>-FR-nn`) has testable acceptance criteria and traces back to those sources.

| PRD | Area | Own FRs |
|---|---|---|
| [00-foundations](00-foundations.md) | Personas, roles, tenancy, capability map, routing/auth, data fetching, errors, money paths & idempotency, realtime, offline, storage, formatting, design system, shared packages, exports, PWA, security, testing, launch config. **Read first.** | 119 |
| [01-auth-accounts](01-auth-accounts.md) | Staff auth, 2FA, email-OTP reset, sessions, account settings, deletion/export/consent | 37 |
| [02-onboarding-setup](02-onboarding-setup.md) | Business setup wizard | 31 |
| [03-pos-checkout](03-pos-checkout.md) | POS cart, quote, payments, KOT, offline, transactions (incl. STAFF own-shift view) | 78 |
| [04-orders-kds](04-orders-kds.md) | Orders, refunds, self-report confirm, KDS | 73 |
| [05-tables-reservations-waitlist](05-tables-reservations-waitlist.md) | Tables, reservations, waitlist | 46 |
| [06-online-ordering-customer-accounts](06-online-ordering-customer-accounts.md) | Storefront, QR ordering, customer accounts, tracking | 69 |
| [07-delivery](07-delivery.md) | Deliveries, drivers, zones, fees | 29 |
| [08-catalog](08-catalog.md) | Menu (services deferred), modifiers, POS layout | 39 |
| [09-inventory-purchasing](09-inventory-purchasing.md) | Stock, purchase orders, suppliers | 32 |
| [10-customers-loyalty-campaigns](10-customers-loyalty-campaigns.md) | CRM, segments, campaigns, loyalty | 42 |
| [11-team-scheduling-commissions](11-team-scheduling-commissions.md) | Team, permissions, clock, schedule (commissions deferred) | 56 |
| [12-appointments-resources](12-appointments-resources.md) | Appointments, resources (**deferred**: kept for the post-launch salon vertical) | 38 |
| [13-finance](13-finance.md) | Payments, refunds, cash drawer, expenses, tax/GST, accounting | 63 |
| [14-analytics-reports](14-analytics-reports.md) | Dashboard, analytics, reports, report builder | 50 |
| [15-ai-assistant-api-keys](15-ai-assistant-api-keys.md) | AI assistant, API keys | 42 |
| [16-settings-features](16-settings-features.md) | Settings shell and all settings pages, features | 67 |
| [17-franchise](17-franchise.md) | Franchise | 37 |
| [18-platform-admin](18-platform-admin.md) | Super-admin console, billing flows | 50 |
| [19-public-site-tracking](19-public-site-tracking.md) | Marketing, display board, trackers, maintenance | 32 |
| | **Total** | **1030** (975 at launch, 55 deferred) |

## Deferred at launch

These FRs keep their IDs so numbering stays contiguous, but are out of launch scope (FIX-LOG Decisions, 2026-10-06). Each row states a launch check.

| FR | PRD | Reason |
|---|---|---|
| `FND-FR-72` | [00](00-foundations.md) | Offline cash-payment intent: Q44/Q72 (offline orders queue without payment) |
| `ONL-FR-18` | [06](06-online-ordering-customer-accounts.md) | Customer phone-OTP sign-in: SMS deferred |
| `ONL-FR-19` | [06](06-online-ordering-customer-accounts.md) | Phone binding for Google accounts: SMS deferred |
| `ONL-FR-21` | [06](06-online-ordering-customer-accounts.md) | `requirePhoneVerification` gate: SMS deferred |
| `APT-FR-15` | [12](12-appointments-resources.md) | Multi-service booking: Q28 (post-launch); also covered by the restaurant-only cut below |

**Restaurant-only launch (decision 2026-10-06).** Only `restaurant`, `cafe`, `bar` and `food_truck` are offered; the service-vertical features are hidden by the capability map (`FND-FR-113` launch business types, `FND-FR-114` deferred features). Launch check for every row: no nav entry, feature-list row, action or request for the feature, and its routes render 404.

| FRs | PRD | What is deferred |
|---|---|---|
| `APT-FR-01..38` (38, all) | [12](12-appointments-resources.md) | Diary, booking, status, move, appointment checkout, commission attribution, resources; the PRD is kept for the post-launch salon vertical |
| `TEAM-FR-45..51` (7) | [11](11-team-scheduling-commissions.md) | Commissions: report, statements, staff rates (the appointment impact on leave approval inside `TEAM-FR-41` is also deferred; the FR stays) |
| `CAT-FR-02`, `-03`, `-17`, `-22` (4) | [08](08-catalog.md) | `/services` alias, per-vertical `catalogVocabulary`, service booking fields (duration, buffers, staff, `requiresResource`, resources), per-service commission. `CAT-FR-01` now gates on `menu` only |
| `ONB-FR-13` (1) | [02](02-onboarding-setup.md) | Per-type catalog vocabulary; the type picker offers only the 4 food types (`ONB-FR-05`) |
| `ORD-FR-16` (1) | [04](04-orders-kds.md) | "Orders" vs "Appointments" vertical copy |

Totals: 51 FRs deferred by this cut (50 new plus `APT-FR-15`, already deferred), 55 deferred overall (with `FND-FR-72`, `ONL-FR-18`, `-19`, `-21`). Amended in place rather than deferred: `FND-FR-06`, `-19`, `-84`, `-113` (plus the new `FND-FR-114`); `ONB-FR-03`, `-05`, `-14`, `-27`; `CAT-FR-01`, `-04`, `-11`, `-14`; `TEAM-FR-16`, `-27`, `-35`, `-41`; `TBL-FR-01`, `-41`; `ANL-FR-10`; `FIN-FR-49`; `SET-FR-09`, `-54`, `-57`; `PUB-FR-04`; `ADM-FR-08` (clarified: admins still filter by every type).

Launch-wide scope cuts that are handled inside FRs rather than by deferring them: STAFF see only an own-shift transactions view with masked customer data (`POS-FR-74`; the full payments list stays MANAGER+ and ACCOUNTANT, `POS-FR-61`, `FIN-FR-61`), India only (GST, INR, `en-IN`, Asia/Kolkata, Indian addresses with pincodes; other regimes, currencies and countries hidden, code stays generic), email-only campaigns and no SMS anywhere, and no plan-targeted announcements (Q39).

**Design references (2026-10-06).** Screenshots R01–R15 in [../design-refs/](../design-refs/README.md) added 43 FRs: 41 page-doc Should-add rows (2 mapped onto existing FRs, 2 sharing one FR) plus mobile nav `FND-FR-118`, `-119` and charts `FND-FR-115`. Their backend needs are `BE-DR-01..15` in FIX-LOG. Mapping: [../_review/design-refs-promotion.md](../_review/design-refs-promotion.md).

## Supporting files

| File | Contents |
|---|---|
| [OPEN-QUESTIONS.md](OPEN-QUESTIONS.md) | 76 questions, all resolved on 2026-10-06 (decided answers in bold; the rest take the recommendation). Each PRD §11 lists its questions as "Resolved: Qnn → answer". |
| [_inputs/order-item-contract.md](_inputs/order-item-contract.md) | The order-item payload contract (POS, online, QR) |
| [_TEMPLATE.md](_TEMPLATE.md) | PRD structure |

## Overlaps

When two PRDs specify the same page, the area PRD is the source of truth. PRD 16 owns only the settings shell, the nav, gating, and cross-cutting settings such as payments readiness, the tax rate in effect and the service charge. The overlapping pages are:
- tax and accounting: PRD 13
- loyalty settings: PRD 10
- API keys and assistant usage: PRD 15
