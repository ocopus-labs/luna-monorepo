# Investor-Readiness Roadmap — RestaurantPro / ocopus

*Compiled 2026-07-12 from a fresh code-level analysis (backend maturity, mobile UX, and reconciliation of the 2026-03/04 audit docs against current `feat/customer-auth`).*

## How to read this

Investment risk lives in two places, and they need different fixes:

- **What investors SEE** — the live demo, the mobile experience, the pitch surfaces. Cheap, visible, high-signal.
- **What their engineer/lawyer FINDS** — code quality, correctness of money paths, tenant isolation, compliance posture. Deeper, invisible until diligence, but deal-killing.

The phases below are ordered to buy down risk in the right sequence: **first know your true state, then make the demo shine, then close the diligence gaps.** Do not skip Phase 0 — several "known critical bugs" from the old audit have an **unknown** current status because the money paths have zero tests, and the docs contradict the README on encryption and GDPR.

Effort is in **dev-days** for one experienced full-stack engineer. Tags: 🟢 demo-visible · 🔴 diligence-blocker · ⚖️ legal/compliance.

---

## Phase 0 — Ground truth (2–3 days) — DO THIS FIRST

You cannot plan honestly until the stale-doc contradictions are resolved in code. Output of this phase is a one-page "true status" that replaces the conflicting claims across `MVP_AUDIT_REPORT.md`, `README.md`, and `DATA-COMPLIANCE-AUDIT.md`.

| # | Task | Effort | Why |
|---|---|---|---|
| 0.1 🔴 | ~~**Re-verify the 8 MVP "CRITICAL" bugs**~~ **DONE 2026-07-12.** Result: **6 FIXED, 2 PARTIAL, 0 OPEN.** Fixed: price manipulation (`order.service.ts:89-189`), refund race (`payment.service.ts:428` FOR UPDATE), inventory negative (`inventory.service.ts:236` FOR UPDATE), trial expiry (`subscription.service.ts:39`), session sameSite='lax' (`auth.config.ts:190`), frontend owner-fallback removed (`+layout.server.ts:60`). **PARTIAL → see Phase 2.1:** Bug 2 payment double-charge (no DB unique constraint, TOCTOU race), Bug 5 inventory deduction (nested independent tx + swallowed errors). | ✅ done | The two PARTIALs are the only surviving money-path correctness risks; everything else the old audit called CRITICAL is genuinely fixed. |
| 0.2 ⚖️ | **Confirm actual PII field-encryption coverage.** Audit says plaintext; README claims AES-256-GCM everywhere. Grep the schema + services: which of `taxId, address, phone, email, customerInfo, billingAddress` are actually encrypted at rest vs plaintext. | 0.5d | Determines whether compliance is a Phase-3 build or already partly done. |
| 0.3 | **Reconcile IMPLEMENTATION-STATUS** against the post-audit feature commits (`dd602dd`, `ac81d7c`, `82c03e2`, `6a6fc91`). Produce a current % table. | 0.5d | Stops you re-building things that already shipped. |

---

## Phase 1 — Demo blockers (4–6 days) — make it shine on a phone

All cheap, all things an investor will literally touch. The customer ordering flows are already mobile-first and strong; the gaps are safe-area clipping and the back-office.

