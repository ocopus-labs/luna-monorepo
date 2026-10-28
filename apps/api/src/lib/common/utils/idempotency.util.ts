import { createHash } from 'crypto';
import { ConflictException } from '@nestjs/common';
// JSON with object keys sorted, so key order never changes the hash. Shared
// with the devices (OFF-03a): both sides fingerprint the same bytes.
import { canonical } from '@ocopus/domain';

/**
 * Client idempotency keys for create endpoints (orders, refunds).
 *
 * The client mints one key per logical action (a UUID) and resends it on every
 * retry of that action. The server stores it with the row under a
 * `(businessId, idempotencyKey)` unique constraint: a retry finds the row and
 * returns it instead of writing a second one, and two concurrent sends race on
 * the constraint, where exactly one wins.
 *
 * A key is bound to the request that first used it through a fingerprint
 * (SHA-256 of the canonical body). Reusing a key for a different body is a
 * client bug, and replaying the first result would hide it, so it is refused
 * with `IDEMPOTENCY_KEY_REUSED`.
 */

/** Fingerprint of a request body, excluding the key itself. */
export function requestFingerprint(body: object): string {
  const { idempotencyKey: _ignored, ...rest } = body as Record<string, unknown>;
  return createHash('sha256')
    .update(JSON.stringify(canonical(rest)))
    .digest('hex');
}

/** 409 for a key already used with a different request body. */
export function idempotencyKeyReused(): ConflictException {
  return new ConflictException({
    code: 'IDEMPOTENCY_KEY_REUSED',
    message:
      'This idempotency key was already used for a different request. Generate a new key for a new action.',
  });
}

/**
 * Refuse a replay whose stored fingerprint differs. A row written before
 * fingerprints existed (null hash) is accepted.
 */
export function assertSameRequest(
  storedHash: string | null | undefined,
  fingerprint: string,
): void {
  if (storedHash && storedHash !== fingerprint) throw idempotencyKeyReused();
}

/**
 * True when a write failed on a unique constraint (Prisma P2002). Callers use
 * it after a create that carried an idempotency key: the loser of a race then
 * re-reads the winner's row by key.
 */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

interface AdapterUniqueMeta {
  driverAdapterError?: { cause?: { constraint?: { index?: unknown } } };
}

/**
 * CH-6b: the unique index a P2002 hit, as Prisma 7 + adapter-pg reports it
 * (`meta.driverAdapterError.cause.constraint.index`, e.g.
 * `orders_order_number_key`); null for any other error or an older shape
 * (a `target` field list), which names no table.
 */
export function uniqueIndexOf(error: unknown): string | null {
  if (!isUniqueViolation(error)) return null;
  const meta = (error as { meta?: AdapterUniqueMeta }).meta;
  const index = meta?.driverAdapterError?.cause?.constraint?.index;
  return typeof index === 'string' && index ? index : null;
}
