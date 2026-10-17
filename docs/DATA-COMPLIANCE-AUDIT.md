# Data Compliance Audit: RestaurantPro

**Date:** 2026-04-07
**Overall Compliance Rating:** 4.5 / 10 — Legal pages exist, but enforcement infrastructure is largely absent.

> **Re-audit 2026-10-17.** The current plan, with file:line evidence and the
> DPDP/GDPR deadlines, is the compliance re-audit (`tmp-inv/compliance-plan.md`,
> PR-1 to PR-6). The status of what PR-1 and PR-6 fixed is below; the rest of
> this document is the April baseline, with items marked where they are done.

## Compliance PR-1 "Stop the leaks" (2026-10-17)

| Item | Status | Where |
|---|---|---|
| Prisma query parameters in logs | Done in perf PR #208 (`PRISMA_LOG_QUERIES` opt-in) | `src/lib/db`, `prisma.service.ts` |
| Staff erasure rolled back for anyone with an audit row (`audit_logs.user_id = 'REDACTED-…'` broke its FK to `users`, Postgres 23503; the cron only logged it). **Reproduced on `pos_test`.** | Fixed: the `users` row stays as an anonymised tombstone and audit rows keep pointing at it (no audit row is rewritten; DPDP Rule 8(3) one-year logs kept, nothing identifying left). `test/staff-erasure.e2e-spec.ts` runs the cron on a real database | `auth/anonymization.service.ts` |
| Erasure left 2FA secret, API keys, assistant transcripts, push addresses, consent IP/UA, personal devices, staff names on orders, Cloudinary avatar, Dodo customer id | Fixed: 2FA rows deleted; API keys revoked, last IP cleared; assistant conversations deleted (tool-call audit facts kept without payload); web push, FCM/APNs and legacy device tokens deleted; consent records keep the fact, lose IP/UA; personal devices revoked with a wipe request and renamed (owner link kept: `devices_owner_check`); `orders.staff_name`, purchase-receipt and open-table copies become "Deleted User"; the avatar asset is destroyed on Cloudinary after commit (retried daily, flagged until done); `dodo_customer_id`, preferences, verification tokens (incl. email OTPs) cleared; every business and franchise membership marked removed and manager PINs deleted (an erased manager's PIN can't approve); the legacy push log loses the device token. Kept as employment records: shifts, leave and clock entries (pointing at the tombstone). Erasure re-checks ownership inside its transaction and never touches a live business's guests | same |
| Billing identity | Kept on purpose: subscription billing identity and platform invoices are the business's, kept 8 years (CGST s.36); an owner can't be erased while owning a business | same |
| Erasure failures only logged | Fixed: `users.deletion_failed_at` / `deletion_failure` (a code, e.g. `DB_P2003`, `AVATAR_DELETE_FAILED`, `ACCOUNT_OWNS_BUSINESSES`), a `user.erasure_failed` platform audit row, an error summary per sweep; shown in the admin user detail | `auth/data-retention.service.ts`, admin user detail |
| Deletion request not audited, no confirmation | Fixed: `user.deletion_requested` / `user.deletion_cancelled` / `user.anonymized` platform audit rows (no PII); a confirmation email with the date and a link to cancel | `auth/anonymization.service.ts` |
| Guest names in tenant audit rows (QR and online order create wrote `customerName`) | Fixed: every tenant audit write is redacted by a Prisma extension (exact-key deny list, `TENANT_AUDIT_PII_KEYS`); QR/online creates store `customerId`; the order audit trail no longer copies the guest name or delivery address; migration `20261125100000_compliance_stop_leaks` scrubbed existing rows (dev DB: 17 audit rows, 16 order trails) | `lib/common/utils/audit-redaction.util.ts`, `lib/tenant/audit-redaction-extension.ts` |
| Assistant sends contact data to US free-tier providers | Mitigated: a PII firewall replaces phones, emails, addresses and tax ids with placeholders before any prompt leaves (resolved back on our side, so tools still get real values); Cloudflare gateway logging off per request (`cf-aig-collect-log: false`); OpenRouter routed only to `data_collection: deny` + `zdr` endpoints; server kill switch `AI_TENANT_ENABLE` + `AI_PROVIDERS_DISCLOSED` (off by default); production boot warns on free-tier models. **Ops still needed:** Groq Zero Data Retention (org Data Controls), Cloudflare gateway log setting, OpenRouter account privacy settings, paid tiers with no-training terms, DPAs | `lib/ai/pii-firewall.ts`, `lib/ai/ai-tenant-gate.ts`, `modules/ai/provider-registry.ts` |
| Privacy page provider list | Draft text names Cloudflare AI Gateway, Groq, Cerebras, OpenRouter (status stays `draft`; needs legal review before the kill switch is opened) | `apps/marketing/src/content/legal/privacy.md` |

## Compliance PR-6 "Breach log, runbook and audit-log integrity" (2026-10-17)

