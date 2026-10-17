-- Compliance PR-1 "Stop the leaks" (tmp-inv compliance-plan §5 PR-1).
--
-- 1. Staff erasure bookkeeping. The old erasure wrote 'REDACTED-<hash>' into
--    audit_logs.user_id, which has a foreign key to users: Postgres refused
--    (23503) and every erasure of a user with an audit row rolled back, while
--    the cron only logged it. Erasure now leaves audit rows pointing at the
--    anonymised users row (a tombstone that no longer identifies anyone), so
--    no audit row is rewritten. These columns record when the account was
--    anonymised and, when an attempt fails, that it did (a code, no message),
--    so a stuck erasure is visible to platform admins instead of lost in logs.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "anonymized_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "deletion_failed_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "deletion_failure" TEXT;

-- Accounts anonymised before this column existed (only possible for users
-- with no audit row).
UPDATE "users"
SET "anonymized_at" = "updated_at"
WHERE "anonymized_at" IS NULL
  AND "email" LIKE 'deleted-%@redacted.local';

-- 2. Guest and staff contact details out of tenant audit rows. QR and online
--    order creation wrote the guest's name into audit_logs.details
--    (customerName); the write path now redacts these keys
--    (src/lib/common/utils/audit-redaction.util.ts TENANT_AUDIT_PII_KEYS, kept
--    in step with this list by audit-redaction.util.spec.ts). Top-level keys
--    are replaced by "[redacted]" (the key stays, so the row still shows the
--    field was set). Idempotent: a row whose keys are already redacted, null
--    or empty is not touched again.
UPDATE "audit_logs" a
SET "details" = (
  SELECT jsonb_object_agg(
    e.k,
    CASE
      WHEN lower(e.k) = ANY (ARRAY[
        'customername','customerphone','customeremail','customeraddress',
        'customerinfo','guestname','guestphone','guestemail','fullname',
        'firstname','lastname','contactname','contactphone','contactemail',
        'phone','phonenumber','mobile','email','emailaddress','address',
        'deliveryaddress','billingaddress','recipient','recipientemail',
        'recipientphone'
      ])
      AND e.v NOT IN ('null'::jsonb, '""'::jsonb)
      THEN '"[redacted]"'::jsonb
      ELSE e.v
    END
  )
  FROM jsonb_each(a."details") AS e(k, v)
)
WHERE jsonb_typeof(a."details") = 'object'
  AND EXISTS (
    SELECT 1
    FROM jsonb_each(a."details") AS e(k, v)
    WHERE lower(e.k) = ANY (ARRAY[
        'customername','customerphone','customeremail','customeraddress',
        'customerinfo','guestname','guestphone','guestemail','fullname',
        'firstname','lastname','contactname','contactphone','contactemail',
        'phone','phonenumber','mobile','email','emailaddress','address',
        'deliveryaddress','billingaddress','recipient','recipientemail',
        'recipientphone'
      ])
      AND e.v NOT IN ('null'::jsonb, '""'::jsonb, '"[redacted]"'::jsonb)
  );

-- The same for the order's own audit trail (orders.audit_trail, a jsonb[]):
-- QR and online order creation copied the guest's name, and online orders the
-- delivery address, into the first entry's details.
UPDATE "orders" o
SET "audit_trail" = ARRAY(
  SELECT CASE
    WHEN jsonb_typeof(t.entry -> 'details') = 'object'
    THEN jsonb_set(
      t.entry,
      '{details}',
      (t.entry -> 'details') - 'customerName' - 'deliveryAddress'
    )
    ELSE t.entry
  END
  FROM unnest(o."audit_trail") WITH ORDINALITY AS t(entry, n)
  ORDER BY t.n
)
WHERE o."order_source" IN ('customer_qr', 'online')
  AND EXISTS (
    SELECT 1 FROM unnest(o."audit_trail") AS x(entry)
    WHERE (x.entry -> 'details') ? 'customerName'
       OR (x.entry -> 'details') ? 'deliveryAddress'
  );
