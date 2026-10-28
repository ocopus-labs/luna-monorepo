// CH-8: a round of items before the order's lock is taken: its idempotent
// replay, then its lines priced from the menu exactly as createOrder does
// (offline: the verified price book revision, else today's menu), the till's
// stock decision and the tax inputs at capture.
import { NotFoundException } from '@nestjs/common';
import {
  assertSameRequest,
  idempotencyKeyReused,
  requestFingerprint,
} from 'src/lib/common';
import { ORDER_TABLE_INCLUDE } from 'src/lib/tables/table-projection';
import type {
  AddItemsInput,
  OrderItemsDeps,
  PricedRound,
} from '../interfaces/order-items.interface';

/** A round's idempotency key and the fingerprint of its lines. */
export interface RoundKey {
  idempotencyKey?: string;
  fingerprint: string | null;
}

/**
 * A device's round is deduplicated by its command id instead
 * (`sync_commands`), so only an online round is keyed.
 */
export function roundKeyOf(input: AddItemsInput): RoundKey {
  const idempotencyKey = input.offline ? undefined : input.dto.idempotencyKey;
  const fingerprint = idempotencyKey
    ? requestFingerprint({ orderId: input.orderId, items: input.dto.items })
    : null;
  return { idempotencyKey, fingerprint };
}

/**
 * The answer to a round already added under this key: the order as it is
 * now, flagged `idempotentReplay`. Null when the key is new. The key reused
 * with other lines or on another order is a 409 (`IDEMPOTENCY_KEY_REUSED`).
 */
export async function replayRound(
  input: AddItemsInput,
  key: RoundKey,
  deps: Pick<OrderItemsDeps, 'prisma'>,
) {
  const { businessId } = input.actor;
  const { orderId } = input;
  const idempotencyKey = key.idempotencyKey;
  const round = await deps.prisma.orderRound.findUnique({
    where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
    select: { orderId: true, idempotencyHash: true },
  });
  if (!round) return null;
  if (round.orderId !== orderId) throw idempotencyKeyReused();
  assertSameRequest(round.idempotencyHash, key.fingerprint);
  const order = await deps.prisma.order.findFirst({
    where: { id: orderId, businessId, deletedAt: null },
    include: ORDER_TABLE_INCLUDE,
  });
  if (!order) throw new NotFoundException('Order not found');
  return {
    message: 'Items added to order',
    order,
    idempotentReplay: true as const,
  };
}

/**
 * The round's lines priced from the menu, the till's stock decision and the
 * tax inputs at capture. RX-20: no line discount or seller on a round (400
 * online, dropped from a synced one).
 */
export async function priceRound(
  input: AddItemsInput,
  key: RoundKey,
  deps: OrderItemsDeps,
): Promise<PricedRound> {
  const { businessId } = input.actor;
  const { offline } = input;
  const lenient = !!offline && !offline.online;
  const items = deps.roundItemsWithoutSaleFields(input.dto.items, lenient);
  const { menu, lines: priced } = lenient
    ? await deps.priceLinesSync(businessId, items, offline)
    : await deps.priceLines(businessId, items);
  const overridden = await deps.checkTillStock(
    businessId,
    priced,
    lenient ? items.map((i) => ({ ...i, stockOverride: true })) : items,
    menu.items,
  );
  if (lenient && overridden.size > 0) offline.flags.add('oversold');
  const atCapture = await deps.taxAtCapture(businessId, offline);
  return {
    input,
    ...key,
    lenient,
    menu,
    priced,
    overridden,
    atCapture,
  };
}