| Item | Status | Where |
|---|---|---|
| No breach procedure (CERT-In 6 h already applies) | Done: runbook with severity triage, the clocks (CERT-In 6 h from detection; restaurants without undue delay, target 24 h; DPDP Board without delay + 72 h report and users without delay, from 13 May 2027; GDPR Art. 33(2)), roles, evidence preservation, containment, and templates for the CERT-In report (Incident Reporting Form fields), Board Rule 7(2)(a)/(b), the owners' notice and the user notice with the Rule 7(1)(a)-(e) fields. Sources cited | `docs/compliance/incident-runbook.md` |
| No incident log | Done: `security_incidents` register with detected/aware/contained, CERT-In reported + reference, Board intimated/report, owners and users notified, scope (business ids, counts, data categories, never names), closure notes (required to close), drills. Deadline countdowns computed by `incidentClocks` (`@ocopus/domain`) on the API and shown on Admin › Incidents (super admin, 2FA; every change a platform audit row) | `modules/security-incident`, `apps/web/.../admin/incidents` |
| No tenant-notification tooling | Done: "Notify owners" emails every owner of every affected business the processor notice (preview first, fresh 2FA code to send, mail service so `MAIL_DELIVERY=off` suppresses); one `security_incident_notices` row per owner with a user id and outcome, no address; retries skip owners already told; drills never send | same |
| Audit log not tamper-evident | Done: per-business SHA-256 hash chain on `audit_logs` (and one on `platform_audit_logs`), sealed by SQL `audit_chain_seal()` every minute off the insert path; `audit_chain_verify()` names the first broken row (Admin › business › Audit and Admin › Audit log, "Verify integrity"); hourly PII-free chain-head anchors in the app log. Backfill sealed dev 573 audit + 266 platform rows, pos_test 30,347 + 43 | `modules/audit-integrity`, `docs/compliance/audit-log-integrity.md` |
| Audit rows editable and cascade-deleted | Done: `audit_logs_guard` trigger refuses UPDATE (except sealing once), DELETE inside one year (Rule 8(3)) and TRUNCATE; `restaurant_id` FK `ON DELETE RESTRICT` (was CASCADE). MCP/assistant intents now append an outcome row instead of editing the intent. Erasure (PR-1 tombstone) never updates audit rows; `staff-erasure.e2e-spec` passes with the guard on | migration `20261126100000_breach_readiness` |
| App DB role can rewrite the audit log | Script ready, **not applied** (no staging/prod yet): `luna_app` INSERT/SELECT only on the audit tables, seals via SECURITY DEFINER functions; `luna_retention` DELETE past the term | `docs/compliance/sql/audit-roles.sql` |
| CERT-In NTP, 180-day logs, Point of Contact | Documented (ops/user to complete): NIC/NPL NTP sources, the log retention table (180 d hot, ≥1 y total, financial logs in India), the Annexure II PoC record to fill and send to info@cert-in.org.in | `docs/compliance/cert-in-hygiene.md` |
| Tabletop drill | Done and repeatable: `test/incident-drill.e2e-spec.ts` (pos_test) walks a fake breach end to end; recorded in runbook §8 | same |

Migration `20261126100000_breach_readiness` is on dev and pos_test only, **not staging/prod**.

Not in PR-1/PR-6 (later PRs of the plan): plaintext guest copies in orders/payments/deliveries and key rotation (PR-2), retention engine and tenant offboarding (PR-3), DSR export completeness and the request ledger (PR-4), notices and trust pages (PR-5).

---

## Table of Contents

