# PII key rotation runbook

Compliance PR-2. Covers `FIELD_ENCRYPTION_KEY` (AES-256-GCM over PII fields) and `BLIND_INDEX_KEY` (HMAC-SHA256 search indexes). Use it for a scheduled rotation, and as step 5.3 of the [incident runbook](incident-runbook.md) when a key may have leaked.

Never paste a key into a ticket, chat, log or commit. Every command below prints key **ids** (`kid`, 8 hex chars of a SHA-256 over the key) and row counts, never a key or a value.

## 1. How the keys work

| Thing | Format | Notes |
|---|---|---|
| Envelope written today | `v1:<kid>:<iv>:<tag>:<ciphertext>` | `kid` names the key that sealed it. |
| Legacy envelope (before PR-2) | `<iv>:<tag>:<ciphertext>` | Still decrypts: tried with the current key, then each previous key. |
| Blind index v1 (default) | bare 64-char hex | What every row holds before the first index rotation. |
| Blind index vN (N ≥ 2) | `bN:<hex>` | Lookups try vN, then vN-1, until the rekey has rewritten every row. |

| Env var | Meaning |
|---|---|
| `FIELD_ENCRYPTION_KEY` | 64 hex chars. The key new values are sealed with. |
| `FIELD_ENCRYPTION_KEYS` | Optional, comma-separated 64-hex keys still accepted for **decryption** (previous keys). |
| `FIELD_ENCRYPTION_SUBKEY_KID` | Optional kid of the key `deriveSubkey` uses (coupon per-customer hashes, QR device hashes). Pin it to the old key's kid during a rotation so those HMACs don't change. |
| `BLIND_INDEX_KEY` | At least 32 chars. The index key for new values. |
| `BLIND_INDEX_KEY_VERSION` | Integer ≥ 1, default 1. |
| `BLIND_INDEX_KEY_PREVIOUS` | The previous index key (version N-1), read during an index rotation. |

Columns covered by the rekey (`ENCRYPTED_COLUMNS` in `apps/api/src/lib/crypto/pii-maintenance.ts`): customers (phone, email, tax id, address), reservations, waitlist entries, deliveries, receipt deliveries, orders (`customer_info` JSON, `delivery_address`), payments (`customer_info`, `billing_address`), legacy device tokens, daily-summary recipients, push subscriptions, subscription billing identity, platform invoice buyer blocks, assistant transcripts, and gateway secrets inside restaurant and franchise settings. Index columns: customers (`phone_index`, `email_index`), reservations and waitlist (`phone_index`), and the `phoneIndex` inside sealed order/payment contact JSON.

A value that no configured key opens is never overwritten: the rekey skips it, and readers log `PII_DECRYPT_FAILED` with no value. Add the missing key to `FIELD_ENCRYPTION_KEYS` and run again.

## 2. Scripts

Run from `apps/api` with `DATABASE_URL` and the same key env vars the API uses (the scripts refuse to run without `FIELD_ENCRYPTION_KEY`).

```bash
# Seal the guest copies written before PR-2 (one-off after deploying PR-2):
pnpm pii:backfill-guest-copies [--dry-run] [--batch 200] [--table orders]

# Re-encrypt everything not under the current key and rewrite stale indexes:
pnpm pii:rekey [--dry-run] [--batch 200] [--table customers]
```

Both walk each table in id order, a batch at a time, and write each row with one `UPDATE` that only applies if the row still holds exactly what was read. A row changed in between is counted as `raced` and left for the next run. Both are idempotent and safe to run while the API serves; an interrupted run is simply started again. Output is one line per table: `scanned`, `sealed`/`rekeyed`, `raced`, `failed`. If `raced` or `failed` is non-zero, run again; a `failed` that stays non-zero is an envelope no key opens (see above).

## 3. After deploying PR-2 (once per environment)

