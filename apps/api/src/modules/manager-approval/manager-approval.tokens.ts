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
  businessId: string;
  token: string;
  /**
   * The cashier using the token: it was issued to them. Null when there is
   * no staff user (a system or guest path): no approval matches it.
   */
  requestedByUserId: string | null;
  discount: { type: 'percentage' | 'fixed'; value: number };
  /** The order it is applied to, when known. */
  orderId?: string;
  /**
   * What the discount takes off, as the order route priced it (server).
   * Required for a token that carries a cap (remote approval): without it,
   * such a token is refused.
   */
  discountAmount?: number;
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

/**
 * What a discount takes off a subtotal, the same way the order routes price
 * it (`OrderService.repriceFrom`): a percentage of the subtotal (at most
 * 100 %), or the fixed value, never more than the subtotal; to the paisa.
 */
export function discountAmountOn(
  discount: { type: 'percentage' | 'fixed'; value: number },
  subtotal: number,
): number {
  const value = Math.max(0, Number(discount.value) || 0);
  const raw =
    discount.type === 'percentage'
      ? (subtotal * Math.min(100, value)) / 100
      : value;
  return Math.round(Math.min(raw, Math.max(0, subtotal)) * 100) / 100;
}

function overCap(): ForbiddenException {
  return new ForbiddenException({
    code: 'MANAGER_APPROVAL_AMOUNT_EXCEEDED',
    message:
      'The discount is now worth more than the manager approved (the order grew). Ask the manager to approve again.',
  });
}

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
    !req.requestedByUserId ||
    row.businessId !== req.businessId ||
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
  // A remote approval was decided on an amount; the order may not have grown
  // past it. Fail closed when the caller didn't price the discount.
  if (row.maxAmount !== null && row.maxAmount !== undefined) {
    if (
      req.discountAmount === undefined ||
      req.discountAmount > Number(row.maxAmount) + 0.005
    ) {
      throw overCap();
    }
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
      businessId: req.businessId,
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: { usedAt: now, usedOnOrderId: req.orderId },
  });
  if (used.count !== 1) throw expired();
  return grant;
}

/**
 * A token for an order action (QA P1-7: `void_after_kot`, `cancel_order`):
 * bound to the business, the cashier it was issued to, the action and the
 * order, and a void to its line (`item_id`). Stored with the discount columns set to `none` / 0 (they are NOT
 * NULL; a discount token can never match an action token or the reverse).
 */
export interface OrderActionApprovalRequest {
  businessId: string;
  token: string;
  requestedByUserId: string;
  action: 'void_after_kot' | 'cancel_order';
  orderId: string;
  /** The line a `void_after_kot` voids (or reduces): the token is for that line only. */
  itemId?: string;
  /**
   * CQ-8: how many units of the line the void takes off (a partial cancel,
   * or a lower quantity); absent = the whole line. The token must name the
   * same: a token for 1 of 4 naan voids exactly 1, never the line.
   */
  quantity?: number;
}

/** The discount columns of a non-discount approval row. */
export const NO_DISCOUNT = { discountType: 'none', discountValue: 0 } as const;

/**
 * CQ-8: a `void_after_kot` row keeps the units it approves in
 * `discount_value` (NOT NULL and unused by an action token; 0 = the whole
 * line), so binding a void to its quantity needs no migration. A discount
 * token has `discount_type` other than `none` and is never read this way.
 */
export const voidApprovalColumns = (quantity?: number) =>
  ({ discountType: 'none', discountValue: quantity ?? 0 }) as const;

/** The units a `void_after_kot` row approves (0 = the whole line). */
export const voidQuantityOf = (row: { discountValue: unknown }): number =>
  Number(row.discountValue) || 0;

/**
 * Use an order-action approval once, inside the transaction that does the
 * action (a rolled-back void leaves it unused). 403
 * `MANAGER_APPROVAL_EXPIRED` for a token that is unknown, used, expired,
 * another cashier's, for another action, another order or another line.
 */
export async function consumeOrderActionApproval(
  db: ApprovalClient,
  req: OrderActionApprovalRequest,
  now: Date = new Date(),
): Promise<ApprovalGrant> {
  const row = await db.managerApproval.findUnique({
    where: { tokenHash: hashApprovalToken(req.token) },
  });
  if (
    !row ||
    row.businessId !== req.businessId ||
    row.requestedByUserId !== req.requestedByUserId ||
    row.action !== req.action ||
    row.orderId !== req.orderId ||
    // A void is for one line: an approval to void the chai can't void the
    // biryani. A cancel token names no line.
    (req.action === 'void_after_kot'
      ? !req.itemId ||
        row.itemId !== req.itemId ||
        voidQuantityOf(row) !== (req.quantity ?? 0)
      : row.itemId !== null) ||
    row.usedAt !== null ||
    row.expiresAt <= now
  ) {
    throw expired();
  }
  const used = await db.managerApproval.updateMany({
    where: {
      id: row.id,
      businessId: req.businessId,
      usedAt: null,
      expiresAt: { gt: now },
    },
    data: { usedAt: now, usedOnOrderId: req.orderId },
  });
  if (used.count !== 1) throw expired();
  return {
    id: row.id,
    approverUserId: row.approverUserId,
    approverMemberId: row.approverMemberId,
  };
}
