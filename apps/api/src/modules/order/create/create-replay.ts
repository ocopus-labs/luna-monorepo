// CH-6: idempotent replays (BE-01) and the unique-index races a create can
// lose: the same key, the same app order (AG-02), a client-minted id
// (OFF-03a).
import { isUniqueViolation } from 'src/lib/common';
import { aggregatorDuplicate, type AggregatorOrder } from '../order-aggregator';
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
  businessId: string,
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

/**
 * The create transaction failed. A unique violation is a lost race: with a
 * concurrent send of the same key (everything rolled back: the winner's
 * order is the answer), with another till keying in the same app order (the
 * other one's 409), or over a client-minted id another row took (the
 * generic offline conflict). Anything else is rethrown as it is.
 */
export async function recoverCreateRace(
  error: unknown,
  req: CreateRequest,
  app: AggregatorOrder | null,
  deps: CreateOrderDeps,
): Promise<CreateOrderResult> {
  if (!isUniqueViolation(error)) throw error;
  const replay = await findCreateReplay(req, deps);
  if (replay) return replay;
  await assertAppOrderNew(req.businessId, app, deps);
  if (req.offline) throw deps.offlineIdConflict();
  throw error;
}
