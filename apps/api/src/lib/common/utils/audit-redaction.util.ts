/**
 * Tenant audit rows (`audit_logs.details`) must not carry a guest's or a staff
 * member's contact details (compliance plan §0.3, PR-1). The table is
 * plaintext, kept for at least a year (DPDP Rule 8(3)) and never reached by
 * customer erasure, so a name or phone written here outlives every other copy.
 *
 * The rule is an exact-key deny list rather than a pattern: tenant rows
 * legitimately carry `itemName`, `tableName`, `taxAmount`, `tip` and the like,
 * which a `/name|tax|ip/` regex (the platform filter) would wipe. The key stays
 * with a marker so the row still shows *which* field was set.
 *
 * Applied to every tenant audit write by the Prisma extension
 * (`createAuditRedactionExtension`, src/lib/tenant), so the 100+ direct
 * `tx.auditLog.create` call sites are covered without touching each one, and
 * mirrored by the backfill in migration `20261125100000_compliance_stop_leaks`
 * (keep the two lists in step; `audit-redaction.util.spec.ts` checks it).
 */

/** Lower-cased keys whose values are personal contact data. */
export const TENANT_AUDIT_PII_KEYS: ReadonlySet<string> = new Set([
  'customername',
  'customerphone',
  'customeremail',
  'customeraddress',
  'customerinfo',
  'guestname',
  'guestphone',
  'guestemail',
  'fullname',
  'firstname',
  'lastname',
  'contactname',
  'contactphone',
  'contactemail',
  'phone',
  'phonenumber',
  'mobile',
  'email',
  'emailaddress',
  'address',
  'deliveryaddress',
  'billingaddress',
  'recipient',
  'recipientemail',
  'recipientphone',
]);

export const AUDIT_REDACTED = '[redacted]';

/**
 * Nesting depth walked. Deeper subtrees are kept as they are (no audit writer
 * nests this deep; an item snapshot with modifier groups is about 7).
 */
const MAX_DEPTH = 12;

/** Only plain objects are walked: a Decimal, Date or Prisma null passes through. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] =
        TENANT_AUDIT_PII_KEYS.has(key.toLowerCase()) &&
        inner !== null &&
        inner !== undefined &&
        inner !== ''
          ? AUDIT_REDACTED
          : redactValue(inner, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * `details` with every personal-contact key's value replaced by
 * `[redacted]`, at any depth. Non-object input is returned unchanged; null
 * and empty values stay as they are (an absent value is not personal data).
 */
export function redactAuditDetails<T>(details: T): T {
  if (details === null || details === undefined) return details;
  if (!Array.isArray(details) && !isPlainObject(details)) return details;
  return redactValue(details, 0) as T;
}

/**
 * Free text bound for an append-only record (an audit outcome's error, a
 * breach-register note) with anything that looks like an email or a phone
 * number taken out, capped at `max` characters. Audit rows can't be edited
 * or deleted for a year (compliance PR-6), so contact details must never get
 * in. Same patterns as the offline audit's `scrubFreeText`.
 */
export function scrubContactDetails(text: string, max = 200): string {
  return text
    .replace(/\S+@\S+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]')
    .slice(0, max);
}