- [Executive Summary](#executive-summary)
- [Scope](#scope)
- [Compliance Scorecard](#compliance-scorecard)
- [What Exists Today](#what-exists-today)
- [Critical Gaps](#critical-gaps)
  - [1. GDPR: Right to Erasure](#1-gdpr-right-to-erasure--not-implemented)
  - [2. GDPR: Data Portability](#2-gdpr-data-portability--minimal)
  - [3. PII in Plaintext](#3-pii-stored-in-plaintext--no-field-level-encryption)
  - [4. No Data Retention Policy](#4-no-data-retention--ttl-policy--accumulates-forever)
  - [5. No Consent Management](#5-no-consent-management)
  - [6. PII Leaks Into Logs](#6-pii-leaks-into-audit-logs)
  - [7. Audit Log Integrity](#7-audit-log-integrity--not-tamper-proof)
  - [8. PCI-DSS Documentation](#8-pci-dss-documentation-gap)
  - [9. No Key Management](#9-no-encryption-key-management)
- [PII Inventory](#pii-inventory)
- [Data Flow Map](#data-flow-map)
- [Third-Party Subprocessors](#third-party-subprocessors)
- [Recommendations](#recommendations)
- [Implementation Roadmap](#implementation-roadmap)

---

## Executive Summary

RestaurantPro is a multi-tenant SaaS POS platform that handles sensitive PII (names, phones, emails, tax IDs, addresses), processes payments via Razorpay and Dodo, and operates across multiple jurisdictions. The platform targets restaurants, salons, gyms, clinics, and other business types — some of which (clinics) carry additional regulatory obligations.

**The core problem:** The platform has good security primitives (auth, RBAC, input sanitization, rate limiting) but lacks the compliance infrastructure required for lawful data processing. Privacy policy promises (erasure, portability, retention limits) have no backing implementation.

**Risk exposure:**
- GDPR fines: up to 4% of annual turnover or €20M
- DPDPA (India) fines: up to ₹250 crore (~$30M)
- PCI-DSS non-compliance: fines of $5K–$100K/month from payment processors
- Data breach liability: no field-level encryption means a DB breach exposes all PII in plaintext

---

## Scope

This audit covers:

| Layer | Components Reviewed |
|-------|-------------------|
| **Backend** | NestJS modules, Prisma schema, auth config, guards, services, queues |
| **Frontend** | SvelteKit routes, API client, auth client, legal pages, PWA config |
| **Infrastructure** | Docker config, environment variables, deployment patterns |
| **Third parties** | Razorpay, Dodo Payments, Resend, Cloudinary, Better Auth, Socket.io |

**Regulations in scope:** GDPR (EU), CCPA (California), DPDPA (India), PCI-DSS, SOC 2, HIPAA (conditional)

---

## Compliance Scorecard

| Regulation | Readiness | Grade | Key Gap |
|------------|-----------|-------|---------|
| **GDPR** (EU) | Privacy policy exists, no enforcement | **3/10** | No erasure, portability, or consent implementation |
| **PCI-DSS** | Tokenization correct, no documentation | **6/10** | No SAQ, gateway responses not sanitized |
| **CCPA** (California) | Similar to GDPR gaps | **3/10** | No "Do Not Sell" mechanism, no deletion endpoint |
| **DPDPA** (India) | Razorpay targets Indian market | **2/10** | No data localization, no consent, no Data Protection Officer |
| **SOC 2** | Audit logging exists | **4/10** | Logs not tamper-proof, no formal access control docs |
| **HIPAA** | Clinic is a listed business type | **1/10** | No BAA, no PHI encryption, no access logging |

---

## What Exists Today

These are the compliance controls already in place — they form a foundation to build on.

### Authentication & Session Security

| Control | Implementation | Status |
|---------|---------------|--------|
| Password policy | Min 8 chars, max 128 | Good |
| Session expiry | 7-day expiry, daily refresh cycle | Good |
| Secure cookies | `SameSite=lax`, `Secure` flag in production | Good |
| 2FA | TOTP + 10 backup codes | Good |
| Email verification | OTP-based, 6-digit, 5-minute expiry | Good |
| OAuth | Google with `select_account` prompt | Good |
| Impersonation | Admin-only, 1-hour session limit | Good |

### Input Validation & Sanitization

| Control | Implementation | Status |
|---------|---------------|--------|
| HTML sanitization | Global `SanitizationInterceptor` on all requests | Good |
| DTO validation | `ValidationPipe` with class-validator decorators | Good |
| Pagination limits | `clampPagination()` caps at 100 results, default 20 | Good |
| Rate limiting | 3-tier: 15/1s, 100/10s, 300/60s | Good |

### Payment Security

| Control | Implementation | Status |
|---------|---------------|--------|
| Card tokenization | Razorpay/Dodo handle card data, only transaction IDs stored | Good |
| Webhook verification | HMAC-SHA256 signature validation | Good |
| Webhook idempotency | `WebhookEvent` table deduplicates by key | Good |
| API key storage | SHA256 hashed, non-reversible | Good |

### Audit & Access Control

| Control | Implementation | Status |
|---------|---------------|--------|
| Audit logging | `AuditLog` model: action, resource, userId, IP, user agent | Partial |
| RBAC | 7-role hierarchy, 90+ granular permissions | Good |
| Multi-tenant isolation | Triple-guard chain (Auth → Roles → BusinessAccess) | Good |
| Error sanitization | `AllExceptionsFilter` strips stack traces from responses | Good |

### Daily summary recipients (2026-10, restroiq-gaps-brief §1)

| Control | Implementation | Status |
|---------|---------------|--------|
| Staff/owner phone and email at rest | `notification_recipients.address_enc` (`encryptField`) + keyed HMAC `address_hash` (BLIND_INDEX_KEY, own prefix; rotating the key orphans the hashes) | Good |
| Opt-in record | WhatsApp: 6-digit code (keyed hash only), `opt_in_at` + `notice_version` at verify; email: the member's account email, Stop in Account › Notifications (an admin can't override it) | Good (wording: CA/legal, D-WA-9) |
| Opt-out | WhatsApp STOP/UNSUBSCRIBE webhook (every business), Account › Notifications Stop | Good |
| Erasure / export | `anonymizeUser` deletes the user's recipients (deliveries cascade); the data export lists them with the opt-in record and delivery history | Good |
| Customer data | None in the summary (aggregates, item and stock names, the drawer closer's first name) | Good |
| Retention | Rows of a member who left stay until removed; `webhook_events` keeps keyed sender hashes | Gap: no sweep yet |

### Offline sync (2026-10, OFF-03a, offline-write-brief §3.6)

| Control | Implementation | Status |
|---------|---------------|--------|
| Customer data | None: offline commands can't carry a customer, coupon, points or delivery address (refused `OFFLINE_COMMAND_UNSUPPORTED`); `sync_commands.result` holds refs, totals and flags only; no payload is stored | Good |
| Staff identifiers | `sync_commands.actor_user_id` (operational, pseudonymous); after erasure it names the anonymised tombstone user (compliance PR-1; no longer rewritten); the `sync.command_applied` audit row carries the verified approver id like other audit details | Good |
| Free text | `audit.event` reason ≤ 60 chars with phone/email-looking runs replaced (`scrubFreeText`); void/discount/status reasons follow the online routes (audit details are not redacted at a customer's erasure) | Acceptable |
| Retention | `sync_commands` and `sync_command_failures` deleted after 30 days (`SyncRetentionService`); `device_sync_state` lives with the device | Good |
| Export | The staff data export covers the matching `sync.command_applied` audit rows; `sync_commands` itself is not exported (same facts) | Acceptable |

### Legal Pages

| Page | Route | Last Updated |
|------|-------|-------------|
| Privacy Policy | `/privacy` | February 2026 |
| Terms of Service | `/terms` | February 2026 |
| Cookie Policy | Not present | — |
| DPA (Data Processing Agreement) | Not present | — |

---

## Critical Gaps

### 1. GDPR: Right to Erasure — NOT IMPLEMENTED

**Severity:** HIGH
**GDPR Article:** 17 — Right to erasure ("right to be forgotten")
**Risk:** Regulatory fine + inability to honor data subject requests

The privacy policy states users can request deletion "at any time." No implementation exists.

**Current state:**
- No `DELETE /users/me` endpoint
- Customer deletion blocked if associated orders exist (hard foreign key)
- User deletion cascades to sessions/tokens but does not anonymize historical data
- No background job for deferred deletion
- No anonymization function

**What's needed:**

```typescript
// User self-service deletion endpoint
@Delete('me')
async deleteMyAccount(@Session() session: UserSession) {
  await this.userService.requestDeletion(session.user.id);
  // Returns 202 Accepted — deletion processed asynchronously
}
```

```typescript
// Anonymization service
@Injectable()
export class AnonymizationService {
  async anonymizeUser(userId: string) {
    await this.prisma.$transaction(async (tx) => {
      // Anonymize user record
      await tx.user.update({
        where: { id: userId },
        data: {
          name: 'Deleted User',
          email: `deleted-${hash(userId)}@redacted.local`,
          image: null,
          emailVerified: false,
          twoFactorEnabled: false,
        },
      });

      // Anonymize customer records across all businesses
      await tx.customer.updateMany({
        where: { /* linked to user */ },
        data: {
          name: 'REDACTED',
          phone: `REDACTED-${hash(phone)}`,
          email: null,
          taxId: null,
          address: Prisma.JsonNull,
          notes: null,
        },
      });

      // Delete sessions, tokens, OAuth accounts
      await tx.session.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });

      // Mark audit logs (preserve for compliance, redact PII)
      await tx.auditLog.updateMany({
        where: { userId },
        data: { userId: 'REDACTED' },
      });
    });
  }
}
```

**Acceptance criteria:**
- [x] User can request account deletion via API
- [x] PII is anonymized, not hard-deleted (preserves relational integrity)
- [x] Historical orders/payments retain structure but no PII (staff names: compliance PR-1; guest copies in orders/payments: PR-2)
- [x] Deletion request logged in audit trail (platform audit, compliance PR-1)
- [x] Confirmation email sent before processing (compliance PR-1)
- [x] 30-day grace period before irreversible anonymization

---

### 2. GDPR: Data Portability — MINIMAL

**Severity:** HIGH
**GDPR Article:** 20 — Right to data portability
**Risk:** Regulatory fine + breach of Terms of Service promises

**Current state:**
- Only admin-level customer CSV export exists (`GET /business/:id/customers/export`)
- No user-initiated export
- No comprehensive data package (orders, payments, loyalty, preferences)
- Terms promise "export in a portable format within 30 days" — no implementation

**What's needed:**

```typescript
// User data export endpoint
@Post('me/export')
async requestDataExport(@Session() session: UserSession) {
  // Queue background job — large exports can take minutes
  await this.exportQueue.add('user-data-export', {
    userId: session.user.id,
    requestedAt: new Date(),
  });
  return { message: 'Export requested. You will receive an email with download link.' };
}
```

**Export package must include:**

| Data Category | Format | Contents |
|--------------|--------|----------|
| Profile | JSON | Name, email, preferences, created date |
| Business memberships | JSON | Roles, permissions, join dates |
| Orders | JSON + CSV | All orders placed or managed, with items |
| Payments | JSON + CSV | Payment records, refunds |
| Customers | JSON + CSV | Customer records created by user |
| Loyalty | JSON | Points earned, redeemed, balance |
| Audit trail | JSON | Actions performed by user |

**Acceptance criteria:**
- [ ] User can request export via API
- [ ] Export delivered as ZIP (JSON + CSV per category)
- [ ] Download link emailed within 72 hours
- [ ] Link expires after 7 days
- [ ] Export logged in audit trail

---

### 3. PII Stored in Plaintext — NO FIELD-LEVEL ENCRYPTION

**Severity:** HIGH
**Risk:** Database breach exposes all PII in readable form

**Affected fields:**

| Model | Field | Sensitivity | Needs Encryption |
|-------|-------|-------------|-----------------|
| Customer | `phone` | High | Yes (with blind index for search) |
| Customer | `email` | High | Yes (with blind index for search) |
| Customer | `taxId` | Critical | Yes (no search needed) |
| Customer | `address` (JSON) | High | Yes |
| Reservation | `customerPhone` | High | Yes |
| Reservation | `customerEmail` | High | Yes |
| Order | `customerInfo` (JSON) | High | Yes |
| Payment | `customerInfo` (JSON) | High | Yes |
| Payment | `billingAddress` (JSON) | High | Yes |
| User | `email` | High | Consider (with blind index) |

**Recommended approach:**

```typescript
// Field-level encryption using AES-256-GCM
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY = Buffer.from(process.env.FIELD_ENCRYPTION_KEY, 'hex'); // 32 bytes

export function encryptField(plaintext: string): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv(ALGORITHM, KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // Format: iv:tag:ciphertext (all base64)
  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptField(encrypted: string): string {
  const [ivB64, tagB64, dataB64] = encrypted.split(':');
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = createDecipheriv(ALGORITHM, KEY, iv);
  decipher.setAuthTag(tag);
  return decipher.update(data) + decipher.final('utf8');
}

// Blind index for searchable encrypted fields
export function blindIndex(value: string): string {
  return createHmac('sha256', process.env.BLIND_INDEX_KEY)
    .update(value.toLowerCase().trim())
    .digest('hex');
}
```

**Prisma integration using `$extends`:**

```typescript
const prisma = new PrismaClient().$extends({
  query: {
    customer: {
      async create({ args, query }) {
        if (args.data.taxId) args.data.taxId = encryptField(args.data.taxId);
        if (args.data.address) args.data.address = encryptField(JSON.stringify(args.data.address));
        // Add blind index for searchable fields
        if (args.data.phone) args.data.phoneIndex = blindIndex(args.data.phone);
        if (args.data.phone) args.data.phone = encryptField(args.data.phone);
        return query(args);
      },
      async findMany({ args, query }) {
        const results = await query(args);
        return results.map(decryptCustomerFields);
      },
    },
  },
});
```

**Environment variables needed:**

```env
FIELD_ENCRYPTION_KEY=<64-char hex string>   # 256-bit AES key
BLIND_INDEX_KEY=<64-char hex string>        # Separate HMAC key for search indexes
ENCRYPTION_KEY_VERSION=1                     # For key rotation
```

**Acceptance criteria:**
- [ ] `taxId`, `address`, `customerInfo`, `billingAddress` encrypted at rest
- [ ] `phone` and `email` encrypted with blind index for search
- [ ] Decryption transparent to service layer (Prisma extension handles it)
- [ ] Key rotation procedure documented and tested
- [ ] Migration script to encrypt existing plaintext data

---

### 4. No Data Retention / TTL Policy — ACCUMULATES FOREVER

**Severity:** HIGH
**GDPR Article:** 5(1)(e) — Storage limitation principle
**Risk:** Regulatory fine + unbounded storage costs + increased breach surface

**Current state — no data is ever deleted:**

| Data Type | Current Retention | Recommended Retention | Justification |
|-----------|-------------------|----------------------|---------------|
| Audit logs | Forever (cascade on business delete) | 2 years active, then archive | SOC 2 / compliance audits |
| Sessions | 7 days (Better Auth handles) | Already compliant | — |
| Verification tokens | Has `expiresAt`, no cleanup | Purge expired daily | Reduce DB bloat |
| Orders | Forever | 2 years active, then archive | Tax/legal requirements |
| Payments | Forever | 7 years active, then archive | Tax/legal requirements |
| Customer records | Forever | Until erasure request | GDPR storage limitation |
| Webhook events | Forever | 90 days, then purge | Debugging only |
| Refunds | Forever | 7 years (follows payments) | Tax/legal |
| Stock transactions | Forever | 2 years, then archive | Operational history |

**Implementation:**

```prisma
// New model for tracking retention
model DataRetentionJob {
  id          String   @id @default(cuid())
  tableName   String
  condition   String   // JSON: { "createdAt": { "lt": "2024-04-07" } }
  action      String   // "delete" | "archive" | "anonymize"
  status      String   @default("pending")
  recordCount Int?
  executedAt  DateTime?
  createdAt   DateTime @default(now())
}
```

```typescript
// Scheduled retention service
@Injectable()
export class DataRetentionService {
  @Cron('0 3 * * *') // Daily at 3 AM UTC
  async executeRetentionPolicies() {
    const now = new Date();

    // 1. Purge expired verification tokens
    const tokenResult = await this.prisma.verification.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    this.logger.log(`Purged ${tokenResult.count} expired verification tokens`);

    // 2. Purge webhook events older than 90 days
    const webhookCutoff = subDays(now, 90);
    const webhookResult = await this.prisma.webhookEvent.deleteMany({
      where: { createdAt: { lt: webhookCutoff } },
    });
    this.logger.log(`Purged ${webhookResult.count} webhook events`);

    // 3. Archive audit logs older than 2 years
    const auditCutoff = subYears(now, 2);
    await this.archiveAndPurge('auditLog', { createdAt: { lt: auditCutoff } });

    // 4. Archive orders older than 2 years (anonymize customer PII first)
    const orderCutoff = subYears(now, 2);
    await this.archiveOrders({ createdAt: { lt: orderCutoff } });

    // 5. Log retention job execution
    await this.prisma.dataRetentionJob.create({
      data: {
        tableName: 'ALL',
        condition: JSON.stringify({ executedAt: now.toISOString() }),
        action: 'retention-sweep',
        status: 'completed',
        executedAt: now,
      },
    });
  }

  private async archiveAndPurge(table: string, where: any) {
    // Export to cold storage (S3/GCS) before deletion
    const records = await this.prisma[table].findMany({ where });
    if (records.length === 0) return;

    await this.coldStorage.upload(`${table}/${new Date().toISOString()}.json.gz`, records);
    await this.prisma[table].deleteMany({ where });
    this.logger.log(`Archived ${records.length} ${table} records to cold storage`);
  }
}
```

**Acceptance criteria:**
- [ ] Cron job runs daily to enforce retention policies
- [ ] Expired tokens purged automatically
- [ ] Webhook events purged after 90 days
- [ ] Audit logs archived to cold storage after 2 years
- [ ] Orders/payments archived after statutory retention period
- [ ] All purge/archive operations logged
- [ ] Cold storage encrypted at rest

---

### 5. No Consent Management

**Severity:** MEDIUM
**GDPR Article:** 7 — Conditions for consent
**ePrivacy Directive:** Cookie consent requirement
**Risk:** Regulatory fine in EU/UK jurisdictions

**Current state:**
- No cookie consent banner
- No consent tracking in database
- No ability for users to withdraw consent
- Privacy policy mentions "only essential cookies" but no mechanism to verify

**What's needed:**

```prisma
model ConsentRecord {
  id          String   @id @default(cuid())
  userId      String?
  sessionId   String?  // For anonymous visitors
  consentType String   // "essential" | "analytics" | "marketing" | "data_processing"
  granted     Boolean
  ipAddress   String
  userAgent   String
  version     String   // Privacy policy version at time of consent
  createdAt   DateTime @default(now())
  revokedAt   DateTime?

  user        User?    @relation(fields: [userId], references: [id])

  @@index([userId])
  @@index([sessionId])
}
```

**Frontend cookie banner:**

```svelte
<!-- CookieConsent.svelte -->
<script lang="ts">
  let showBanner = $state(!localStorage.getItem('cookie-consent'));

  function acceptAll() {
    saveConsent({ essential: true, analytics: true, marketing: true });
    showBanner = false;
  }

  function acceptEssential() {
    saveConsent({ essential: true, analytics: false, marketing: false });
    showBanner = false;
  }

  async function saveConsent(preferences: Record<string, boolean>) {
    localStorage.setItem('cookie-consent', JSON.stringify(preferences));
    await fetch('/api/consent', {
      method: 'POST',
      body: JSON.stringify(preferences),
    });
  }
</script>

{#if showBanner}
  <div class="fixed bottom-0 inset-x-0 bg-card border-t p-4 z-50">
    <p>We use essential cookies to make this site work. With your consent, we may also use non-essential cookies for analytics.</p>
    <div class="flex gap-2 mt-2">
      <button onclick={acceptEssential}>Essential Only</button>
      <button onclick={acceptAll}>Accept All</button>
      <a href="/privacy">Learn More</a>
    </div>
  </div>
{/if}
```

**Acceptance criteria:**
- [ ] Cookie consent banner shown on first visit
- [ ] User can accept all or essential-only
- [ ] Consent recorded in database with timestamp, IP, policy version
- [ ] Consent revocable from user settings
- [ ] Non-essential scripts blocked until consent granted
- [ ] Consent state persisted across sessions

---

### 6. PII Leaks Into Audit Logs

**Severity:** MEDIUM
**Risk:** Audit logs become a secondary PII store — increases breach surface

**Current state:**

```typescript
// Example from customer.service.ts — PII stored in audit details
await this.auditLogService.create(
  restaurantId, userId, 'CREATE_CUSTOMER', 'customer', customer.id,
  { name: dto.name, phone: dto.phone },  // ← Raw PII
  req,
);
```

**The problem:** If audit logs are exported, backed up, or accessed by support staff, they contain the same PII as the primary tables — doubling the breach surface with no encryption.

**Fix — log metadata, not values:**

```typescript
// Before (PII in logs)
{ name: 'John Doe', phone: '+1234567890' }

// After (no PII in logs)
{ fieldsSet: ['name', 'phone', 'email'], recordId: 'cust_abc123' }

// For updates, log field names + change indicator
{ fieldsChanged: ['phone', 'address'], previouslyNull: ['taxId'] }
```

**If forensic values are required**, encrypt the details field:

```typescript
await this.auditLogService.create(
  restaurantId, userId, 'CREATE_CUSTOMER', 'customer', customer.id,
  encryptField(JSON.stringify({ name: dto.name, phone: dto.phone })),
  req,
);
```

**Acceptance criteria:**
- [x] Audit log `details` field never contains raw PII (compliance PR-1: contact keys redacted on every tenant write by a Prisma extension; free text is still the caller's job, e.g. `scrubFreeText`)
- [x] Existing audit logs with PII are migrated (encrypt or redact) (migration `20261125100000_compliance_stop_leaks`)
- [x] Audit service validates no PII patterns in details before writing (exact-key deny list, not value patterns)

---

### 7. Audit Log Integrity — NOT TAMPER-PROOF

> **Done in compliance PR-6 (2026-10-17):** hash chain, append-only guard, RESTRICT FK, verify in admin. See `docs/compliance/audit-log-integrity.md`.

**Severity:** MEDIUM
**SOC 2 Criteria:** CC7.2 — System monitoring
**Risk:** Audit trail can be silently modified or destroyed

**Current issues:**
1. Audit logs cascade-delete when a business is deleted
2. No hash chain — rows can be modified directly in the database
3. No export mechanism for compliance auditors
4. No immutability enforcement at the database level

**What's needed:**

```prisma
model AuditLog {
  // ... existing fields ...

  // Add hash chain for tamper detection
  previousHash  String?   // SHA-256 of previous entry
  entryHash     String    // SHA-256 of this entry's content

  // Remove cascade delete — archive instead
  restaurant    Restaurant @relation(fields: [restaurantId], references: [id])
  // was: onDelete: Cascade → change to: onDelete: SetNull
  restaurantId  String?   // Nullable — preserved after business deletion
}
```

```typescript
// Hash chain implementation
async createAuditEntry(data: CreateAuditDto) {
  const lastEntry = await this.prisma.auditLog.findFirst({
    where: { restaurantId: data.restaurantId },
    orderBy: { createdAt: 'desc' },
    select: { entryHash: true },
  });

  const content = JSON.stringify({
    action: data.action,
    resource: data.resource,
    resourceId: data.resourceId,
    userId: data.userId,
    timestamp: new Date().toISOString(),
    details: data.details,
  });

  const entryHash = createHash('sha256')
    .update(content + (lastEntry?.entryHash || 'GENESIS'))
    .digest('hex');

  return this.prisma.auditLog.create({
    data: {
      ...data,
      previousHash: lastEntry?.entryHash || null,
      entryHash,
    },
  });
}

// Integrity verification
async verifyAuditChain(restaurantId: string): Promise<{ valid: boolean; brokenAt?: string }> {
  const entries = await this.prisma.auditLog.findMany({
    where: { restaurantId },
    orderBy: { createdAt: 'asc' },
  });

  for (let i = 0; i < entries.length; i++) {
    const expected = createHash('sha256')
      .update(JSON.stringify({ /* reconstruct content */ }) + (entries[i - 1]?.entryHash || 'GENESIS'))
      .digest('hex');

    if (entries[i].entryHash !== expected) {
      return { valid: false, brokenAt: entries[i].id };
    }
  }
  return { valid: true };
}
```

**Database-level protection:**

```sql
-- Revoke UPDATE and DELETE on audit_log for the application user
REVOKE UPDATE, DELETE ON audit_log FROM app_user;

-- Create a separate audit_admin role for maintenance
GRANT ALL ON audit_log TO audit_admin;
```

**Acceptance criteria:**
- [ ] Hash chain on all new audit entries
- [ ] Cascade delete removed — audit logs preserved after business deletion
- [ ] `verifyAuditChain()` endpoint for compliance auditors
- [ ] Database user has no UPDATE/DELETE on audit table
- [ ] Audit log export endpoint (JSON/CSV) for compliance

---

### 8. PCI-DSS Documentation Gap

**Severity:** MEDIUM
**Risk:** Payment processor can suspend service; fines of $5K–$100K/month

**Current state:**
- Payment tokenization via Razorpay/Dodo is correct (SAQ-A eligible)
- No formal PCI-DSS documentation
- `Payment.gatewayResponse` stores full gateway JSON — may contain card metadata
- No subprocessor documentation

**What's needed:**

**a) Sanitize gateway responses before storage:**

```typescript
// Before storing gateway response
function sanitizeGatewayResponse(response: any): any {
  const SENSITIVE_KEYS = [
    'card_number', 'card_pan', 'cvv', 'cvc',
    'card_expiry', 'expiry_month', 'expiry_year',
    'card_holder', 'cardholder_name',
  ];

  const sanitized = { ...response };
  for (const key of SENSITIVE_KEYS) {
    if (key in sanitized) {
      sanitized[key] = '[REDACTED]';
    }
  }
  // Keep only: transaction ID, status, amount, method, last 4 digits
  return sanitized;
}
```

**b) Complete PCI-DSS SAQ-A:** Since all card processing is outsourced to Razorpay/Dodo, the platform qualifies for SAQ-A (simplest level). Document:
- No card data enters your servers (confirmed — gateway handles it)
- No card data stored in your database (confirmed — only transaction IDs)
- TLS in transit (confirmed — HTTPS enforced in production)
- Access controls in place (confirmed — RBAC + audit logging)

**c) Document subprocessors:**

| Subprocessor | Data Handled | PCI Certification |
|-------------|-------------|-------------------|
| Razorpay | Card payments (India) | PCI-DSS Level 1 |
| Dodo Payments | Subscription billing | Document their compliance |
| Resend | Email addresses | N/A (not payment data) |
| Cloudinary | Images | N/A (not payment data) |
| Better Auth | Session tokens | N/A (not payment data) |

---

### 9. No Encryption Key Management

**Severity:** MEDIUM
**Risk:** Key compromise = all encrypted data exposed; no rotation = permanent exposure

**Current state:**
- `BETTER_AUTH_SECRET` — single env var, no rotation
- API keys hashed with SHA256 (good) but no visible salt
- No key versioning
- No separation between encryption keys and signing keys

**What's needed:**

```env
# Key management environment variables
BETTER_AUTH_SECRET=<current-secret>
BETTER_AUTH_SECRET_PREVIOUS=<old-secret>    # For rotation grace period

FIELD_ENCRYPTION_KEY=<current-key>
FIELD_ENCRYPTION_KEY_VERSION=2
FIELD_ENCRYPTION_KEY_V1=<old-key>           # Decrypt old data during migration

BLIND_INDEX_KEY=<hmac-key>
BLIND_INDEX_KEY_VERSION=1

WEBHOOK_SIGNING_KEY=<separate-from-encryption>
```

**Key rotation procedure:**

```typescript
// Support multiple key versions for decryption
function decryptField(encrypted: string): string {
  const [version, ivB64, tagB64, dataB64] = encrypted.split(':');

  const key = getKeyForVersion(parseInt(version));
  // ... decrypt with version-specific key
}

// Re-encryption migration job
@Cron('0 4 * * 0') // Weekly at 4 AM Sunday
async rotateEncryptionKeys() {
  const currentVersion = parseInt(process.env.ENCRYPTION_KEY_VERSION);
  const records = await this.prisma.customer.findMany({
    where: { encryptionKeyVersion: { lt: currentVersion } },
    take: 1000, // Batch to avoid memory issues
  });

  for (const record of records) {
    const decrypted = decryptField(record.taxId); // Uses old key
    const reEncrypted = encryptField(decrypted);   // Uses new key
    await this.prisma.customer.update({
      where: { id: record.id },
      data: { taxId: reEncrypted, encryptionKeyVersion: currentVersion },
    });
  }
}
```

**Acceptance criteria:**
- [ ] Separate keys for encryption, signing, and blind indexing
- [ ] Key versioning supports decryption with old keys
- [ ] Automated re-encryption migration for key rotation
- [ ] Key rotation documented as a runbook
- [ ] Keys stored in secrets manager (not just env vars) for production

---

## PII Inventory

Complete mapping of where personally identifiable information is stored in the system.

### Database Models

| Model | Field | PII Type | Encrypted | Searchable | Retention |
|-------|-------|----------|-----------|------------|-----------|
| User | `name` | Name | No | No | Account lifetime |
| User | `email` | Email | No | Yes (login) | Account lifetime |
| User | `image` | Photo | No | No | Account lifetime |
| Customer | `name` | Name | No | Yes | Until erasure |
| Customer | `phone` | Phone | No | Yes (unique key) | Until erasure |
| Customer | `email` | Email | No | Yes | Until erasure |
| Customer | `taxId` | Gov ID | No | No | Until erasure |
| Customer | `address` | Address | No | No | Until erasure |
| Reservation | `customerName` | Name | No | No | 2 years |
| Reservation | `customerPhone` | Phone | No | No | 2 years |
| Reservation | `customerEmail` | Email | No | No | 2 years |
| Order | `customerInfo` | Name+Contact | No | No | 2 years |
| Payment | `customerInfo` | Name+Contact | No | No | 7 years |
| Payment | `billingAddress` | Address | No | No | 7 years |
| Payment | `gatewayResponse` | Mixed | No | No | 7 years |
| AuditLog | `details` | Mixed PII | No | No | 2 years |
| AuditLog | `ipAddress` | IP | No | No | 2 years |
| AuditLog | `userAgent` | Device info | No | No | 2 years |
| Subscription | `taxId`, `billingLegalName`, `billingAddressLine1` | GSTIN (embeds PAN), legal name, address (business billing identity; personal data for a sole proprietor) | Yes (AES-256-GCM, `billing-identity.ts`) | No | Live subscription; carried to the next row. Not yet in DSR export/erasure (gap) |
| Subscription | `billingCity`, `billingPincode`, `billingStateCode` | Location | No | No | As above |
| PlatformInvoice | `buyer` (jsonb: legal name, GSTIN, address line sealed; city, pincode, state, business name plain) | GST tax-invoice record | Sealed fields yes | No | 8 years (CGST s.36, D17); a statutory record, **not erasable** by a DSR. Privacy policy must say so |

### Application Logs

| Location | PII Risk | Current Status |
|----------|----------|---------------|
| NestJS Logger | Email in auth errors | Not redacted |
| AuditLog.details | Customer names, phones | Stored in plaintext |
| Payment logs | Transaction amounts, order numbers | Low risk |
| Admin action logs | User IDs, business names | Low risk |

### Third-Party Data Flows

| Destination | PII Sent | Purpose | DPA Required |
|-------------|----------|---------|-------------|
| Razorpay | Payment amount, customer contact | Payment processing | Yes |
| Dodo Payments | Email, subscription info | Billing | Yes |
| Resend | Email address, name | Transactional email | Yes |
| Resend | Our GST invoice PDF (buyer legal name, GSTIN, address) as an attachment to the billing user | Invoice email (Razorpay brief §8.7) | Yes |
| Cloudinary | Images (may contain faces) | Image CDN | Yes |
| Google OAuth | Email, name, profile photo | Authentication | Yes |

---

## Data Flow Map

```
┌─────────────┐     ┌──────────────┐     ┌─────────────────┐
│   Browser    │────▶│   SvelteKit  │────▶│     NestJS      │
│  (Frontend)  │     │    (SSR)     │     │    (Backend)     │
└─────────────┘     └──────────────┘     └────────┬────────┘
                                                   │
                    ┌──────────────────────────────┤
                    │              │                │
              ┌─────▼─────┐ ┌─────▼─────┐  ┌──────▼──────┐
              │ PostgreSQL │ │   Redis   │  │  Bull MQ    │
              │  (PII DB)  │ │  (Cache)  │  │  (Queues)   │
              └────────────┘ └───────────┘  └──────┬──────┘
                                                    │
                    ┌───────────────┬───────────────┤
                    │               │               │
              ┌─────▼─────┐  ┌─────▼─────┐  ┌─────▼─────┐
              │  Resend   │  │  Razorpay  │  │   Dodo    │
              │  (Email)  │  │ (Payments) │  │ (Billing) │
              └───────────┘  └───────────┘  └───────────┘

PII flows through:
1. Browser → SvelteKit → NestJS → PostgreSQL (primary storage)
2. NestJS → Resend (email addresses for transactional email)
3. NestJS → Razorpay/Dodo (payment + contact info)
4. NestJS → Cloudinary (images, potentially with faces)
5. NestJS → Redis (session data, cached responses with PII)
6. NestJS → Bull MQ → Workers (PII in job payloads)
```

---

## Third-Party Subprocessors

All third parties that process data on behalf of RestaurantPro tenants.

| Subprocessor | Purpose | Data Processed | Data Location | DPA Status | Compliance |
|-------------|---------|---------------|---------------|------------|------------|
| **Razorpay** | Payment processing | Card data, amounts, customer contact | India | NOT SIGNED | PCI-DSS Level 1 |
| **Dodo Payments** | Subscription billing | Email, plan info, usage data | TBD | NOT SIGNED | TBD |
| **Resend** | Transactional email | Email addresses, names | US (AWS) | NOT SIGNED | SOC 2 |
| **Cloudinary** | Image CDN | Uploaded images | Multi-region | NOT SIGNED | SOC 2, ISO 27001 |
| **Google** | OAuth authentication | Email, name, profile photo | US | Standard ToS | ISO 27001, SOC 2 |
| **PostgreSQL host** | Database | All application data | TBD | NOT SIGNED | Depends on host |
| **Redis host** | Cache & queues | Session data, cached PII | TBD | NOT SIGNED | Depends on host |

**Action required:** Sign Data Processing Agreements (DPAs) with all subprocessors before production launch.

---

## Recommendations

### Priority Matrix

```
                    HIGH IMPACT
                        │
    ┌───────────────────┼───────────────────┐
    │                   │                   │
    │  P1: Data Export  │  P0: Erasure API  │
    │  P1: Consent Mgmt │  P0: Field Encrypt│
    │  P1: PII in Logs  │  P0: Retention Job│
    │                   │                   │
LOW ├───────────────────┼───────────────────┤ HIGH
EFFORT│                 │                   │ EFFORT
    │  P2: SAQ-A Doc   │  P2: Audit Chain  │
    │  P2: Subprocessor │  P2: Key Rotation │
    │  P2: Gateway Sanitize               │
    │                   │  P3: DPDPA Flows  │
    │                   │  P3: HIPAA Eval   │
    └───────────────────┼───────────────────┘
                        │
                    LOW IMPACT
```

### Detailed Recommendations

| # | Priority | Action | Effort | Impact | Regulation |
|---|----------|--------|--------|--------|------------|
| 1 | **P0** | Implement user data deletion (anonymization) endpoint | 2-3 days | GDPR Article 17 compliance | GDPR, CCPA, DPDPA |
| 2 | **P0** | Add field-level encryption for `taxId`, `address`, `customerInfo`, `billingAddress` | 3-5 days | Breach liability reduction | All |
| 3 | **P0** | Implement data retention cron jobs (cleanup expired tokens, archive old logs/events) | 2-3 days | Storage + GDPR Article 5 | GDPR, SOC 2 |
| 4 | **P1** | Build user-initiated data export (`/users/me/export`) | 2-3 days | GDPR Article 20 compliance | GDPR, CCPA |
| 5 | **P1** | Add consent management (cookie banner + consent records) | 2-3 days | ePrivacy/GDPR compliance | GDPR, ePrivacy |
| 6 | **P1** | Sanitize PII from audit log `details` field | 1 day | Reduce breach surface | All |
| 7 | **P1** | Sanitize `Payment.gatewayResponse` JSON before storage | 1 day | PCI-DSS hygiene | PCI-DSS |
| 8 | **P2** | Make audit logs tamper-proof (hash chain + no cascade delete) | 2-3 days | SOC 2 readiness | SOC 2 |
| 9 | **P2** | Document subprocessor list with DPA status | 1 day | GDPR Article 28 | GDPR |
| 10 | **P2** | Complete PCI-DSS SAQ-A self-assessment | 1-2 days | Payment compliance | PCI-DSS |
| 11 | **P2** | Add encryption key rotation strategy and runbook | 2-3 days | Security hygiene | All |
| 12 | **P3** | Add DPDPA consent flows for Indian users | 3-5 days | India market compliance | DPDPA |
| 13 | **P3** | Evaluate HIPAA requirements if clinics are a target vertical | Research | Regulatory risk assessment | HIPAA |

---

## Implementation Roadmap

### Phase 1: Critical (Weeks 1–2)

**Goal:** Eliminate highest-risk compliance gaps before handling real customer data.

- [x] **Data erasure API** — anonymization endpoint for users and customers (staff erasure completed and verified on a real database in compliance PR-1)
- [ ] **Field-level encryption** — encrypt `taxId`, `address`, `customerInfo`, `billingAddress`
- [ ] **Data retention service** — scheduled cleanup for expired tokens, webhook events, old audit logs
- [ ] **Migration script** — encrypt existing plaintext PII in database

### Phase 2: Important (Weeks 3–4)

**Goal:** Complete GDPR compliance and improve operational security.

- [ ] **Data export API** — user-initiated data portability with background job
- [ ] **Consent management** — cookie banner, consent records, revocation
- [x] **Audit log PII redaction** — remove raw PII from log details field (compliance PR-1)
- [ ] **Gateway response sanitization** — strip card metadata before storage
- [ ] **Sign DPAs** — with Razorpay, Dodo, Resend, Cloudinary

### Phase 3: Hardening (Weeks 5–6)

**Goal:** SOC 2 readiness and advanced compliance features.

- [ ] **Audit log integrity** — hash chain, remove cascade delete, export endpoint
- [ ] **PCI-DSS SAQ-A** — complete self-assessment questionnaire
- [ ] **Key management** — rotation strategy, versioning, secrets manager integration
- [ ] **Subprocessor documentation** — public page listing all data processors

### Phase 4: Market-Specific (Weeks 7–8)

**Goal:** Address jurisdiction-specific requirements for target markets.

- [ ] **DPDPA compliance** — consent flows, data localization assessment for India
- [ ] **HIPAA evaluation** — determine if clinic vertical requires BAA and PHI protections
- [ ] **Cookie policy page** — separate from privacy policy
- [ ] **Breach notification procedure** — documented incident response plan

---

*This audit reflects the codebase state as of 2026-04-07. Re-audit recommended after each implementation phase and annually thereafter.*