| # | Task | Effort | Why |
|---|---|---|---|
| 1.1 🟢 | **Add `viewport-fit=cover`** to `app.html` viewport meta. | 5 min | One line. Without it, every `env(safe-area-inset-*)` in the codebase resolves to 0 on notched iPhones — bottom nav and cart bar clip under the home indicator. Single highest ROI fix. |
| — | **Phase 1 mobile shipped in frontend PR #6** (`feat/mobile-polish` → main), build-verified: 1.1 viewport-fit, 1.3 touch targets, 1.4 single SW, 1.2 responsive tables (11 pages), 1.6 back button, 1.5 branding. Skeletons skipped (SSR load = data present on first paint). Deferred: admin/report tables. | ✅ | — |
| 1.2 🟢 | **Mobile-friendly tables (DONE 2026-07-12, PR #6).** Decision: instead of a heavy `ResponsiveTable` component (Svelte 5 snippets make a generic column-config awkward, and it'd diverge from the 8 pages already using hand-written card fallback), apply **progressive column hiding** — the pattern already used by `customers`/`campaigns`/`segments`. Rule: identifier + primary amount + status + actions always visible; secondary cols hidden at `sm`/`md`/`lg`. Done: `orders/history`. In flight: `orders/completed`, `pos/transactions`, `menu/items`, `expenses/{daily,monthly,reports}`, `tables/reservations`, `settings/{api-keys,accounting}`, `customers/[customerId]`. **Deferred** (lower demo priority / complex report tables): all `admin/*`, `dashboard/reports`, `reports/gst`, `orders/[orderId]`, `dashboard/businesses`. | ~1d | The customer/restaurant-facing operational pages are the demo surface; admin/report tables are internal and can follow. |
| 1.3 🟢 | **Bump touch targets to ≥44px** on mobile: button `sm`/`icon` variants, bottom-nav tabs, customer ADD/stepper controls (currently 28–36px). | 0.5d | Fails Apple 44px / Android 48px guidance; feels cramped in a hands-on demo. |
| 1.4 🟢 | **Fix PWA `start_url`** (`/dashboard` is auth-gated) to a clean logged-out entry, and verify the double SW registration (vite-pwa auto-register vs manual `register('/sw.js')` in `pwa-update-prompt.svelte`). | 0.5d | First impression when an investor installs the PWA. |
| 1.5 🟢 | **Polish pass**: replace placeholder "Acme Inc." branding in `(auth)/+layout.svelte`; add loading skeletons to customer item lists; make category pills independently sticky. | 0.5–1d | Small tells of unfinished-ness that erode a premium impression. |
| 1.6 🟢 | **`MobilePageHeader.svelte` with back button** for deep nested routes (settings sub-pages currently rely on browser back). | 0.5d | Navigation dead-ends on mobile look broken in a demo. |

---

## Phase 2 — Financial correctness + tenant isolation (5–10 days) — the diligence core

Depends on Phase 0 findings. If 0.1 shows the criticals are fixed, this phase shrinks to hardening + tests. If any are OPEN, they lead this phase.

| # | Task | Effort | Why |
|---|---|---|---|
| 2.1a 🔴 | ~~**Bug 2 — payment double-charge (PARTIAL).**~~ **DONE 2026-07-12.** Added `idempotencyKey` column + `@@unique([restaurantId, idempotencyKey])` (migration `20260712000000_add_payment_idempotency_key`). Both POS payment paths (`payment.service.ts`: single + split) now set the key and catch the DB unique violation (P2002 → `ConflictException`); pre-check uses the indexed column; split carries the key on its first row only. Typecheck clean. **Migration not yet applied to any DB** — run `npx prisma migrate deploy`. | ✅ done | Direct cash-loss race closed at the DB layer. |
| 2.1b 🔴 | ~~**Bug 5 — inventory deduction atomicity (PARTIAL).**~~ **DONE 2026-07-12.** `processStockTransaction`/`deductForOrder` now accept the caller's `tx` and join it (deduction commits atomically with order completion in `order.service.ts`); errors propagate in the tx path instead of being swallowed. **Product decision baked in:** auto-deduction uses `allowNegative=true` so insufficient stock records an oversell (stock goes negative + alert) rather than *blocking* order completion — standalone stock ops keep the negative guard. Typecheck clean. | ✅ done | Order + stock deduction are now one atomic commit; no silent drift. Revisit the oversell-vs-block choice if you'd rather hard-block. |
| 2.2 🔴 | ~~**Prisma tenant-isolation middleware (`$extends`).**~~ **DONE (shadow mode) 2026-07-12, backend PR #15.** Built as `AsyncLocalStorage` `TenantContext` + middleware (seeds `restaurantId` from the `business/:businessId` URL) + a Prisma client extension routing every op through a pure `decideScope()` (inject/assert on the 17 tenant models; `runCrossTenant()` escape hatch for admin/auth/franchise/webhooks). Wired by returning the extended client from the `PrismaService` constructor (surface-tested: models/`$transaction`/`$connect`/lifecycle survive the swap). Note `$use` is **removed in Prisma 6** — had to use `$extends`. **Ships in SHADOW mode** (`TENANT_ISOLATION_ENFORCE` unset → violations only logged, args never changed); flip to enforce after shadow logs are clean in a full-boot staging run (can't full-boot here — Redis unreachable). **Follow-ups:** result-level assertion for by-id `findUnique/update/delete`; audit `runCrossTenant` opt-out sites before enforcing. | ✅ done (shadow) | One forgotten `where` = cross-tenant leak; now structurally guarded. Shadow-first because a botched enforcing middleware is worse than the convention — enforce only after staging observation. |
| 2.3 🔴 | ~~**Global `ValidationPipe` with whitelist**~~ **DONE 2026-07-12, backend PR #10.** Added global `ValidationPipe({ whitelist: true, transform: true })` in `main.ts`. Used `whitelist` (strip) not `forbidNonWhitelisted` (reject) to avoid breaking clients that send extra fields. All 76 DTOs verified decorated; webhooks use raw `@Req()` body so unaffected. App boot-verified. | ✅ done | Closes mass-assignment / over-posting across the entire API. |
| 2.4 🔴 | ~~**Remove silent security fallbacks**~~ **DONE 2026-07-12, backend PR #10.** `encryptField` throws in prod without `FIELD_ENCRYPTION_KEY` (+ startup hard-require); Razorpay sigs use `crypto.timingSafeEqual` (4 sites); loud prod warnings for missing `REDIS_URL`/`BLIND_INDEX_KEY`. | ✅ done | Each was a latent prod incident waiting for a config slip. |

---

## Phase 3 — Compliance essentials (8–12 days) ⚖️ — the legal diligence gate

Self-rated 4.5/10. EU (GDPR) + India (DPDPA, ₹250cr fines) + clinic vertical (HIPAA-adjacent). Counsel *will* find these. Scope depends on 0.2.

**Status update (2026-07-12):** the 2026-04-07 audit is stale. Survey of the current code found a **real** GDPR layer already exists for staff `User` accounts (erasure, export, retention, consent model + endpoints, AES-256-GCM field-encryption util). Erasure/export/retention (3.1/3.2/3.5) are now **DONE for both** staff and end-customers (backend PR #16 added the missing end-customer half). Remaining Phase-3 work is 3.3 (finish/fix `Customer` field encryption — decrypt-on-read is imported but never called, and `update()` writes PII plaintext + desyncs the blind index — a real bug), 3.4 (consent **revoke** + anonymous cookie consent; PII in audit-log `details`), and 3.6 (DPAs — legal paperwork).

| # | Task | Effort | Why |
|---|---|---|---|
| 3.1 ⚖️ | ~~**GDPR Right to Erasure** — real deletion/anonymization endpoint (customer + account).~~ **DONE 2026-07-12.** Staff `User` already had `AnonymizationService` + `DELETE /users/me` + 30-day grace (pre-existing). **End-customer** erasure added, backend PR #16: `EndCustomerAnonymizationService` + `DELETE /customer-auth/me` (202) + cancel — redacts account identity **and** all per-business `Customer` profiles (incl. blind indexes), deletes sessions/accounts/tokens, keeps rows so orders stay intact. Uses the Phase-2.2 `runCrossTenant` hatch. | ✅ done | Both identity systems now honor Art. 17; promise-vs-reality gap closed. |
| 3.2 ⚖️ | ~~**Data portability self-export** (user-triggered, machine-readable).~~ **DONE 2026-07-12.** Staff `User` export pre-existing (`DataExportService` + `POST /users/me/export`, JSON). **End-customer** export added, PR #16: `POST /customer-auth/me/export` → JSON package (profile, session metadata sans tokens, per-business profiles + loyalty, orders). | ✅ done | Art. 20 satisfied for both. **Follow-up:** async ZIP/CSV delivery + export-tracking model (currently synchronous JSON). |
| 3.3 ⚖️ | ~~**Complete PII field encryption.**~~ **DONE (Customer) 2026-07-12, backend PRs #17 + #18.** The AES-256-GCM util existed but Customer encryption was write-mostly and **broken**: reads returned ciphertext (decrypt never called), `update()` downgraded rows to plaintext + desynced the blind index, and dedup keyed off the random-IV `phone` column (never matches). PR #17 fixed CustomerService (single encrypt-write / decrypt-read path + blind-index dedup & search; 7 round-trip tests). PR #18 closed the two remaining **plaintext bypasses** (`CustomerLinkerService` self-signup + `OnlineOrderService` anonymous checkout) by extracting a shared `customer-pii` util every writer uses. **Reservation** contact PII now encrypted too (PR #20); dedup made **race-proof** via `@@unique([restaurantId, phoneIndex])` + P2002→409 (PR #22). **Still plaintext (follow-up):** `Order`/`Payment` `customerInfo` JSON (larger read-path sweep). | ✅ done (Customer + Reservation) | Was a live data-integrity bug, not just a missing control. All customer/reservation write paths consistent + dedup race-proof. Order/Payment JSON remaining is lower-traffic PII. |
| 3.4 ⚖️ | ~~**Consent management** — consent records; stop PII leaking into audit-log `details`.~~ **DONE (backend) 2026-07-12, backend PR #19.** `ConsentRecord` model pre-existed but logic was inline + incomplete. Added `ConsentService`: append-only records with policy **version** + IP/UA, **effective-state** (latest non-revoked per type), and **revoke** (Art. 7(3) — stamps `revokedAt` + appends withdrawal event); new `POST /users/consent/:type/revoke` + `GET /users/me/consents/effective`; `RecordConsentDto` validates types. Also redacted raw PII from `CustomerService` update/delete audit `details` (log field names, not values). 6 tests. **Frontend banner already exists** (`frontend/src/lib/components/global/cookie-consent.svelte`, mounted in the root `+layout.svelte`): first-visit localStorage gate, Essential-Only / Accept-All, posts the `{consents:[…]}` shape to `/api/v1/users/consent`, mobile-responsive. So 3.4 is complete end-to-end. | ✅ done | GDPR/DPDPA consent basis + withdrawal now real; audit log no longer a secondary PII store; banner live. |
| 3.5 ⚖️ | ~~**Data retention / TTL jobs.**~~ **DONE 2026-07-12.** Staff `DataRetentionService` (daily 3AM cron) pre-existing: purges expired verification tokens, webhook events >90d, and enforces the 30-day staff-erasure grace. **End-customer** `EndCustomerRetentionService` added, PR #16: daily cron purges expired end-customer sessions + verification tokens (previously never cleaned) and enforces end-customer erasure grace. | ✅ done | Art. 5(1)(e) enforced for both identity systems. **Follow-up:** aged order/audit-log archival to cold storage still not built. |
| 3.6 ⚖️ | **Sign DPAs** with all subprocessors (Razorpay, Dodo, Resend, Cloudinary, Google, DB/Redis hosts); publish Cookie Policy + DPA pages. | 0.5d eng + legal | All currently unsigned; flagged as required before production. Mostly a paperwork/legal task, not engineering. |

---

## Phase 4 — Test coverage + quality hardening (ongoing, ~8–10 days to a credible baseline) 🔴

The #1 engineering red flag: ~11 specs for 65 services; `order.service.ts` (2,480 lines) and `payment.service.ts` (890) have none.

| # | Task | Effort | Why |
|---|---|---|---|
| 4.1 🔴 | **Money-path test suites — STARTED 2026-07-12, backend PR #11.** First unit coverage for payment (idempotency Bug 2: pre-check + P2002 race → Conflict, key persisted) and inventory (Bug 5: tx-join, error propagation vs swallow, allowNegative oversell). Refund-race (Bug 3, PR #12) + order price-validation (Bug 1, PR #13) added. **All four revenue-critical bugs (1, 2, 3, 5) now both FIXED and TESTED.** Webhook idempotency (Dodo/Razorpay/Stripe, PR #14) added — signature gate + already-processed skip + retry-status handling across all three providers. **39 money-path/webhook tests, 99 passing suite-wide, 0 regressions.** Phase 4.1 complete for the money path. | ✅ **done (money path)** | Locks in the money-path fixes AND the webhook dedup that protects against double-charging on provider redelivery. Prerequisite for safely doing 2.2 tenant isolation is now in place (a working test harness exists). |
| 4.2 🔴 | ~~**Tenant-isolation tests** — prove cross-tenant reads are blocked after 2.2.~~ **DONE 2026-07-12, backend PR #15.** 32 tests: `decideScope` inject/assert/violation matrix across read/bulk/create/createMany/by-id ops, ALS context isolation + await-propagation + escape hatch, shadow-vs-enforce wrapper, URL parsing, extended-client surface. | ✅ done | Demonstrates the isolation model works, not just exists. |
| 4.3 | **Break up god-objects** opportunistically (`order.service.ts`, `admin.service.ts`) and burn down the 304 `any` in the money/customer modules as you add tests. | ongoing | Maintainability; makes 4.1 tractable. Don't block the raise on this. |
| 4.4 | **Structured logging + request/correlation IDs.** | 1–2d | Production observability; nice-to-have for diligence, not a blocker. |

---

---

## Phase 5 — Pre-raise close-out (added 2026-07-19)

Added after the vertical gap audit (`docs/POS-VERTICAL-GAP-AUDIT.md`, which audited the
retail path, GST/compliance, and offline-first). Phases 0–4 are largely ✅; these are the
items that remain genuinely *pre-investment*.

**Deliberately out of scope before the raise:** the three bets from the gap audit — retail
(~2–3 mo), GSP e-invoice integration (3–5 wks), offline-first (~4–5 mo). They are the
**use-of-funds narrative**, not pre-raise work. An audited, scoped gap analysis is a stronger
diligence artifact than one of the three half-built.

| # | Task | Effort | Why |
|---|---|---|---|
| 5.1 🔴⚖️ | ~~**Neutralize the simulated e-invoice / e-way-bill path.**~~ **DONE 2026-07-19.** No IRP/GSP integration exists, but `generateIrn`/`generateEwayBill` were emitting values stored as `'generated'` and indistinguishable downstream from real ones (the e-way bill number `EWB${ts}` was wholly invented). Added `assertSimulationAllowed()` — **fails closed in production unconditionally**, and outside production requires `EINVOICE_ALLOW_SIMULATION=true`; mirrors the fail-closed convention in `lib/crypto/field-encryption.ts` (Phase 2.4). IRN now stored as new status **`simulated`** (never `generated`/`registered`); e-way bill prefixed `SIMULATED-`; operator-facing badge renders "Simulated — Not Valid" (destructive). Corrected the misleading docstrings on `irn-generator.ts` (the SHA-256 derivation *is* spec-correct — the invalidity comes from never being IRP-registered, which the old comment obscured). 6 unit tests; backend tsc clean; no regressions (226 tests pass). | ✅ done | The one item here that was a genuine diligence landmine: legally invalid government artifacts sitting in a live, role-gated code path. |
| 5.2 🔴 | **Apply the pending payment-idempotency migration.** Phase 2.1a is marked done but notes *"migration not yet applied to any DB"* — so the Bug-2 double-charge fix is **not actually live**. Run `npx prisma migrate deploy`. | minutes | The fix is only real once the unique constraint exists in the DB. |
| 5.3 🔴 | **Flip tenant isolation from shadow → enforce.** Phase 2.2 ships with `TENANT_ISOLATION_ENFORCE` unset — violations are logged, args never changed. Needs a clean full-boot staging run, then the flip. Blocked on the noted follow-ups (result-level assertion for by-id ops; audit `runCrossTenant` opt-out sites). | 1–2d | "We built isolation but it's off" is a weak diligence answer. |
| 5.4 ⚖️ | **Start DPAs (Phase 3.6).** Pure lead time — start now, finishes itself. | 0.5d + legal | Only remaining Phase-3 item; unsigned subprocessor DPAs block production. |
| 5.5 🔴 | ~~**Inter-state GST (IGST) — wire buyer state through.**~~ **DONE 2026-07-19.** Turned out to need more than a wire-through: naively passing buyer state at all three call sites would have introduced a **new** bug, because GST place of supply for *restaurant service* is where the service is performed (the supplier's location) — so dine-in/takeaway/delivery are correctly intra-state even for an out-of-state registered customer, and only **goods** follow the buyer. Added `tax/utils/place-of-supply.ts`: `getSupplyType()` (goods = retail/wholesale/grocery, everything else service), `deriveStateCodeFromGstin()` (GSTIN chars 0–1, validated 01–38, returns `undefined` rather than guessing), and `resolvePlaceOfSupply()`. Wired into the **POS path** (`order.service.ts`) — the one retail will use — resolving from `Restaurant.type` + `Customer.taxId`. The two food-ordering paths (`customer-order.service.ts`, `online-order.service.ts`) now carry explicit comments documenting *why* they intentionally stay intra-state, converting accidental correctness into documented correctness. 14 unit tests incl. CGST/SGST-vs-IGST integration against `calculateTaxForOrder`; `metadata.placeOfSupply` now records the resolved state, not always the business's own. tsc clean; 240 tests pass, no regressions. | ✅ done | Closes the "money path is fully fixed and tested" claim honestly, and makes the retail vertical's tax correct before retail is built. |

**Known-and-scoped (documented, not pre-raise):** the remaining compliance gaps — HSN/SAC
master lookup, GSTN-schema GSTR-1/3B filing JSON, composition-scheme handling, amount-in-words
+ place-of-supply on the invoice document, and gapless-numbering hardening — are catalogued
with effort estimates in `docs/POS-VERTICAL-GAP-AUDIT.md`. Documenting them beats being
surprised by them in diligence.

---

## Suggested sequencing (the "before-investment" sprint plan)

Assuming one engineer, ~6 weeks to a strong position:

1. **Week 1** — Phase 0 (ground truth) + Phase 1.1–1.4 (mobile P0). *You now know your real state and the demo shines.*
2. **Week 2** — Finish Phase 1 polish + Phase 2.2/2.3/2.4 (isolation + validation + fallbacks). *Cheap-but-critical hardening.*
3. **Weeks 3–4** — Phase 2.1 (any open financial bugs) + Phase 4.1 (money-path tests). *The correctness story.*
4. **Weeks 4–6** — Phase 3 (compliance) in parallel with legal on DPAs. *The legal gate.*

**Minimum viable "safe to demo + start conversations":** Phase 0 + Phase 1 (~1.5 weeks).
**Minimum viable "survive technical + legal diligence":** add Phase 2, 3, and 4.1 (~5–6 weeks total).

## What's already strong (lead with these in the pitch)

- Clean modular NestJS architecture (37 domains), self-rated 8.2/10.
- Mature auth: Better Auth with 2FA, email verification, OTP, secure cookies.
- Proper webhook signature verification + idempotency across three payment providers.
- AES-256-GCM PII/credential encryption primitives + HMAC blind index (coverage TBD in 0.2).
- Genuinely mobile-first customer ordering flows (dine-in QR + online takeaway/delivery) — investor-ready today.
- Real multi-vertical differentiation via the business-adapter (restaurant → salon/gym/clinic) from one codebase.
- Production plumbing: 37 migrations, Terminus health checks, sanitizing global exception filter, env-var startup validation.
