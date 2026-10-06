import { createHash, randomBytes, scrypt, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * Manager PIN hashing and approval tokens (BE-POS-03).
 *
 * Plain functions over a Prisma client or transaction, so the order paths
 * (quote, create, apply discount) can check and consume a token inside their
 * own transaction without a module dependency.
 */

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

/** `scrypt:<salt b64>:<hash b64>`. A PIN is short, so the salt matters. */
export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(pin, salt, 32);
  return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, hashB64] = stored.split(':');
  if (scheme !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(pin, Buffer.from(saltB64, 'base64'), 32);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** How long an approval token is valid. */
export const APPROVAL_TTL_MS = 2 * 60 * 1000;

export function newApprovalToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashApprovalToken(token) };
}

export function hashApprovalToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface ApprovalRequest {
  restaurantId: string;
  token: string;
  /** The cashier using the token: it was issued to them. */
  requestedByUserId: string;
  discount: { type: 'percentage' | 'fixed'; value: number };
  /** The order it is applied to, when known. */
  orderId?: string;
}

export interface ApprovalGrant {
  id: string;
  approverUserId: string;
  approverMemberId: string;
}

function expired(): ForbiddenException {
  return new ForbiddenException({
    code: 'MANAGER_APPROVAL_EXPIRED',
    message:
      'The manager approval has expired, was already used, or was for a different discount. Ask the manager to approve again.',
  });
}

const sameMoney = (a: unknown, b: number) =>
  Math.abs(Number(a) - Number(b)) < 0.005;

type ApprovalClient = Pick<Prisma.TransactionClient, 'managerApproval'>;

/**
 * The unused, unexpired approval this request may use, or a 403
 * `MANAGER_APPROVAL_EXPIRED`. Read-only: the quote checks with this; the
 * writes consume with `consumeManagerApproval`.
 */
export async function findUsableManagerApproval(
  db: ApprovalClient,
  req: ApprovalRequest,
  now: Date = new Date(),
): Promise<ApprovalGrant> {
  const row = await db.managerApproval.findUnique({
    where: { tokenHash: hashApprovalToken(req.token) },
  });
  if (
    !row ||
    row.restaurantId !== req.restaurantId ||
    row.requestedByUserId !== req.requestedByUserId ||
    row.action !== 'discount' ||
    row.usedAt !== null ||
    row.expiresAt <= now ||
    row.discountType !== req.discount.type ||
    !sameMoney(row.discountValue, req.discount.value) ||
    (row.orderId && req.orderId && row.orderId !== req.orderId)
  ) {
    throw expired();
  }
  return {
    id: row.id,
    approverUserId: row.approverUserId,
    approverMemberId: row.approverMemberId,
  };
}

/**
 * Use the approval once: a conditional update that only one transaction can
 * win, so a replayed or shared token approves exactly one discount. Call it
 * inside the transaction that writes the discount, so a rolled-back order
 * leaves the approval unused.
 */
export async function consumeManagerApproval(
  db: ApprovalClient,
  req: ApprovalRequest & { orderId: string },
  now: Date = new Date(),
): Promise<ApprovalGrant> {
  const grant = await findUsableManagerApproval(db, req, now);
  const used = await db.managerApproval.updateMany({
    where: {
      id: grant.id,
      restaurantId: req.restaurantId,
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: { usedAt: now, usedOnOrderId: req.orderId },
  });
  if (used.count !== 1) throw expired();
  return grant;
}
