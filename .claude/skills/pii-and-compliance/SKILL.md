---
name: pii-and-compliance
description: Handle customer PII correctly across the two identity domains — the encrypted per-restaurant Customer model (AES-256-GCM + blind index) and the plaintext global EndCustomer model — plus consent, data export, anonymization, and retention. Use when touching customer, customer-auth, loyalty, campaigns, or any code that reads or writes phone/email/address/taxId.
---

# Customer PII and compliance

Two identity domains with **opposite** storage rules. Getting them confused fails
silently — nothing throws, you just write plaintext or match zero rows.

## Domain 1 — `Customer` (per-restaurant, ENCRYPTED)

`restaurantId`-scoped profile. Encrypted at field level with AES-256-GCM:

| Encrypted | Blind index (lookup only) |
|---|---|
| `phone`, `email`, `taxId`, `address` (JSON) | `phoneIndex`, `emailIndex` |

Helpers live in `src/lib/crypto` (`customer-pii.ts`, `field-encryption.ts`):
`buildEncryptedCustomerPii()`, `decryptCustomerPii()`, `blindIndex()`,
`customerPhoneIndex()`, `isEncryptionEnabled()`.

**Encryption can be off.** Without a key (dev, and legacy rows in prod) the helpers
pass values through unchanged. Code must work in both modes — which is precisely why
these bugs escape dev and surface in production.

### Writing

Always spread the helper. Never set `phone`/`email`/`taxId`/`address` directly:

```ts
data: {
  restaurantId, name: dto.name, createdBy: userId,
  ...this.buildPiiWriteData({ phone: dto.phone, email: dto.email, address, taxId }),
}
```

On **update**, route changed PII through the helper too, so the row is re-encrypted
and `phoneIndex`/`emailIndex` are recomputed. A partial update that writes `phone`
directly downgrades the row to plaintext and leaves a stale index.

### Looking up — the trap

AES-GCM uses a **random IV**, so the same phone encrypts differently every time.
`where: { phone }` matches **nothing** once a key is set. The schema carries two unique
constraints for this reason:

```prisma
@@unique([restaurantId, phone])       // usable only when encryption is OFF
@@unique([restaurantId, phoneIndex])  // the real lookup key when it is ON
```

```ts
// encryption ON
where: { restaurantId, phoneIndex: blindIndex(normalizedPhone) }
// encryption OFF
where: { restaurantId_phone: { restaurantId, phone } }
```

`src/modules/customer/customer.service.ts` handles both branches correctly — copy it.

**Blind indexes support equality only.** `contains`, `startsWith`, and `orderBy` on
encrypted columns are meaningless. A customer search that filters on `phone`/`email`
is broken whenever encryption is on.

## Domain 2 — `EndCustomer` (global identity, PLAINTEXT)

Cross-business identity. `email` and `phoneNumber` are plaintext with `@unique`
constraints, plus `marketingOptIn` and `deletionRequestedAt`. Not restaurant-scoped —
it is a legitimately global model. Do not encrypt these; do not assume they are
encrypted.

`Customer.endCustomerId` links a per-restaurant profile to the global identity.

## Consent, export, erasure, retention

Parallel service pairs, one per domain:

| Concern | Business users | End customers |
|---|---|---|
| Export | `auth/data-export.service.ts` | `customer-auth/end-customer-data-export.service.ts` |
| Erasure | `auth/anonymization.service.ts` | `customer-auth/end-customer-anonymization.service.ts` |
| Retention | `auth/data-retention.service.ts` | — |
| Consent | `auth/consent.service.ts` | `EndCustomer.marketingOptIn` |

**Adding a PII field means updating three places**: the write path, the export path,
and the erasure path. A field that is collected but not exportable or not erasable is
a compliance gap.

Erasure overwrites with tombstones (`REDACTED-<hash>`, `null`, `Prisma.JsonNull`) and
**nulls the blind indexes** — that pattern is correct and is why the PII hook exempts
index-aware writes.

Marketing and campaign sends must check consent before dispatch.

See `docs/DATA-COMPLIANCE-AUDIT.md` for what is already tracked.

## Never let decrypted PII reach

logs and error messages · `auditLog` rows (store ids, not phone numbers) · analytics or
event payloads · webhook bodies and third-party SDKs · Excel/PDF exports without an
access check · API responses for roles that should not see full PII.

## Checks

- `.claude/hooks/check-pii-boundary.mjs` flags plaintext writes and ciphertext-equality
  lookups on edit (advisory).
- The `pii-boundary-auditor` agent does the full audit.
- `customer.service.spec.ts` documents the intended contract and is a good oracle —
  it proves encrypt/decrypt symmetry and that dedup keys off the blind index.
