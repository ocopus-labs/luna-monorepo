// CH-6: idempotent replays (BE-01) and the unique-index races a create can
// lose: the same key, the same app order (AG-02), a client-minted id
// (OFF-03a).
import type { BusinessId } from '@ocopus/domain';
import { isUniqueViolation } from 'src/lib/common';
import { aggregatorDuplicate, type AggregatorOrder } from '../order-aggregator';
import {
  couponAlreadyOnOrder,
  createClashOf,
  type CreateClash,
} from './create-clash';
import type {
  CreateOrderDeps,
  CreateOrderResult,
  CreateRequest,
  ReplayedOrder,
} from '../interfaces/order-create.interface';

async function replayResponse(
  req: CreateRequest,
  replay: ReplayedOrder,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult> {
  return {
    message: 'Order created successfully',
    order: replay,
    idempotentReplay: true,
    ...(req.settle && {
      sale: await deps.replayedSale(req.businessId, replay.id),
    }),
  };
}

/**
 * The order an earlier request with this key created, answered as a replay
 * (an instant sale with its rebuilt `sale` block), or null.
 */
export async function findCreateReplay(
  req: CreateRequest,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult | null> {
  if (!req.idempotencyKey) return null;
  const replay = await deps.findOrderByIdempotencyKey(
    req.businessId,
    req.idempotencyKey,
    req.fingerprint,
  );
  return replay ? replayResponse(req, replay, deps) : null;
}

/**
 * AG-02: the app id is one order per business and channel; a second one is
 * a 409 naming the first.
 */
export async function assertAppOrderNew(
  businessId: BusinessId,
  app: AggregatorOrder | null,
  deps: Pick<CreateOrderDeps, 'prisma'>,
): Promise<void> {
  if (!app?.externalOrderId) return;
  const existing = await deps.prisma.order.findFirst({
    where: {
      businessId,
      channel: app.channel,
      externalOrderId: app.externalOrderId,
    },
    select: { id: true, orderNumber: true },
  });
  if (existing) {
    throw aggregatorDuplicate(app.channel, app.externalOrderId, existing);
  }
}

/** Whether this clash may be answered by the matching rule (or is unnamed). */
const clashIs = (clash: CreateClash, kind: CreateClash): boolean =>
  clash === kind || clash === 'unknown';

/**
 * The create transaction failed. A unique violation is a lost race: with a
 * concurrent send of the same key (everything rolled back: the winner's
 * order is the answer), with another till keying in the same app order (the
 * other one's 409), or over a client-minted id another row took (the
 * generic offline conflict). CH-6b: told apart by the index it hit (a
 * coupon already live on the order is that coupon's 409; a concurrent copy
 * of the offline command goes back to the sync path as it is); an unnamed
 * index gets every answer in turn, as before. Anything else is rethrown as
 * it is.
 */
export async function recoverCreateRace(
  error: unknown,
  req: CreateRequest,
  app: AggregatorOrder | null,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult> {
  if (!isUniqueViolation(error)) throw error;
  const clash = createClashOf(error);
  const replay = await replayOfClash(clash, req, deps);
  if (replay) return replay;
  await assertAppOrderAfterClash(clash, req, app, deps);
  throw refusalOfClash(clash, req, deps) ?? error;
}

/** The winner of a race on the order's own key, when there is one. */
function replayOfClash(
  clash: CreateClash,
  req: CreateRequest,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult | null> {
  if (!clashIs(clash, 'request_key')) return Promise.resolve(null);
  return findCreateReplay(req, deps);
}

/** Another till keyed in the same app order: its 409. */
async function assertAppOrderAfterClash(
  clash: CreateClash,
  req: CreateRequest,
  app: AggregatorOrder | null,
  deps: CreateOrderDeps,
): Promise<void> {
  if (!clashIs(clash, 'app_order')) return;
  await assertAppOrderNew(req.businessId, app, deps);
}

/** The clash's own answer, or null to rethrow the error as it is. */
function refusalOfClash(
  clash: CreateClash,
  req: CreateRequest,
  deps: CreateOrderDeps,
): Error | null {
  if (clash === 'coupon') return couponAlreadyOnOrder();
  const offlineId = !!req.offline && clashIs(clash, 'client_id');
  return offlineId ? deps.offlineIdConflict() : null;
}
