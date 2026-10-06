# Investor-Readiness Status — RestaurantPro

**As of:** 2026-07-13
**Scope:** Engineering diligence-blockers across money-path correctness, multi-tenant
isolation, data compliance (GDPR/DPDPA), security hardening, and test coverage.

This summarizes the work completed against [the roadmap](./INVESTOR-READINESS-ROADMAP.md).
It is written for a technical diligence reviewer: every claim maps to a merged PR and,
where relevant, a test. Caveats and remaining work are stated plainly at the end.

---

## Executive summary

The platform went from **"good primitives, unproven guarantees"** to **diligence-defensible
on the areas an investor's engineer/lawyer probes first.** The three deal-killers from the
audit — untested money paths, convention-only tenant isolation, and absent GDPR
infrastructure — are each now **implemented and backed by tests**.

- **Backend test suite: ~80 → 165 passing**, grown alongside every fix (not after).
- **12 backend PRs + 1 frontend PR** merged/open this cycle, each verified (tsc + tests +
  format) before merge; **0 regressions** introduced.
- The **only** standing test failure is a pre-existing `app.controller.spec.ts` ESM-parse
  issue, unrelated to any change here.

---

## What shipped, by pillar

### 1. Money-path correctness — *the revenue story* ✅ fixed **and** tested
The payment/order/inventory services had **zero** tests. All four revenue-critical bugs are
now fixed with regression coverage.

| Bug | Fix | Tests |
|---|---|---|
| Payment double-charge (idempotency) | DB unique key + P2002→409 | #11 |
| Inventory deduction atomicity | joins the order tx, oversell-allows | #11 |
| Refund race / over-refund | `FOR UPDATE` row lock | #12 |
| Client-side price manipulation | server-side re-validation | #13 |
| Webhook redelivery double-apply | `WebhookEvent` dedup (Dodo/Stripe/Razorpay) | #14 |

### 2. Multi-tenant isolation — *the scariest architectural risk* ✅ structural + tested
Isolation was convention-only (every query remembering `restaurantId`). Now a
defense-in-depth guard rail (**PR #15**): `AsyncLocalStorage` tenant context + a Prisma
client extension that scopes/asserts `restaurantId` on all 17 tenant models, with a
`runCrossTenant` escape hatch for admin/auth/webhooks. **32 tests** prove cross-tenant
access is blocked (Phase 4.2). Ships in **shadow mode** (logs only) by default; flip
`TENANT_ISOLATION_ENFORCE=true` after a staging soak.

### 3. Data compliance (GDPR / DPDPA) — *the legal gate* ✅ backend complete
Was self-rated 4.5/10 with "policies exist, enforcement absent." Now, for **both** the
staff `User` and end-customer identity systems:

- **Right to erasure** (Art. 17): anonymization + 30-day grace, enforced by retention cron.
  Staff pre-existing; **end-customer added (#16)**.
- **Data portability** (Art. 20): JSON self-export. Staff pre-existing; **end-customer (#16)**.
- **Retention** (Art. 5(1)(e)): daily purge of expired tokens/sessions/webhooks + erasure
  enforcement. End-customer sweep added (#16).
- **Consent** (Art. 7): append-only records with policy **version**, **effective-state**,
  and **withdrawal** (#19). Cookie banner live on the frontend.
- **Field-level PII encryption** (AES-256-GCM): the util existed but Customer encryption was
  write-mostly and **broken** — reads returned ciphertext, `update()` silently downgraded to
  plaintext, dedup keyed off random-IV ciphertext. Fixed end-to-end (#17), closed the
  self-signup/online-order plaintext bypasses (#18), extended to reservations (#20), and made
  dedup race-proof with a unique blind-index constraint (#22). Audit logs no longer copy raw PII.

### 4. Security hardening ✅ (#10)
Global `ValidationPipe` whitelist (mass-assignment), timing-safe signature comparison,
and removal of silent security fallbacks (fail-loud in prod on missing keys).

### 5. Dependencies & frontend
- **Backend deps** refreshed (NestJS 11.1.28, better-auth 1.6.x, MCP SDK) — #21, verified.
- **Frontend** (PR #7): shadcn-svelte UI library upgrade (~300 components) + mobile polish
  (44px coarse-pointer touch targets, progressive table column hiding, back-nav). The few
  consumers the upgrade left on the old API were migrated so it introduces no new type errors.

---

## Verification posture (what "done" means here)

- **Unit-tested:** every money-path fix, the tenant-isolation decision logic, all GDPR
  services, and the encryption round-trips. 165 passing.
- **Build-verified:** `tsc --noEmit` + Prettier clean on every PR.
- **Cannot be fully verified in this environment (stated honestly):**
  - Full app boot / integration tests — the sandbox can't reach the cloud Redis (ENOTFOUND).
  - DB migrations were authored + `prisma validate`'d but **not applied** (no DB access; the
    dev DB also has pre-existing drift). Each risky migration ships with a pre-apply check.

---

## Remaining before / around the raise

**Engineering (small):**
- Flip tenant isolation to **enforce** after a staging shadow-mode soak (audit the
  `runCrossTenant` opt-out sites first).
- Apply the pending migrations in staging (payment idempotency key; `phoneIndex` unique —
  run the documented dup-check first).
- Extend field encryption to `Order`/`Payment` `customerInfo` JSON (lower-traffic PII; larger
  read-path sweep — deferred, not blocking).
- Frontend: ~29 pre-existing `svelte-check` type errors (admin API shapes, charts,
  offline-store) — longstanding debt, unrelated to this cycle; worth a cleanup pass.

**Legal / paperwork (not engineering):**
- Sign DPAs with subprocessors (Razorpay, Dodo, Resend, Cloudinary, DB/Redis hosts).
- Complete PCI-DSS SAQ-A; publish Cookie Policy + DPA pages.

**Deferred by design (documented in the roadmap):**
- Audit-log hash chain (SOC 2), encryption key rotation runbook, cold-storage archival.

---

*Traceability: every ✅ above maps to a merged PR in `ocopus-labs/backend` (#10–#22) or
`ocopus-labs/frontend` (#7). See the roadmap for per-task detail and rationale.*