1. Apply migration `20261127100000_encrypt_guest_copies` (additive: `reservations.phone_index`, `waitlist_entries.phone_index`, `device_tokens.token_hash`).
2. Deploy the API. New writes are sealed from now on; reads accept both sealed and plaintext rows.
3. `pnpm pii:backfill-guest-copies --dry-run`, check the counts, then run it without `--dry-run`. Run it again: every `sealed` must be 0.
   Until it has run, reservations and waitlist entries written before PR-2 have no `phone_index`, so a customer erasure can't find them by phone. Run it before relying on guest erasure.
4. Scanner (must return 0):
   ```sql
   SELECT count(*) FROM orders
   WHERE customer_info ? 'phone' AND customer_info->>'phone' <> ''
     AND customer_info->>'phone' !~ '^(v1:[0-9a-f]{8}:)?[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]*$';
   ```

## 4. Rotating `FIELD_ENCRYPTION_KEY`

1. Generate the new key in the secrets manager (`openssl rand -hex 32`). Don't echo it.
2. Note the old key's kid (the `rekey-pii:` line prints it as "current key" before the change).
3. Deploy the API with:
   - `FIELD_ENCRYPTION_KEY` = new key
   - `FIELD_ENCRYPTION_KEYS` = old key (plus any older key still present in data)
   - `FIELD_ENCRYPTION_SUBKEY_KID` = old key's kid (keeps coupon limits and QR device hashes stable)

   Every instance must have the new config before step 4, or an old instance can't read what a new one wrote.
4. `pnpm pii:rekey --dry-run`, then `pnpm pii:rekey`, then run it again until every table reports `rekeyed 0, raced 0, failed 0`.
5. Check no envelope names the old kid:
   ```sql
   SELECT count(*) FROM customers WHERE phone LIKE 'v1:<oldkid>:%' OR email LIKE 'v1:<oldkid>:%';
   SELECT count(*) FROM orders WHERE customer_info::text LIKE '%v1:<oldkid>:%';
   ```
   Legacy un-prefixed envelopes are rewritten too; after the rekey every envelope starts with `v1:<newkid>:`.
6. Remove the old key from `FIELD_ENCRYPTION_KEYS` and redeploy. Keep `FIELD_ENCRYPTION_SUBKEY_KID` pinned while you keep the old key anywhere, or accept that coupon per-customer limits and QR device hashes reset when you unpin it.
7. Destroy the old key in the secrets manager (after the backup retention window, since backups hold data sealed with it). If the rotation is because of a leak, destroy it now and treat older backups as exposed.

## 5. Rotating `BLIND_INDEX_KEY`

1. Generate the new key (≥ 32 chars).
2. Deploy with `BLIND_INDEX_KEY` = new key, `BLIND_INDEX_KEY_PREVIOUS` = old key, `BLIND_INDEX_KEY_VERSION` = old version + 1 (2 on the first rotation). Lookups now try the new index, then the old one, so phone/email search keeps working throughout.
3. `pnpm pii:rekey` until all zero. It recomputes every index not in the new version's format from the decrypted value.
4. Check: `SELECT count(*) FROM customers WHERE phone_index IS NOT NULL AND phone_index NOT LIKE 'b<N>:%';` must be 0 (same for `email_index`, `reservations.phone_index`, `waitlist_entries.phone_index`, and `orders.customer_info->>'phoneIndex'`).
5. Remove `BLIND_INDEX_KEY_PREVIOUS` and redeploy.

Both keys can be rotated in one pass: set all the variables of §4 and §5 together and run the rekey once.

## 6. Tested on `pos_test` (17 Oct 2026)

- Backfill: `orders` sealed 228 (of 4,758), `waitlist_entries` 10, `reservations` 10; second run sealed 0; the §3 scanner returned 0; 228 order copies and 10 waitlist rows carry a phone index.
- Rotation to a throwaway key B with key A in `FIELD_ENCRYPTION_KEYS` and blind index v2: rekeyed customers 45, reservations 10, waitlist 10, orders 228, push subscriptions 80, restaurant settings 15; the second run rekeyed 0; no envelope left under A; every index `b2:`; a backfill dry run with key B alone (A removed) opened everything.
- Rotated back to key A (B accepted, index v3, then v1) the same way, so `pos_test` ends on the dev keys.
